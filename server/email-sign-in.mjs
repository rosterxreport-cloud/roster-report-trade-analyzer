import { createHash, randomBytes } from 'node:crypto';
import { database } from './neon-store.mjs';
import { fail } from './domain.mjs';

const randomToken = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

export function emailReady() {
  return Boolean(process.env.RESEND_API_KEY);
}

export async function sendSignInLink(email, origin, browserToken) {
  if (!emailReady()) fail(503, 'Email sign-in is being configured.');
  const browser = validToken(browserToken) ? browserToken : randomToken();
  const token = randomToken();
  const sql = database();
  const url = new URL('/account/', origin);
  url.hash = 'sign-in=' + token;
  await sql.transaction([
    sql`delete from pro_sign_in_links where expires_at < now()`,
    sql`delete from pro_sessions where expires_at < now()`,
    sql`insert into pro_sign_in_links(token_hash,browser_hash,email,expires_at)
      values (${hash(token)},${hash(browser)},${email},now()+interval '15 minutes')`
  ]);
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'The Roster Report <noreply@auth.rosterreport.app>',
      to: [email],
      subject: 'Your Roster Report sign-in link',
      text: 'Open this link in the browser where you requested it. It expires in 15 minutes.\n\n' + url.href
    }),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    await sql`delete from pro_sign_in_links where token_hash = ${hash(token)}`;
    fail(503, 'Sign-in email could not be sent. Please try again.');
  }
  return browser;
}

export async function redeemSignInLink(token, browser) {
  if (!validToken(token) || !validToken(browser)) fail(401, 'Request a new link in this browser.');
  const sql = database();
  const session = randomToken();
  const [user] = await sql`
    with claimed as (
      delete from pro_sign_in_links where token_hash = ${hash(token)}
        and browser_hash = ${hash(browser)} and expires_at > now() returning email
    ), account as (
      insert into pro_users(email) select email from claimed
      on conflict(email) do update set email = excluded.email returning id,email
    ), saved as (
      insert into pro_sessions(token_hash,user_id,expires_at)
      select ${hash(session)},id,now()+interval '7 days' from account returning user_id
    )
    select id,email from account join saved on saved.user_id = account.id`;
  if (!user) fail(401, 'This link expired or was already used. Request a new one.');
  return { user, session };
}

export async function sessionUser(token) {
  if (!validToken(token)) fail(401, 'Sign in to use this tool.');
  const [user] = await database()`select u.id,u.email from pro_sessions s join pro_users u on u.id=s.user_id
    where s.token_hash=${hash(token)} and s.expires_at>now()`;
  if (!user) fail(401, 'Your session has ended. Please sign in again.');
  return user;
}

export async function revokeSession(token) {
  if (validToken(token)) await database()`delete from pro_sessions where token_hash=${hash(token)}`;
}
