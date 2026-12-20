// The covers' small copies in three sizes (cloudflare/thumbs.js): 192 and 384
// for the rows and tiles of the lists, 640 as before. The endpoint keeps each
// size apart, says which it answers (the workflow waits out the endpoint from
// before the sizes, which would have stored a 192 px copy as the 640 one), and
// a cover removed takes all three with it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { THUMB_SIZES, thumbSize, thumbKeys } from '../../cloudflare/thumbs.js';
import { onRequestGet, onRequestPost } from '../../functions/api/thumbs.js';
import { onRequestPost as adminLibrary } from '../../functions/api/admin/library.js';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

// GitHub's signing key, made here: tokens signed with it pass as GitHub's
const ISSUER = 'https://token.actions.githubusercontent.com';
const github = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwks = { keys: [{ ...(await crypto.subtle.exportKey('jwk', github.publicKey)), kid: 'gh1', alg: 'RS256', use: 'sig' }] };
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
async function workflowToken(audience, workflow) {
  const now = Math.floor(Date.now() / 1000);
  const body = {
    iss: ISSUER, aud: audience, repository: 'zafirai121/sout_al_ahzan_web', ref: 'refs/heads/main',
    workflow_ref: `zafirai121/sout_al_ahzan_web/.github/workflows/${workflow}@refs/heads/main`, iat: now, nbf: now, exp: now + 300,
  };
  const head = b64url(JSON.stringify({ alg: 'RS256', kid: 'gh1', typ: 'JWT' }));
  const payload = b64url(JSON.stringify(body));
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', github.privateKey, new TextEncoder().encode(`${head}.${payload}`));
  return `${head}.${payload}.${b64url(new Uint8Array(signature))}`;
}

// The bucket, in memory
function bucket(keys = []) {
  const objects = new Map(keys.map((k) => [k, { key: k, etag: `e-${k.length}`, uploaded: new Date(Date.now() - 5 * 86400000), size: 1 }]));
  return {
    objects,
    deleted: [],
    async head(key) { return objects.get(key) || null; },
    async put(key, bytes, opts) { objects.set(key, { key, etag: 'new', uploaded: new Date(), size: bytes.length, ...opts }); },
    async list({ prefix }) { return { objects: [...objects.values()].filter((o) => o.key.startsWith(prefix)), truncated: false }; },
    async delete(keys) { for (const k of [].concat(keys)) { this.deleted.push(k); objects.delete(k); } },
  };
}

const COVER = 'user_uploads/u1/image_1.jpg';
const WEBP = new Uint8Array([...new TextEncoder().encode('RIFF'), 0, 0, 0, 0, ...new TextEncoder().encode('WEBPVP8 '), 1, 2, 3]);
function network({ user = { id: 'u1' }, tracks = [] } = {}) {
  globalThis.fetch = async (url) => {
    const u = decodeURIComponent(String(url));
    if (u === `${ISSUER}/.well-known/jwks`) return Response.json(jwks);
    if (u.includes('/auth/v1/user')) return user ? Response.json(user) : new Response('{}', { status: 401 });
    if (u.includes('/rest/v1/audio_library')) return Response.json(tracks);
    if (u.includes('/rest/v1/profiles')) return Response.json([]);
    throw new Error(`unexpected ${u}`);
  };
}
const post = (query, bearer = 'user-token', body = WEBP) => new Request(`https://web.soutalahzan.com/api/thumbs?${query}`, {
  method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'image/webp' }, body,
});
const forCover = `for=${encodeURIComponent(`https://soutalahzan.com/${COVER}`)}`;

test('theThreeSizes', () => {
  assert.deepEqual(THUMB_SIZES, [192, 384, 640]);
  assert.equal(thumbSize(null), 640);
  assert.equal(thumbSize(''), 640);
  assert.equal(thumbSize('192'), 192);
  assert.equal(thumbSize('384'), 384);
  assert.equal(thumbSize('100'), null);
  assert.equal(thumbSize('640px'), null);
  assert.deepEqual(thumbKeys('a/b.jpg'), ['thumbs/192/a/b.jpg', 'thumbs/384/a/b.jpg', 'thumbs/640/a/b.jpg']);
  // The workflow runs on its own (copied out of the repository): the same sizes, written there,
  // smallest first so the 640 copy is written last (an endpoint from before the sizes stores
  // any size as the 640 one)
  const script = read('scripts/thumbs.mjs');
  const sizes = /const SIZES = \[([^\]]+)\]/.exec(script)[1].split(',').map(Number);
  assert.deepEqual(sizes, THUMB_SIZES);
  // A copy stored under the wrong size is told only after the others are written
  assert.match(script, /wrong\.push\(/);
  assert.match(script, /if \(wrong\.length\) throw/);
});

test('anUploaderStoresEachSizeApart', async () => {
  network();
  const env = { R2: bucket([COVER]) };
  for (const size of [192, 384]) {
    const res = await onRequestPost({ request: post(`${forCover}&size=${size}`), env });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { key: `thumbs/${size}/${COVER}` });
  }
  // No size: the 640 one, as the apps send it today
  const plain = await onRequestPost({ request: post(forCover), env });
  assert.deepEqual(await plain.json(), { key: `thumbs/640/${COVER}` });
  assert.deepEqual([...env.R2.objects.keys()].sort(), [COVER, ...thumbKeys(COVER)].sort());

  assert.equal((await onRequestPost({ request: post(`${forCover}&size=100`), env })).status, 400);
  // Not a copy of a copy, and not someone else's cover
  const ofCopy = `for=${encodeURIComponent(`https://soutalahzan.com/thumbs/192/${COVER}`)}&size=192`;
  assert.equal((await onRequestPost({ request: post(ofCopy), env })).status, 400);
  network({ user: { id: 'u2' } });
  assert.equal((await onRequestPost({ request: post(`${forCover}&size=192`), env })).status, 403);
});

test('theWorkflowListsOneSizeAndSaysWhich', async () => {
  network();
  const env = { R2: bucket([COVER, `thumbs/640/${COVER}`, `thumbs/640/b.jpg`, `thumbs/192/b.jpg`]) };
  const token = await workflowToken('soutalahzan-thumbs', 'thumbs.yml');
  const get = (query, bearer = token) => onRequestGet({ request: new Request(`https://web.soutalahzan.com/api/thumbs${query}`, { headers: { authorization: `Bearer ${bearer}` } }), env });
  assert.deepEqual(await (await get('?size=192')).json(), { size: 192, keys: ['b.jpg'], cursor: null });
  assert.deepEqual(await (await get('?size=384')).json(), { size: 384, keys: [], cursor: null });
  assert.deepEqual(await (await get('')).json(), { size: 640, keys: [COVER, 'b.jpg'], cursor: null });
  assert.equal((await get('?size=1')).status, 400);
  assert.equal((await get('?size=192', 'user-token')).status, 403);
  // The workflow itself: it stores the 192 one as the workflow too
  const res = await onRequestPost({ request: post(`for=${encodeURIComponent('https://soutalahzan.com/b.jpg')}&size=384`, token), env: { R2: bucket(['b.jpg']) } });
  assert.deepEqual(await res.json(), { key: 'thumbs/384/b.jpg' });
});

test('theWorkflowNeverStoresASizeAsAnother', () => {
  const script = read('scripts/thumbs.mjs');
  // The list of the endpoint from before the sizes (no size in it) is waited out...
  assert.match(script, /if \(page\.size !== size\)/);
  assert.match(script, /\/api\/thumbs\?size=\$\{size\}/);
  // ...and a copy stored anywhere but under its own size fails that cover (once the
  // others, the 640 one last, are written)
  assert.match(script, /if \(!stored\.startsWith\(`thumbs\/\$\{size\}\/`\)\) \{ wrong\.push/);
  assert.match(script, /&size=\$\{size\}/);
});

test('aRemovedUploadTakesEverySizeWithIt', async () => {
  network({ tracks: [] });
  const env = { R2: bucket([COVER, ...thumbKeys(COVER)]), SUPABASE_SERVICE_ROLE_KEY: 'k' };
  const token = await workflowToken('soutalahzan-library', 'library.yml');
  const res = await adminLibrary({
    request: new Request('https://web.soutalahzan.com/api/admin/library', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'delete-uploads', keys: [COVER] }),
    }),
    env,
  });
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual((await res.json()).deleted, [COVER]);
  assert.deepEqual(env.R2.deleted.sort(), [COVER, ...thumbKeys(COVER)].sort());
  assert.equal(env.R2.objects.size, 0);
  // A track removed in the library's tidying (cloudflare/copies.js): the same three
  assert.match(read('cloudflare/copies.js'), /files\.push\(key, \.\.\.thumbKeys\(key\)\)/);
});
