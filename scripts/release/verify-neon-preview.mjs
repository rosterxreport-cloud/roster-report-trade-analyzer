import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool } from '@neondatabase/serverless';

if (process.env.VERCEL_ENV !== 'preview' ||
    process.env.VERCEL_GIT_COMMIT_REF !== 'feat/toolkit-pro-without-supabase') {
  process.exit(0);
}

const connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!connectionString) throw new Error('The Toolkit migration preview needs a Neon database connection.');

const pool = new Pool({ connectionString, connectionTimeoutMillis: 15000, max: 1 });
try {
  const client = await pool.connect();
  try {
    // Serialize builds even when Vercel deploys several revisions concurrently.
    await client.query("select pg_advisory_lock(hashtext('roster-report-toolkit-neon-schema'))");
    try {
      for (const name of ['001-toolkit-pro.sql', '002-email-sign-in.sql']) {
        const migration = await readFile(new URL('../../database/neon/' + name, import.meta.url), 'utf8');
        await client.query(migration);
      }
    } finally {
      await client.query('rollback');
      await client.query("select pg_advisory_unlock(hashtext('roster-report-toolkit-neon-schema'))");
    }
    if (process.env.TOOLKIT_PREVIEW_OWNER_GRANT) {
      const grant = JSON.parse(process.env.TOOLKIT_PREVIEW_OWNER_GRANT);
      assert.equal(grant.source, 'owner_comp');
      assert.equal(grant.status, 'active');
      assert.ok(Date.parse(grant.expires_at) > Date.now());
      await client.query(
        `insert into public.pro_entitlements(source,source_id,email,status,expires_at,evidence)
         values ('owner_comp',$1,$2,'active',$3,'{"origin":"existing_owner_grant"}')
         on conflict (source,source_id) do nothing`,
        [grant.source_id, grant.email, grant.expires_at]
      );
      const check = await client.query(
        `select exists(select 1 from public.pro_entitlements e join public.pro_users u on u.email=e.email
          where e.source='owner_comp' and e.source_id=$1 and e.email=$2 and e.status='active' and e.expires_at>now()) as active`,
        [grant.source_id, grant.email]
      );
      assert.equal(check.rows[0].active, true);
      console.log('Existing owner Pro grant verified for the signed-in Neon account.');
    }
    await client.query('begin');
    try {
      const email = `release-check-${randomUUID()}@example.invalid`;
      const user = await client.query('insert into public.pro_users (email) values ($1) returning id', [email]);
      const userId = user.rows[0].id;
      const requestId = randomUUID();
      const nba = { sport: 'NBA' };
      const save = async (id, sport) => {
        const response = await client.query(
          'select public.pro_save_free($1,$2,$3::jsonb) as result',
          [userId, id, JSON.stringify({ sport })]
        );
        return response.rows[0].result;
      };
      assert.deepEqual(await save(requestId, 'NBA'), { allowed: true, result: nba });
      assert.deepEqual(await save(randomUUID(), 'NFL'), { allowed: false });
      assert.deepEqual(await save(requestId, 'NBA'), { allowed: true, result: nba });
      await client.query('select public.pro_set_entitlement($1::jsonb)', [JSON.stringify({
        source: 'owner_comp', source_id: randomUUID(), email, status: 'active',
        expires_at: '2099-12-31T00:00:00Z', evidence: {}
      })]);
      const entitlement = await client.query('select source, status from public.pro_entitlements where email = $1', [email]);
      assert.deepEqual(entitlement.rows, [{ source: 'owner_comp', status: 'active' }]);
    } finally {
      await client.query('rollback');
    }
  } finally {
    client.release();
  }

  const schedulerSetupDeadline = Number(process.env.TOOLKIT_PREVIEW_SCHEDULE_SETUP_DEADLINE);
  if (schedulerSetupDeadline > Date.now()) {
    try {
      const oidc = process.env.VERCEL_OIDC_TOKEN;
      assert.ok(oidc);
      const endpoint = 'https://vercel-schedules.com/v1/schedules/toolkit-preview-dfs-refresh';
      const request = (suffix = '', method = 'GET') => fetch(endpoint + suffix, {
        method, headers: { authorization: 'Bearer ' + oidc }, redirect: 'error',
        signal: AbortSignal.timeout(12000)
      });
      const response = await request();
      if (!response.ok) throw new Error('Vercel schedule lookup returned HTTP ' + response.status);
      const record = await response.json();
      assert.equal(record.projectId, 'prj_Yh4nqosEYTcKKgJmnXoVEVN16YR7');
      assert.equal(record.name, 'toolkit-preview-dfs-refresh');
      assert.equal(record.source, 'static');
      assert.equal(record.expression?.cron, '*/30 * * * *');
      assert.equal(record.target?.type, 'function');
      if (record.state !== 'active') {
        const changed = await request('/enable', 'POST');
        if (!changed.ok) throw new Error('Vercel schedule activation returned HTTP ' + changed.status);
        assert.equal((await changed.json()).state, 'active');
      }
      console.log('Toolkit preview recurring schedule is active.');
    } catch (error) {
      console.log('Toolkit preview schedule activation is unverified.', error.name,
        /^Vercel schedule (lookup|activation) returned HTTP [0-9]{3}$/.test(error.message) ? error.message : '');
    }
  }
  console.log('Neon preview verified: schema, owner entitlement, shared daily DFS limit, and request retry.');
} catch (error) {
  console.error('Toolkit preview verification failed.', { type: error.name, code: error.code });
  process.exitCode = 1;
} finally {
  await pool.end();
}
