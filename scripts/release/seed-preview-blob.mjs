import assert from 'node:assert/strict';
import { get, put } from '@vercel/blob';
import { validatePublishedObject } from '../../server/dfs-publisher.mjs';

const source = 'https://zretrikowlvfvdrnnoil.supabase.co/functions/v1/toolkit-blob-transfer';
const fixedPaths = ['nba/basic.json', 'nba/distributions.json', 'nba/roster-weekly.json'];

export async function seedPreviewBlob(config) {
  const { token, expiresAt } = JSON.parse(config);
  if (Date.now() >= expiresAt) return;
  if (process.env.BLOB_STORE_ID !== 'store_vCREcpoWDUKchk5p') {
    throw new Error('The migration preview is missing its private Blob store.');
  }
  const read = async path => {
    const response = await fetch(source, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ path })
    });
    if (!response.ok) throw new Error(`Source declined ${path} (${response.status}).`);
    return await response.json();
  };
  const write = async (path, data) => {
    const body = JSON.stringify(data);
    await put(path, body, {
      access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json'
    });
    const copy = await get(path, { access: 'private', useCache: false });
    assert.equal(copy?.statusCode, 200);
    assert.equal(await new Response(copy.stream).text(), body);
    console.log('Private Blob readback verified for', path);
  };
  for (const path of fixedPaths) {
    const data = await read(path);
    if (path === 'nba/roster-weekly.json') {
      try {
        validatePublishedObject(path, data);
      } catch {
        console.log('Weekly NBA roster feed did not pass its freshness or release checks and was skipped.');
        continue;
      }
    } else {
      validatePublishedObject(path, data);
    }
    await write(path, data);
  }
  for (const sport of ['nba', 'nfl']) {
    const path = sport + '/slates.json';
    const catalog = await read(path);
    const now = Date.now();
    assert.ok(Array.isArray(catalog.slates) && catalog.slates.length > 0 && catalog.slates.length <= 40);
    assert.ok(Date.parse(catalog.capturedAt) <= now);
    const ids = new Set();
    for (const { id, name, locksAt } of catalog.slates) {
      assert.ok(/^[-a-zA-Z0-9_]{1,80}$/.test(id) && !ids.has(id) && name && Date.parse(locksAt) > now);
      ids.add(id);
      const slatePath = sport + '/slates/' + id + '.json';
      const slate = validatePublishedObject(slatePath, await read(slatePath), now);
      assert.equal(slate.validUntil, locksAt);
      await write(slatePath, slate);
    }
    await write(path, catalog);
  }
}
