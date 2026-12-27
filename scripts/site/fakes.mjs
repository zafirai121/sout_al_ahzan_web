// What the tests of the site's functions stand in for: a bucket (R2) kept in
// memory, and GitHub's OpenID Connect tokens signed with a key made here, its
// public half served as GitHub's (fetch mocked by the test).
import { createHash, generateKeyPairSync, createSign } from 'node:crypto';

/** A bucket in memory with what the functions use of R2: head, get (ranges), put (onlyIf, sha256), delete, list. */
export function fakeBucket() {
  const objects = new Map();
  let etags = 0;
  const headOf = (key) => {
    const o = objects.get(key);
    if (!o) return null;
    return {
      key, size: o.bytes.length, etag: o.etag, httpEtag: `"${o.etag}"`, uploaded: o.uploaded,
      httpMetadata: { ...o.httpMetadata }, customMetadata: { ...o.customMetadata },
      checksums: { sha256: o.sha256 },
    };
  };
  const toBytes = async (value) => {
    if (value == null) return new Uint8Array();
    if (typeof value === 'string') return new TextEncoder().encode(value);
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (typeof value.getReader === 'function') return new Uint8Array(await new Response(value).arrayBuffer());
    throw new TypeError('fake bucket: value not supported');
  };
  const bucket = {
    objects,
    puts: [],
    async head(key) { return headOf(key); },
    async get(key, options = {}) {
      const h = headOf(key);
      if (!h) return null;
      let bytes = objects.get(key).bytes;
      const r = options.range;
      if (r) {
        const offset = r.suffix != null ? Math.max(0, bytes.length - r.suffix) : (r.offset || 0);
        const end = r.length != null ? offset + r.length : bytes.length;
        bytes = bytes.slice(offset, end);
      }
      return {
        ...h,
        body: new Response(bytes).body,
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        text: async () => new TextDecoder().decode(bytes),
        json: async () => JSON.parse(new TextDecoder().decode(bytes)),
      };
    },
    async put(key, value, options = {}) {
      const bodyIsStream = Boolean(value && typeof value.getReader === 'function');
      const only = options.onlyIf;
      const noneMatch = only instanceof Headers ? only.get('if-none-match') : only?.etagDoesNotMatch;
      const match = only instanceof Headers ? only.get('if-match') : only?.etagMatches;
      const there = objects.get(key);
      if (noneMatch === '*' && there) return null;
      if (noneMatch && noneMatch !== '*' && there && there.etag === noneMatch) return null;
      if (match && (!there || there.etag !== match)) return null;
      const bytes = await toBytes(value);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (options.sha256 && options.sha256 !== sha256) throw new Error('put: The SHA-256 checksum you specified did not match what we received. (10037)');
      const etag = `etag${++etags}`;
      objects.set(key, {
        bytes, etag, sha256, uploaded: options.uploaded || new Date(),
        httpMetadata: { ...(options.httpMetadata || {}) }, customMetadata: { ...(options.customMetadata || {}) },
      });
      bucket.puts.push({ key, bodyIsStream, size: bytes.length });
      return headOf(key);
    },
    async delete(keys) {
      for (const key of [].concat(keys)) objects.delete(key);
    },
    async list({ prefix = '', cursor, limit = 1000 } = {}) {
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const from = cursor ? Number(cursor) : 0;
      const page = keys.slice(from, from + limit);
      return { objects: page.map(headOf), truncated: from + limit < keys.length, cursor: String(from + limit) };
    },
    /** An object placed as it would be, [daysOld] days ago. */
    add(key, bytes, { contentType = 'audio/mpeg', customMetadata = {}, daysOld = 30 } = {}) {
      const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
      objects.set(key, {
        bytes: data, etag: `etag${++etags}`, sha256: createHash('sha256').update(data).digest('hex'),
        uploaded: new Date(Date.now() - daysOld * 86400000), httpMetadata: { contentType }, customMetadata,
      });
      return headOf(key);
    },
  };
  return bucket;
}

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

/** A key standing in for GitHub's: { jwks, sign(claims), claims(over) } */
export function fakeGithub() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  const kid = 'test-key';
  const jwks = { keys: [{ ...jwk, kid, alg: 'RS256', use: 'sig' }] };
  const sign = (claims, header = { alg: 'RS256', typ: 'JWT', kid }) => {
    const head = b64url(JSON.stringify(header));
    const body = b64url(JSON.stringify(claims));
    const signer = createSign('RSA-SHA256');
    signer.update(`${head}.${body}`);
    return `${head}.${body}.${b64url(signer.sign(privateKey))}`;
  };
  return { jwks, sign };
}

export const JWKS_URL = 'https://token.actions.githubusercontent.com/.well-known/jwks';

// ─── The database, as far as the functions query it (PostgREST) ──────────────

// "a","b\"c",12 → ['a', 'b"c', '12']
function listOf(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === '"') {
      let s = '';
      i++;
      while (i < text.length && text[i] !== '"') { if (text[i] === '\\') i++; s += text[i++]; }
      out.push(s);
      i++;
    } else {
      let j = text.indexOf(',', i);
      if (j < 0) j = text.length;
      out.push(text.slice(i, j));
      i = j;
    }
    if (text[i] === ',') i++;
  }
  return out;
}

// The list in parentheses that starts at [text][from] ("(" there), and where it ends
function parenAt(text, from) {
  let i = from + 1;
  let quoted = false;
  for (; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === '"') quoted = !quoted;
    else if (text[i] === ')' && !quoted) break;
  }
  return { inner: text.slice(from + 1, i), end: i + 1 };
}

function holds(row, column, op) {
  const v = row[column];
  if (op.startsWith('eq.')) return String(v) === op.slice(3);
  if (op.startsWith('neq.')) return String(v) !== op.slice(4);
  if (op === 'is.null') return v == null;
  if (op.startsWith('in.(')) return listOf(op.slice(4, -1)).includes(String(v));
  throw new Error(`fake db: filter ${column}=${op}`);
}

function orTest(row, text) {
  // (a.in.(…),b.eq.x)
  const body = text.slice(1, -1);
  let i = 0;
  while (i < body.length) {
    const m = /^(\w+)\.(\w+)\./.exec(body.slice(i));
    if (!m) throw new Error(`fake db: or=${text}`);
    i += m[0].length;
    let op;
    if (m[2] === 'in') { const p = parenAt(body, i); op = `in.(${p.inner})`; i = p.end; }
    else { let j = body.indexOf(',', i); if (j < 0) j = body.length; op = `${m[2]}.${body.slice(i, j)}`; i = j; }
    if (holds(row, m[1], op)) return true;
    if (body[i] === ',') i++;
  }
  return false;
}

/**
 * Tables in memory and fetch() answering the REST calls on them: { tables,
 * calls, handle(url, init) → Response | null (null: not a REST call) }.
 */
export function fakeDatabase(supabaseUrl, tables) {
  const calls = [];
  let nextId = 100000;
  const handle = async (url, init = {}) => {
    const u = String(url);
    const base = `${supabaseUrl}/rest/v1/`;
    if (!u.startsWith(base)) return null;
    const method = (init.method || 'GET').toUpperCase();
    const [table, query = ''] = u.slice(base.length).split('?');
    calls.push({ method, table, query: decodeURIComponent(query), body: init.body });
    const rows = (tables[table] ||= []);
    const params = new URLSearchParams(query);
    let select = null;
    let limit = Infinity;
    const filters = [];
    for (const [k, v] of params) {
      if (k === 'select') select = v;
      else if (k === 'limit') limit = Number(v);
      else if (k === 'order' || k === 'offset' || k === 'on_conflict') continue;
      else filters.push([k, v]);
    }
    const matches = (row) => filters.every(([k, v]) => (k === 'or' ? orTest(row, v) : holds(row, k, v)));
    const shape = (row) => {
      if (!select || select === '*') return { ...row };
      return Object.fromEntries(select.split(',').map((c) => [c, row[c] ?? null]));
    };
    const headers = new Headers(init.headers || {});
    const minimal = (headers.get('prefer') || '').includes('return=minimal');
    if (method === 'GET') return Response.json(rows.filter(matches).slice(0, limit).map(shape));
    if (method === 'POST') {
      const fresh = [].concat(JSON.parse(init.body)).map((r) => ({ id: nextId++, ...r }));
      rows.push(...fresh);
      return minimal ? new Response(null, { status: 201 }) : Response.json(fresh.map(shape), { status: 201 });
    }
    if (method === 'PATCH') {
      const change = JSON.parse(init.body);
      const hit = rows.filter(matches);
      for (const r of hit) Object.assign(r, change);
      return minimal ? new Response(null, { status: 204 }) : Response.json(hit.map(shape));
    }
    if (method === 'DELETE') {
      const hit = rows.filter(matches);
      tables[table] = rows.filter((r) => !hit.includes(r));
      return minimal ? new Response(null, { status: 204 }) : Response.json(hit.map(shape));
    }
    throw new Error(`fake db: ${method}`);
  };
  return { tables, calls, handle };
}

/**
 * What the database answers a change of audio_library its own rule refuses
 * (audio_library_synced_lyrics_is_array, supabase/migrations/add_synced_lyrics.sql:
 * synced_lyrics is null or a list); null when it takes it.
 */
export function refusedByTheDatabase(fields) {
  if (fields.synced_lyrics == null || Array.isArray(fields.synced_lyrics)) return null;
  return Response.json({ code: '23514', message: 'violates check constraint "audio_library_synced_lyrics_is_array"' }, { status: 400 });
}
