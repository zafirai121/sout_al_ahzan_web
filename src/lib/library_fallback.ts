// The library while the database refuses: the pages read tracks and reciters
// through one client (supabase.ts), and when the database answers none of it
// (402, its monthly allowance used up; an error of its own; no answer at all)
// the same question is answered here from the library's files on
// soutalahzan.com, which the apps read (cloudflare/library_snapshot.js).
//
// The database is always asked first, so nothing changes while it answers, and
// the files (about 1 MB compressed) are downloaded only once it has refused.
// Only reading tracks and reciters: a write, a listener's own lists and
// everything else get the database's own refusal. So does any question the
// files can't answer (a column they lack in a filter or an order, a filter not
// known here): never a guess.
// (tests: scripts/site/library_fallback.test.mjs)

type Row = Record<string, unknown>;
type Table = 'audio_library' | 'reciters';
export type LibraryFiles = Record<Table, Row[]>;
/** Whether a row passes; null: not known (a comparison with nothing, as in SQL) */
type Test = (row: Row) => boolean | null;
type Found = { rows: Row[]; from: number; total: number };
/** null: the files can't tell */
type Plan = (files: LibraryFiles) => Found | null;

const POINTER_URL = 'https://soutalahzan.com/library/v1/latest.json';
const POINTER_BUCKET_MS = 5 * 60 * 1000; // Cloudflare's copy of the pointer is never older than this
const KEEP_MS = 60 * 60 * 1000;
const MOST_ROWS = 1000; // the database's most rows a request

const HELD: Record<Table, string[]> = {
  audio_library: ['id', 'title', 'file_name', 'reciter_name', 'reciter_id', 'image_url', 'file_url', 'category', 'duration', 'listen_count', 'user_id', 'album'],
  reciters: ['id', 'name', 'image_url'],
};
// The database's other columns the pages show: not in the files, so not known
const NOT_HELD: Record<Table, string[]> = {
  audio_library: ['created_at', 'lyrics', 'occasion', 'year', 'location'],
  reciters: ['created_at'],
};

// ── A question to PostgREST, understood ───────────────────────────────────

/** a,"b,c",d → [a, b,c, d]; the parts of a list, a quoted one with its commas and without its quotes */
function parts(text: string): { value: string; before: string }[] {
  const out = [];
  let i = 0;
  while (i < text.length) {
    let before = '';
    while (i < text.length && text[i] !== ',' && text[i] !== '"') before += text[i++];
    let value = '';
    if (text[i] === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') i++;
        value += text[i++] ?? '';
      }
      i++;
    }
    out.push({ before, value });
    i++; // the comma
  }
  return out;
}

const pattern = (source: string): RegExp | null => {
  try { return new RegExp(source, 'iu'); } catch { return null; }
};
const likePattern = (value: string) =>
  pattern(`^${value.replace(/[\\^$.*+?()[\]{}|]/g, (c) => (c === '*' ? '*' : `\\${c}`)).replace(/[*%]/g, '[\\s\\S]*').replace(/_/g, '[\\s\\S]')}$`);

/** One filter ("eq", "not.in"…) on a column; null when it is not known here */
function filter(table: Table, column: string, op: string, value: string): Test | null {
  if (!HELD[table].includes(column)) return null;
  if (op.startsWith('not.')) {
    const test = filter(table, column, op.slice(4), value);
    return test && ((row) => { const is = test(row); return is === null ? null : !is; });
  }
  if (op === 'is') return value === 'null' ? (row) => row[column] == null : null;
  const known = (test: (v: string | number) => boolean): Test => (row) => {
    const v = row[column];
    return v == null ? null : test(v as string | number);
  };
  const ordered = (test: (difference: number) => boolean): Test | null => {
    const than = Number(value);
    return value !== '' && Number.isFinite(than) ? known((v) => typeof v === 'number' && test(v - than)) : null;
  };
  switch (op) {
    case 'eq': return known((v) => String(v) === value);
    case 'neq': return known((v) => String(v) !== value);
    case 'gt': return ordered((d) => d > 0);
    case 'gte': return ordered((d) => d >= 0);
    case 'lt': return ordered((d) => d < 0);
    case 'lte': return ordered((d) => d <= 0);
    case 'in': {
      if (!/^\([\s\S]*\)$/.test(value)) return null;
      const any = new Set(parts(value.slice(1, -1)).map((p) => p.before + p.value));
      return known((v) => any.has(String(v)));
    }
    case 'ilike':
    case 'imatch': {
      const like = op === 'ilike' ? likePattern(value) : pattern(value);
      return like && known((v) => like.test(String(v)));
    }
    default: return null;
  }
}

const OPERATOR = /^((?:not\.)?[a-z]+)\.([\s\S]*)$/;

/** (title.imatch."…",reciter_name.imatch."…"): any of them */
function anyOf(table: Table, text: string): Test | null {
  if (!/^\([\s\S]*\)$/.test(text)) return null;
  const tests: Test[] = [];
  for (const { before, value } of parts(text.slice(1, -1))) {
    const said = /^(\w+)\.((?:not\.)?[a-z]+)\.([^()]*)$/.exec(before);
    const test = said && filter(table, said[1], said[2], said[3] + value);
    if (!test) return null;
    tests.push(test);
  }
  return (row) => tests.some((test) => test(row) === true);
}

/** listen_count.desc.nullslast,id.desc; without a word on it, Postgres puts nothing last going up and first coming down */
function sorting(table: Table, text: string): ((a: Row, b: Row) => number) | null {
  const by: { column: string; way: number; nothing: number }[] = [];
  for (const one of text.split(',')) {
    const said = /^(\w+)(?:\.(asc|desc))?(?:\.(nullsfirst|nullslast))?$/.exec(one);
    if (!said || !HELD[table].includes(said[1])) return null;
    const down = said[2] === 'desc';
    by.push({ column: said[1], way: down ? -1 : 1, nothing: (said[3] ? said[3] === 'nullsfirst' : down) ? -1 : 1 });
  }
  return (a, b) => {
    for (const { column, way, nothing } of by) {
      const x = a[column];
      const y = b[column];
      if (x == null || y == null) {
        if (x == null && y == null) continue;
        return x == null ? nothing : -nothing;
      }
      const d = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'ar');
      if (d) return d * way;
    }
    return 0;
  };
}

/** How the files answer a GET to /rest/v1/<table>; null when they can't */
function planOf(url: URL, headers: Headers): Plan | null {
  const table = /\/rest\/v1\/(audio_library|reciters)$/.exec(url.pathname)?.[1] as Table | undefined;
  if (!table) return null;
  const tests: Test[] = [];
  let columns = [...HELD[table], ...NOT_HELD[table]];
  let sort: ((a: Row, b: Row) => number) | null = null;
  let from = 0;
  let most = MOST_ROWS;
  for (const [key, value] of url.searchParams) {
    if (key === 'select') {
      if (value === '*') continue;
      const wanted = value.split(',');
      if (!wanted.every((c) => columns.includes(c))) return null;
      columns = wanted;
    } else if (key === 'order') {
      sort = sorting(table, value);
      if (!sort) return null;
    } else if (key === 'limit' || key === 'offset') {
      if (!/^\d+$/.test(value)) return null;
      if (key === 'limit') most = Math.min(most, Number(value));
      else from = Number(value);
    } else {
      const said = key === 'or' ? null : OPERATOR.exec(value);
      const test = key === 'or' ? anyOf(table, value) : said && filter(table, key, said[1], said[2]);
      if (!test) return null;
      tests.push(test);
    }
  }
  const range = /^(\d+)-(\d+)$/.exec(headers.get('range') ?? '');
  if (range) {
    from = Number(range[1]);
    most = Math.min(most, Number(range[2]) - from + 1);
  }
  const id = Number(/^eq\.(\d+)$/.exec(url.searchParams.get('id') ?? '')?.[1]);
  return (files) => {
    // One added since the files were made: not known, rather than not there
    if (id > files[table].reduce((newest, row) => Math.max(newest, Number(row.id)), 0)) return null;
    const found = files[table].filter((row) => tests.every((test) => test(row) === true));
    if (sort) found.sort(sort);
    const rows = found.slice(from, from + most).map((row) => Object.fromEntries(columns.map((c) => [c, row[c] ?? null])));
    return { rows, from, total: found.length };
  };
}

/** The files' answer to a GET of the database: its rows, and how many there are in all; null when they can't answer it */
export function answerFromFiles(files: LibraryFiles, url: URL, headers = new Headers()) {
  return planOf(url, headers)?.(files) ?? null;
}

/** As PostgREST writes an answer: the range and the count, one row alone when asked for one */
function written({ rows, from, total }: Found, method: string, headers: Headers): Response {
  const counted = /count=exact/.test(headers.get('prefer') ?? '') ? String(total) : '*';
  const head = {
    'content-type': 'application/json; charset=utf-8',
    'content-range': `${rows.length ? `${from}-${from + rows.length - 1}` : '*'}/${counted}`,
  };
  if (method === 'HEAD') return new Response(null, { headers: head });
  if (!/vnd\.pgrst\.object/.test(headers.get('accept') ?? '')) return new Response(JSON.stringify(rows), { headers: head });
  if (rows.length === 1) return new Response(JSON.stringify(rows[0]), { headers: head });
  return new Response(JSON.stringify({ code: 'PGRST116', message: 'Cannot coerce the result to a single JSON object', details: `The result contains ${rows.length} rows` }), { status: 406, headers: head });
}

// ── The files ─────────────────────────────────────────────────────────────

/** Reads the files, however old (nothing newer is made while the database refuses), and keeps them an hour. */
export function libraryReader(fetcher: (url: string) => Promise<Response> = (url) => fetch(url), now: () => number = Date.now): () => Promise<LibraryFiles> {
  const json = async (url: string) => {
    const res = await fetcher(url);
    if (!res.ok) throw new Error(`library files: ${res.status}`);
    return res.json();
  };
  const rows = async (file: { url: string; count: number }): Promise<Row[]> => {
    const got = await json(file.url);
    if (!Array.isArray(got) || got.length !== file.count) throw new Error('library files: not what their pointer says');
    return got;
  };
  const read = async (): Promise<LibraryFiles> => {
    const pointer = await json(`${POINTER_URL}?t=${Math.floor(now() / POINTER_BUCKET_MS)}`);
    if (pointer?.version !== 1) throw new Error('library files: another version');
    const [tracks, reciters] = await Promise.all([rows(pointer.tracks), rows(pointer.reciters)]);
    return { audio_library: tracks, reciters };
  };
  let kept: { at: number; files: Promise<LibraryFiles> } | null = null;
  return () => {
    if (!kept || now() - kept.at > KEEP_MS) {
      const next = { at: now(), files: read() };
      kept = next;
      next.files.catch(() => { if (kept === next) kept = null; });
    }
    return kept.files;
  };
}

// ── The client's fetch ────────────────────────────────────────────────────

const refused = (status: number) => status === 402 || status >= 500;

/** [fetcher], and the library's files ([read]) for what the database refuses to say of tracks and reciters. */
export function withLibraryFallback(fetcher: typeof fetch, read: () => Promise<LibraryFiles>): typeof fetch {
  return async (input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (input instanceof Request || (method !== 'GET' && method !== 'HEAD')) return fetcher(input, init);
    let res: Response | null = null;
    let failure: unknown;
    try {
      res = await fetcher(input, init);
      if (!refused(res.status)) return res;
    } catch (err) {
      // The page itself gave up on it
      if (init?.signal?.aborted || (err as Error | null)?.name === 'AbortError') throw err;
      failure = err;
    }
    const headers = new Headers(init?.headers);
    const plan = planOf(new URL(String(input)), headers);
    const files = plan && await read().catch(() => null);
    const found = plan && files && plan(files);
    if (found) return written(found, method, headers);
    if (res) return res;
    throw failure;
  };
}
