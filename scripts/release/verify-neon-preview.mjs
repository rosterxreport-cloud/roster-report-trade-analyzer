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
  console.log('Neon preview verified: schema, owner entitlement, shared daily DFS limit, and request retry.');
} catch (error) {
  console.error('Neon preview verification failed.', { type: error.name, code: error.code });
  process.exitCode = 1;
} finally {
  await pool.end();
}
