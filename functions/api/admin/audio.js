// The library's MP3s made AAC 96 (cloudflare/aac96.js): what the "AAC 96"
// workflow (.github/workflows/aac96.yml, scripts/audio/aac96_ci.py) does
// through here, and only it (its GitHub token, checked strictly: this
// repository by its numbers, the main branch, started by hand, on GitHub's
// own machines). Nothing here writes over a file it did not make.
//
// POST { action: 'state', ids }  → each track (100 at most) as the bucket has it:
//        { id, url, mp3: { key, size, etag } | null, copy: { key, size, etag, ours, sourceEtag, sha256 } | null }
// PUT  ?key=<the MP3's key>      → its copy, X.m4a beside X.mp3, the request's body streamed into the
//        bucket as it comes (never held whole: a Function has 128 MB). Headers: content-type audio/mp4,
//        content-length (95 MB at most), x-source-etag (the MP3's ETag as converted), x-sha256 (the
//        copy's, hex; the bucket refuses a body that is not that), x-seconds (its length). Kept only
//        if its index comes first (+faststart); an earlier copy of the same MP3, the same bytes, is
//        "already" there; anything else there is left alone (409)
// POST { action: 'swap', ids }   → each track (20 at most) from its MP3 to its copy, once the copy is
//        checked again (ours, of this MP3 as it is now, audio/mp4, index first) and only if the track
//        still has that MP3 (a change made meanwhile wins). The MP3 stays, for the way back
// POST { action: 'unswap', ids } → back: each track (20 at most) from its copy to its MP3, if still there
// The apps' library files follow within minutes (cloudflare/server-api.js db() marks the change).
import { json, db } from '../../../cloudflare/server-api.js';
import { githubWorkflowCaller } from '../../../cloudflare/github-oidc.js';
import {
  AAC_TYPE, MAX_AAC_BYTES, MADE_BY, copyKeyOf, copyUrlOf, sourceUrlOf, keyOfUrl, moovFirst, bareEtag, isCopyOf,
} from '../../../cloudflare/aac96.js';

export const WORKFLOW = {
  audience: 'soutalahzan-aac96',
  repository: 'zafirai121/sout_al_ahzan_web',
  workflow: '.github/workflows/aac96.yml',
  ref: 'refs/heads/main',
  repositoryId: '1289087434',
  ownerId: '208250152',
  events: ['workflow_dispatch'],
  runner: 'github-hosted',
};
const MIN_BYTES = 1024;
const MAX_SECONDS = 6 * 60 * 60;
// Not the library's songs: never written beside
const NOT_AUDIO = /^(backups|thumbs|library|cutouts|lyrics)\//;

// Short answers only: they end up in a public repository's run logs
const refused = (error, status) => json({ error }, status);

async function caller(request, env) {
  if (!env.R2 || !env.SUPABASE_SERVICE_ROLE_KEY) return refused('server not configured', 500);
  if (!(await githubWorkflowCaller(request, WORKFLOW))) return refused('forbidden', 403);
  return null;
}

function guarded(handler) {
  return async (context) => {
    try {
      return await handler(context);
    } catch (e) {
      console.error('admin/audio', e?.stack || e); // the server's log, not the answer
      return refused('failed', 500);
    }
  };
}

const idsOf = (body, most) => {
  const ids = Array.isArray(body?.ids) ? body.ids : [];
  if (!ids.length || ids.length > most || ids.some((n) => !Number.isInteger(n) || n <= 0)) return null;
  return [...new Set(ids)];
};

async function tracks(env, ids) {
  const res = await db(env, `audio_library?select=id,file_url&id=in.(${ids.join(',')})`);
  if (!res.ok) throw new Error(`audio_library: ${res.status}`);
  return res.json();
}

const sizeOf = (h) => (h ? { key: h.key, size: h.size, etag: bareEtag(h.etag) } : null);

/** Whether the copy's boxes put its index first, read from the bucket 16 bytes at a time. */
const indexFirst = (r2, key) => moovFirst(async (offset) => {
  const part = await r2.get(key, { range: { offset, length: 16 } });
  return part ? new Uint8Array(await part.arrayBuffer()) : new Uint8Array();
});

/** What makes [copy] fit to play in place of [mp3] (null when it is), as said in a run's log. */
async function unfit(r2, mp3, copy, mp3Key) {
  if (!mp3) return 'its MP3 is not in the bucket';
  if (!copy) return 'no copy yet';
  if (!isCopyOf(copy, mp3Key)) return 'what is there is not our copy of it';
  if (copy.customMetadata.sourceEtag !== bareEtag(mp3.etag)) return 'the MP3 changed since it was converted';
  if (copy.httpMetadata?.contentType !== AAC_TYPE) return 'the copy is not audio/mp4';
  if (copy.size < MIN_BYTES) return 'the copy is too small';
  if (!(await indexFirst(r2, copy.key))) return 'the copy does not start with its index';
  return null;
}

export const onRequestPost = guarded(async ({ request, env }) => {
  const denied = await caller(request, env);
  if (denied) return denied;
  const body = await request.json().catch(() => null);

  if (body?.action === 'state') {
    const ids = idsOf(body, 100);
    if (!ids) return refused('1 to 100 ids', 400);
    const out = await Promise.all((await tracks(env, ids)).map(async (row) => {
      const key = keyOfUrl(row.file_url);
      let mp3Key = null;
      let copyKey = null;
      if (key && copyKeyOf(key)) { mp3Key = key; copyKey = copyKeyOf(key); }
      else if (key && /\.m4a$/.test(key)) copyKey = key;
      const copy = copyKey ? await env.R2.head(copyKey) : null;
      if (!mp3Key && copy?.customMetadata?.by === MADE_BY && copyKeyOf(copy.customMetadata.source) === copyKey) mp3Key = copy.customMetadata.source;
      const mp3 = mp3Key ? await env.R2.head(mp3Key) : null;
      return {
        id: row.id,
        url: row.file_url,
        mp3: sizeOf(mp3),
        copy: copy && {
          ...sizeOf(copy),
          ours: Boolean(mp3Key) && isCopyOf(copy, mp3Key),
          sourceEtag: copy.customMetadata?.sourceEtag || null,
          sha256: copy.customMetadata?.sha256 || null,
        },
      };
    }));
    return json({ tracks: out });
  }

  if (body?.action === 'swap' || body?.action === 'unswap') {
    const ids = idsOf(body, 20);
    if (!ids) return refused('1 to 20 ids', 400);
    const done = [];
    const skipped = [];
    const rows = await tracks(env, ids);
    for (const id of ids) if (!rows.some((r) => r.id === id)) skipped.push([id, 'no such track']);
    for (const row of rows) {
      const url = row.file_url;
      let to;
      if (body.action === 'swap') {
        to = copyUrlOf(url);
        const mp3Key = keyOfUrl(url);
        if (!to || !mp3Key || !copyKeyOf(mp3Key)) { skipped.push([row.id, /\.m4a$/.test(url || '') ? 'already its copy' : 'not an MP3 of ours']); continue; }
        const copyKey = copyKeyOf(mp3Key);
        if (keyOfUrl(to) !== copyKey) { skipped.push([row.id, 'its address does not name its copy']); continue; }
        const [mp3, copy] = await Promise.all([env.R2.head(mp3Key), env.R2.head(copyKey)]);
        const why = await unfit(env.R2, mp3, copy, mp3Key);
        if (why) { skipped.push([row.id, why]); continue; }
      } else {
        const copyKey = keyOfUrl(url);
        if (!copyKey || !/\.m4a$/.test(url)) { skipped.push([row.id, 'not on a copy']); continue; }
        const copy = await env.R2.head(copyKey);
        const mp3Key = copy?.customMetadata?.by === MADE_BY ? copy.customMetadata.source : null;
        if (!mp3Key || copyKeyOf(mp3Key) !== copyKey) { skipped.push([row.id, 'not our copy']); continue; }
        to = sourceUrlOf(url, mp3Key);
        if (!to || keyOfUrl(to) !== mp3Key) { skipped.push([row.id, 'its MP3 address cannot be made']); continue; }
        if (!(await env.R2.head(mp3Key))) { skipped.push([row.id, 'its MP3 is not in the bucket']); continue; }
      }
      // Only if the track still has the file it had when read: a change made meanwhile wins
      const res = await db(env, `audio_library?id=eq.${row.id}&file_url=eq.${encodeURIComponent(url)}&select=id`, {
        method: 'PATCH',
        headers: { prefer: 'return=representation' },
        body: JSON.stringify({ file_url: to }),
      });
      if (!res.ok) { skipped.push([row.id, `database ${res.status}`]); continue; }
      if ((await res.json()).length) done.push(row.id); else skipped.push([row.id, 'changed meanwhile']);
    }
    return json({ [body.action === 'swap' ? 'swapped' : 'unswapped']: done, skipped });
  }

  return refused('unknown action', 400);
});

export const onRequestPut = guarded(async ({ request, env }) => {
  const denied = await caller(request, env);
  if (denied) return denied;
  const mp3Key = new URL(request.url).searchParams.get('key') || '';
  const copyKey = copyKeyOf(mp3Key);
  if (!copyKey || mp3Key.length > 1024 || mp3Key.startsWith('/') || mp3Key.split('/').some((p) => p === '' || p === '.' || p === '..') || NOT_AUDIO.test(mp3Key)) {
    return refused('not an MP3 of the library', 400);
  }
  if ((request.headers.get('content-type') || '').split(';')[0].trim() !== AAC_TYPE) return refused('audio/mp4 only', 415);
  const size = Number(request.headers.get('content-length'));
  if (!Number.isInteger(size) || size <= 0) return refused('content-length required', 411);
  if (size < MIN_BYTES || size > MAX_AAC_BYTES) return refused('size out of range', 413);
  const sha256 = (request.headers.get('x-sha256') || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha256)) return refused('x-sha256 required', 400);
  const sourceEtag = bareEtag(request.headers.get('x-source-etag'));
  if (!sourceEtag || sourceEtag.length > 100) return refused('x-source-etag required', 400);
  const seconds = Number(request.headers.get('x-seconds') || 0);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_SECONDS) return refused('x-seconds out of range', 400);

  const [mp3, there] = await Promise.all([env.R2.head(mp3Key), env.R2.head(copyKey)]);
  if (!mp3) return refused('the MP3 is not in the bucket', 404);
  if (bareEtag(mp3.etag) !== sourceEtag) return refused('the MP3 changed since it was converted', 409);
  if (there) {
    const same = isCopyOf(there, mp3Key) && there.customMetadata.sourceEtag === sourceEtag && there.customMetadata.sha256 === sha256;
    return same ? json({ key: copyKey, size: there.size, etag: bareEtag(there.etag), already: true }) : refused('something else is there', 409);
  }

  let stored;
  try {
    // Streamed: request.body with its content-length goes to the bucket as it arrives
    stored = await env.R2.put(copyKey, request.body, {
      onlyIf: new Headers({ 'if-none-match': '*' }), // nothing written over, even by a run alongside
      sha256,
      httpMetadata: { contentType: AAC_TYPE, ...(mp3.httpMetadata?.cacheControl && { cacheControl: mp3.httpMetadata.cacheControl }) },
      customMetadata: {
        by: MADE_BY,
        source: mp3Key,
        sourceEtag,
        sourceSize: String(mp3.size),
        sha256,
        seconds: seconds ? seconds.toFixed(2) : '',
        at: new Date().toISOString(),
      },
    });
  } catch (e) {
    console.error('admin/audio put', e?.message || e);
    return refused('the bucket refused the body (not the bytes announced)', 400);
  }
  if (!stored) return refused('something else is there', 409);
  if (!(await indexFirst(env.R2, copyKey))) {
    await env.R2.delete(copyKey);
    return refused('not an MP4 with its index first', 422);
  }
  return json({ key: copyKey, size: stored.size, etag: bareEtag(stored.etag) }, 201);
});
