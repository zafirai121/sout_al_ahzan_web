// GET /api/new-releases → the homepage's «أحدث الإصدارات» cards, worked out
// here from the newest tracks (as many pages as twenty-odd reciters take) and
// the owner's choices (cloudflare/new-releases.js), so a visitor gets twenty
// cards (a few KB) rather than the tracks they come from. The cards are kept
// at the edge for two minutes, so all but the first visitor get them at once;
// a change of the owner's drops them (functions/api/releases.js). While the
// database refuses, they are worked out from the newest track of each release
// as the library's job last wrote them (cloudflare/ready_pages.js).
import { json } from '../../cloudflare/server-api.js';
import { query } from '../../cloudflare/seo.js';
import { readyPages } from '../../cloudflare/ready_pages.js';
import { cleanSettings, SETTINGS_KEY } from '../../cloudflare/release-settings.js';
import { NEWEST_COLUMNS, cardsKey, newReleasesOf, newestTracks } from '../../cloudflare/new-releases.js';

const page = (offset, limit) =>
  query(`audio_library?select=${NEWEST_COLUMNS}&order=id.desc&offset=${offset}&limit=${limit}`, 300);

export async function onRequestGet({ request, env, waitUntil }) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request(cardsKey(request.url));
  const kept = cache ? await cache.match(key).catch(() => null) : null;
  if (kept) return kept;

  const [tracks, settings] = await Promise.all([
    newestTracks(page).catch(async () => (await readyPages(env))?.newest()),
    env.R2
      ? env.R2.get(SETTINGS_KEY).then((o) => (o ? o.json() : null)).then(cleanSettings).catch(() => cleanSettings(null))
      : cleanSettings(null),
  ]);
  if (!tracks) return json({ error: 'library unreachable' }, 502);
  const res = json(newReleasesOf(tracks, 20, settings));
  // Two minutes at the edge; the browser asks again sooner
  res.headers.set('cache-control', 'public, max-age=30, s-maxage=120');
  if (cache) waitUntil(cache.put(key, res.clone()));
  return res;
}
