import { neon } from '@neondatabase/serverless';
import { fail } from './domain.mjs';

export function neonAccounts(env = process.env) {
  return env.TOOLKIT_ACCOUNT_BACKEND === 'neon' ||
    (env.VERCEL_ENV === 'preview' && env.VERCEL_GIT_COMMIT_REF === 'feat/toolkit-pro-without-supabase');
}

export function database() {
  if (!process.env.DATABASE_URL) fail(503, 'Account services are not available yet.');
  return neon(process.env.DATABASE_URL);
}

const prefix = (params, key) => params.get(key)?.slice(3);
export async function neonRead(path, method, body) {
  const sql = database();
  const [table, filter] = path.split('?');
  const params = new URLSearchParams(filter);
  switch (table + ':' + method) {
    case 'pro_usage:GET':
      return sql`select request_id, result from pro_usage where user_id = ${prefix(params, 'user_id')} and day = ${prefix(params, 'day')}`;
    case 'pro_entitlements:GET':
      if (params.has('email')) return sql`select status, expires_at, source from pro_entitlements where email = ${prefix(params, 'email')}`;
      if (params.has('source_id')) return sql`select email from pro_entitlements where source = 'stripe' and source_id = ${prefix(params, 'source_id')}`;
      if (params.has('evidence->>customer')) return sql`select source_id,email,expires_at,evidence from pro_entitlements where source = 'stripe' and evidence->>'customer' = ${prefix(params, 'evidence->>customer')} order by source_id limit 100 offset ${Number(params.get('offset'))}`;
      return sql`select source_id from pro_entitlements where source = 'stripe' order by updated_at limit 20`;
    case 'pro_stripe_events:GET':
      return sql`select event_id from pro_stripe_events where event_id = ${prefix(params, 'event_id')}`;
    case 'pro_stripe_events:POST':
      return sql`insert into pro_stripe_events(event_id) values (${body.event_id}) on conflict do nothing`;
    case 'pro_sync_lease:DELETE':
      return sql`delete from pro_sync_lease where id = 1 and token = ${prefix(params, 'token')}`;
    default: fail(500, 'Unsupported account operation.');
  }
}

export async function neonRpc(name, args) {
  const sql = database();
  switch (name) {
    case 'pro_backend_ready': await sql`select token_hash from pro_sessions limit 0`; return true;
    case 'pro_rate_limit': return (await sql`select pro_rate_limit(${args.p_key}, ${args.p_limit}, ${args.p_seconds}) as result`)[0].result;
    case 'pro_save_free': return (await sql`select pro_save_free(${args.p_user}, ${args.p_request}, ${JSON.stringify(args.p_result)}::jsonb) as result`)[0].result;
    case 'pro_lease': return (await sql`select pro_lease(${args.p_token}) as result`)[0].result;
    case 'pro_set_entitlement': await sql`select pro_set_entitlement(${JSON.stringify(args.p_grant)}::jsonb)`; return;
    default: fail(500, 'Unsupported account operation.');
  }
}
