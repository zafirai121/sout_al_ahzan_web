// The address of every cover, for scripts/thumbs.mjs: from the library's files
// on soutalahzan.com (cloudflare/library_snapshot.js) and, of the database, only
// the tracks added since. Read from the database every three hours, the whole
// table was among what used up its monthly allowance. With no files of the day
// the table is read as before; with the database refusing too, the files as
// they are. (Copied out of the repository with thumbs.mjs: needs nothing of it.)
const POINTER = 'https://soutalahzan.com/library/v1/latest.json';
const SUPABASE = 'https://ckhtndmrcypkqrpjlzli.supabase.co/rest/v1';
const KEY = 'sb_publishable_8jeopxp1S7VUh8hj0B6syA_4rSIaJuN';
const TRUST_MS = 24 * 60 * 60 * 1000;

export async function coverLinks({ fetcher = fetch, now = Date.now(), say = console.log } = {}) {
  const json = async (url) => {
    const res = await fetcher(url);
    if (!res.ok) throw new Error(`${url.split('?')[0]}: ${res.status}`);
    return res.json();
  };
  const fromFiles = async () => {
    const pointer = await json(`${POINTER}?t=${Math.floor(now / 300_000)}`);
    const lists = await Promise.all([pointer.tracks, pointer.reciters].map(async (f) => {
      const rows = await json(f.url);
      if (rows.length !== f.count) throw new Error('not what the pointer says');
      return rows.map((r) => r.image_url);
    }));
    return { links: lists.flat(), maxId: pointer.tracks.max_id, today: now - Date.parse(pointer.checked_at) < TRUST_MS };
  };
  const fromDatabase = async (table, filter = '') => {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const res = await fetcher(`${SUPABASE}/${table}?select=image_url${filter}&order=id.asc`, {
        headers: { apikey: KEY, authorization: `Bearer ${KEY}`, range: `${from}-${from + 999}` },
      });
      if (!res.ok) throw new Error(`${table}: ${res.status}`);
      const page = await res.json();
      out.push(...page.map((r) => r.image_url));
      if (page.length < 1000) return out;
    }
  };

  const files = await fromFiles().catch((err) => { say(`library files not read (${err.message})`); return null; });
  try {
    if (files?.today) return [...files.links, ...(await fromDatabase('audio_library', `&id=gt.${files.maxId}`))];
    return [...(await fromDatabase('audio_library')), ...(await fromDatabase('reciters'))];
  } catch (err) {
    if (!files) throw err;
    say(`::warning::the database did not answer (${err.message}): the covers of the library's files only`);
    return files.links;
  }
}
