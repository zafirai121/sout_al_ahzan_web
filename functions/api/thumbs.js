// Small copies of the covers: thumbs/<size>/<the cover's key> in the R2 bucket
// behind soutalahzan.com, a WebP whose shorter side is <size> px, 192, 384 or
// 640 (or the cover's own size when smaller; see cloudflare/thumbs.js). The
// website and the apps show the smallest one at least as wide as the cover is
// drawn (rows, tiles, cards, the mini player) and the cover itself above 640;
// a cover without one yet is shown from the next size up, or as stored.
//
// Who may write them: this repository's own workflow (.github/workflows/
// thumbs.yml, run on main), for any cover, proving who it is with GitHub's
// OpenID Connect token (see cloudflare/github-oidc.js); and the signed-in
// person who has just uploaded a cover, for theirs only (user_uploads/<their
// id>/), so the copy is there before anyone sees the track. Only the workflow
// may list them.
//
// GET  /api/thumbs?size=…&cursor=…           → { size, keys: [cover keys that have one of that size], cursor }
// POST /api/thumbs?for=<cover URL>&size=…     body: the WebP (or JPEG) → { key }
// (size: 192, 384 or 640; 640 when not given, as before the other two)
import { json, getCaller } from '../../cloudflare/server-api.js';
import { githubWorkflowCaller } from '../../cloudflare/github-oidc.js';
import { thumbSize, thumbPrefix } from '../../cloudflare/thumbs.js';

const OWN = 'https://soutalahzan.com/';
const MAX_BYTES = 1024 * 1024;
const WORKFLOW = {
  audience: 'soutalahzan-thumbs',
  repository: 'zafirai121/sout_al_ahzan_web',
  workflow: '.github/workflows/thumbs.yml',
  ref: 'refs/heads/main',
};

export async function onRequestGet({ request, env }) {
  if (!env.R2) return json({ error: 'R2 binding is not configured' }, 500);
  if (!(await githubWorkflowCaller(request, WORKFLOW))) return json({ error: 'forbidden' }, 403);
  const params = new URL(request.url).searchParams;
  const size = thumbSize(params.get('size'));
  if (!size) return json({ error: 'size: 192, 384 or 640' }, 400);
  const prefix = thumbPrefix(size);
  const page = await env.R2.list({ prefix, cursor: params.get('cursor') || undefined, limit: 1000 });
  // size: told back, so the workflow knows it is not talking to the endpoint from before the sizes
  return json({ size, keys: page.objects.map((o) => o.key.slice(prefix.length)), cursor: page.truncated ? page.cursor : null });
}

const TYPES = {
  'image/webp': (b) => tag(b, 0) === 'RIFF' && tag(b, 8) === 'WEBP',
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
};
const tag = (bytes, from) => String.fromCharCode(...bytes.slice(from, from + 4));

async function mayStore(request, key) {
  if (await githubWorkflowCaller(request, WORKFLOW)) return true;
  const caller = await getCaller(request).catch(() => null);
  return !!caller && !caller.isAnonymous && key.startsWith(`user_uploads/${caller.uid}/`);
}

export async function onRequestPost({ request, env }) {
  if (!env.R2) return json({ error: 'R2 binding is not configured' }, 500);

  // The cover it is the small copy of: one of ours, stored in the bucket
  const params = new URL(request.url).searchParams;
  const size = thumbSize(params.get('size'));
  if (!size) return json({ error: 'size: 192, 384 or 640' }, 400);
  const forUrl = params.get('for') || '';
  if (!forUrl.startsWith(OWN)) return json({ error: 'not one of our covers' }, 400);
  let key;
  try {
    key = decodeURIComponent(new URL(forUrl).pathname.slice(1));
  } catch {
    return json({ error: 'invalid cover url' }, 400);
  }
  if (!key || key.startsWith('thumbs/') || key.startsWith('cdn-cgi/')) return json({ error: 'invalid cover url' }, 400);
  if (!(await mayStore(request, key))) return json({ error: 'forbidden' }, 403);
  const cover = await env.R2.head(key);
  if (!cover) return json({ error: 'cover not found' }, 404);

  const type = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!TYPES[type]) return json({ error: 'a WebP or JPEG image is expected' }, 415);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length || bytes.length > MAX_BYTES) return json({ error: 'invalid size' }, 413);
  if (!TYPES[type](bytes)) return json({ error: 'not the image it says' }, 415);

  await env.R2.put(thumbPrefix(size) + key, bytes, {
    httpMetadata: { contentType: type, cacheControl: 'public, max-age=2592000' },
    customMetadata: { cover: cover.etag },
  });
  return json({ key: thumbPrefix(size) + key });
}
