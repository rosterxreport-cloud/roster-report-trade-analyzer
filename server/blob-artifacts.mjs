import { get } from '@vercel/blob';
import { fail } from './domain.mjs';

const unavailable = () => fail(503, 'Release-approved data is not available for this tool yet.');
const allowedPath = /^(?:nba\/(?:basic|distributions|roster-weekly)|(?:nba|nfl)\/(?:slates|slates\/[-a-zA-Z0-9_]{1,80}))\.json$/;

export async function readBlobArtifact(path) {
  if (!allowedPath.test(path)) unavailable();
  try {
    const result = await get(path, { access: 'private', useCache: false, abortSignal: AbortSignal.timeout(15000) });
    if (result?.statusCode !== 200) unavailable();
    return await new Response(result.stream).json();
  } catch {
    unavailable();
  }
}
