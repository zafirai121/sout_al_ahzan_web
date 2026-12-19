// The library's files on soutalahzan.com (see cloudflare/library_snapshot.js),
// written for scripts/library-snapshot.mjs, which only the workflow
// .github/workflows/library-snapshot.yml runs: it proves who it is with
// GitHub's OpenID Connect token (cloudflare/github-oidc.js); nothing else may
// ask.
//
// GET                      → { pointer, changed_at }  (the current pointer and the
//                            site's last change, read from the bucket itself)
// PUT ?name=tracks-….json  body: the file; header x-content-sha256: its SHA-256.
//                          R2 checks the SHA-256 itself and refuses a file that
//                          doesn't match; a file is written once, never replaced.
// POST { pointer, force }  → moves the pointer to files already written, once
//                          they are checked again (names, sizes, SHA-256, and no
//                          far fewer tracks than before unless forced); then only
//                          the newest three of each file stay in the bucket.
import { json } from '../../cloudflare/server-api.js';
import { githubWorkflowCaller } from '../../cloudflare/github-oidc.js';
import {
  PREFIX, POINTER_KEY, CHANGED_KEY, MAX_FILE_BYTES, IMMUTABLE, POINTER_CACHE, JSON_TYPE,
  parseFileName, fileName, isSha, checkPointer, oldFiles,
} from '../../cloudflare/library_snapshot.js';

const WORKFLOW = {
  audience: 'soutalahzan-library-snapshot',
  repository: 'zafirai121/sout_al_ahzan_web',
  workflow: '.github/workflows/library-snapshot.yml',
  ref: 'refs/heads/main',
};

async function allowed(request, env) {
  if (!env.R2) return json({ error: 'R2 binding is not configured' }, 500);
  if (!(await githubWorkflowCaller(request, WORKFLOW))) return json({ error: 'forbidden' }, 403);
  return null;
}

async function readJson(env, key) {
  const object = await env.R2.get(key);
  if (!object) return null;
  try { return JSON.parse(await object.text()); } catch { return null; }
}

export async function onRequestGet({ request, env }) {
  const refused = await allowed(request, env);
  if (refused) return refused;
  const [pointer, changed] = await Promise.all([readJson(env, POINTER_KEY), readJson(env, CHANGED_KEY)]);
  return json({ pointer, changed_at: typeof changed?.at === 'string' ? changed.at : null });
}

export async function onRequestPut({ request, env }) {
  const refused = await allowed(request, env);
  if (refused) return refused;
  const name = new URL(request.url).searchParams.get('name') || '';
  const parsed = parseFileName(name);
  const sha = request.headers.get('x-content-sha256') || '';
  if (!parsed || !isSha(sha) || sha.slice(0, 16) !== parsed.prefix) return json({ error: 'name or SHA-256' }, 400);
  const size = Number(request.headers.get('content-length'));
  if (!Number.isInteger(size) || size < 2 || size > MAX_FILE_BYTES || !request.body) return json({ error: 'size' }, 400);

  const key = PREFIX + name;
  const existing = await env.R2.head(key);
  if (existing) {
    await request.body.cancel().catch(() => {});
    if (existing.size === size && existing.customMetadata?.sha256 === sha) return json({ stored: false, exists: true, size });
    return json({ error: 'a different file has this name' }, 409);
  }
  try {
    await env.R2.put(key, request.body, {
      sha256: sha,
      httpMetadata: { contentType: JSON_TYPE, cacheControl: IMMUTABLE },
      customMetadata: { sha256: sha },
    });
  } catch (err) {
    console.error('library-snapshot: file refused', key, err?.message || err);
    return json({ error: 'the file does not match its SHA-256' }, 422);
  }
  return json({ stored: true, size });
}

// Only the pointer's own fields are written
function cleanPointer(p) {
  const file = (f, extra = {}) => ({ url: f.url, sha256: f.sha256, count: f.count, bytes: f.bytes, ...extra });
  return {
    version: 1,
    generated_at: p.generated_at,
    checked_at: p.checked_at,
    content_hash: p.content_hash,
    tracks: file(p.tracks, { max_id: p.tracks.max_id }),
    reciters: file(p.reciters),
  };
}

export async function onRequestPost({ request, env }) {
  const refused = await allowed(request, env);
  if (refused) return refused;
  const body = await request.json().catch(() => null);
  const force = body?.force === true;
  const previous = await readJson(env, POINTER_KEY);
  const problem = checkPointer(body?.pointer, previous, { force });
  if (problem) return json({ error: problem }, 422);
  const pointer = cleanPointer(body.pointer);

  for (const kind of ['tracks', 'reciters']) {
    const f = pointer[kind];
    const object = await env.R2.head(PREFIX + fileName(kind, f.sha256));
    if (!object) return json({ error: `${kind}: file not written` }, 422);
    if (object.size !== f.bytes || object.customMetadata?.sha256 !== f.sha256) return json({ error: `${kind}: file differs` }, 422);
  }

  await env.R2.put(POINTER_KEY, JSON.stringify(pointer), { httpMetadata: { contentType: JSON_TYPE, cacheControl: POINTER_CACHE } });
  const removed = await removeOld(env, [pointer, previous]);
  return json({ ok: true, tracks: pointer.tracks.count, reciters: pointer.reciters.count, removed });
}

// Of each file, only the newest three stay (the ones the current and previous
// pointers name always among them: an app that has just read the previous
// pointer still finds its files); the rest are removed
async function removeOld(env, pointers) {
  const objects = [];
  let cursor;
  do {
    const page = await env.R2.list({ prefix: PREFIX, cursor, limit: 1000 });
    objects.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const old = oldFiles(objects, pointers);
  for (let i = 0; i < old.length; i += 1000) await env.R2.delete(old.slice(i, i + 1000));
  return old.length;
}
