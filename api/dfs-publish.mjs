import { createHash } from 'node:crypto';
import { get, put, list, del } from '@vercel/blob';
import { createPublisher } from '../server/dfs-publisher.mjs';
import { database, neonAccounts } from '../server/neon-store.mjs';

const read = async path => {
  const file = await get(path, { access: 'private', useCache: false });
  return file?.statusCode === 200 ? new Response(file.stream).text() : null;
};

async function pruneSlates(path, body) {
  const prefix = path.replace(/\.json$/, '/');
  const active = new Set(JSON.parse(body).slates.map(({ id }) => prefix + id + '.json'));
  const cutoff = Date.now() - 72 * 60 * 60 * 1000;
  const { blobs } = await list({ prefix, limit: 250 });
  const expired = blobs.filter(blob => !active.has(blob.pathname) && new Date(blob.uploadedAt).getTime() < cutoff);
  if (expired.length) await del(expired.map(blob => blob.url));
}

const storage = {
  read,
  async write(path, body) {
    try {
      await put(path, body, {
        access: 'private', addRandomSuffix: false, allowOverwrite: !path.includes('/slates/'),
        contentType: 'application/json'
      });
    } catch (error) {
      if (path.includes("/slates/") && (await read(path)) === body) return true;
      throw error;
    }
    if ((await read(path)) !== body) throw new Error('Published Blob checksum did not match.');
    if (path.endsWith('/slates.json')) {
      try {
        await pruneSlates(path, body);
      } catch {
        console.error('Expired DFS snapshot cleanup failed.');
      }
    }
    return true;
  },
  async coordinate(operation, id) {
    const sql = database();
    const rows = operation === 'acquire'
      ? await sql`select dfs_acquire_runner(${id}) as result`
      : await sql`select dfs_release_runner(${id}) as result`;
    return rows[0].result;
  }
};

export async function POST(request) {
  const token = process.env.DFS_PUBLISH_TOKEN;
  if (!neonAccounts() || !token) return new Response(null, { status: 404 });
  const expectedTokenHash = createHash('sha256').update(token).digest('hex');
  return createPublisher({ expectedTokenHash, storage })(request);
}
