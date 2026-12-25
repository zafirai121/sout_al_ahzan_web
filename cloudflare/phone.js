// Who is sent on to the web app, in one place for both who send them:
// - the page's own script, in the browser (src/lib/phone_redirect.ts), for
//   the pages people listen on;
// - the track's and the reciter's page at the edge (functions/track.js,
//   functions/reciter.js), at once, before the page asks the database for
//   anything (seconds on a phone: the page was drawn, then left).
// The edge sends on a whole phone browser only; anything in doubt gets the
// page, whose script still sends a phone on, so a preview or a crawler is
// never sent on by mistake (it would show the web app's card, not the track's).
// (tests: scripts/site/phone_redirect.test.mjs, scripts/site/edge_phone_redirect.test.mjs)

/** The web app phones are sent to */
export const WEB_APP = 'https://zafirai121.github.io/sawt-alahzan-app/';

/**
 * Search engines, page checkers and link previews: they read the page itself.
 * Google's crawlers and tools without "bot" in their names are named one by
 * one. A preview is named by its own fetcher only, never by the app it comes
 * from: Facebook's, Instagram's and Telegram's own browsers are people
 * (FBAN, Instagram, Telegram-Android), and are sent on.
 */
export const BOT = new RegExp([
  'bot', 'crawl', 'spider', 'slurp',
  // Google's, without "bot"
  'Google-InspectionTool', 'GoogleOther', 'AdsBot-Google', 'Mediapartners-Google', 'APIs-Google', 'FeedFetcher-Google',
  'Google-Read-Aloud', 'Google-Safety', 'Google-Site-Verification', 'Google-PageRenderer', 'GoogleProducer', 'Google Favicon',
  'Lighthouse', 'PageSpeed',
  // Link previews: Facebook, Instagram, Messenger, WhatsApp's (and Signal's, which says WhatsApp), Skype's, Bing's
  'facebookexternalhit', 'facebookcatalog', 'Facebot', 'meta-external', '^WhatsApp', 'SkypeUriPreview', 'BingPreview',
  'MicrosoftPreview', 'URL Preview',
].join('|'), 'i');

/** A phone or a tablet (an iPad that says it is a Mac stays, as a computer does) */
export const PHONE = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i;

/** A track's or a reciter's id, as the site reads one (cloudflare/seo.js isValidId) */
export const ID = /^\d{1,12}$/;

/** A preview or a prefetch, as the request says (Purpose, X-Purpose, Sec-Purpose): read ahead, not opened */
const AHEAD = /preview|prefetch/i;
const PURPOSE = ['purpose', 'x-purpose', 'sec-purpose'];

/**
 * Every answer of a page the edge may send on varies with the browser asking,
 * so no cache gives one browser's answer to another. HTTPS only and the file
 * type as sent, as public/_headers says for every page (it is not applied to
 * an answer a function makes itself).
 */
const EDGE = {
  'Cache-Control': 'private, no-store',
  Vary: 'User-Agent',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
};

/**
 * A phone opening a track's or a reciter's page, sent on to the same thing in
 * the web app (302: for now, and for this browser only). null: the page.
 * [param]: the web app's name for the page's id ('track' or 'reciter'); an id
 * that is not one sends them to the web app's home, never to a made-up link.
 */
export function sendPhoneOn(request, param) {
  if (request.method !== 'GET') return null;
  const ua = request.headers.get('user-agent') || '';
  // A whole phone browser only: a preview or a crawler with a phone in its name stays
  if (!/^Mozilla\/5\.0 \(/.test(ua) || !PHONE.test(ua) || BOT.test(ua)) return null;
  if (PURPOSE.some((name) => AHEAD.test(request.headers.get(name) || ''))) return null;
  const id = new URL(request.url).searchParams.get('id');
  const to = id !== null && ID.test(id) ? `${WEB_APP}?${param}=${id}` : WEB_APP;
  return new Response(null, { status: 302, headers: { Location: to, ...EDGE } });
}

/** [response], with User-Agent among what it varies with */
export function varyOnUserAgent(response) {
  const headers = new Headers(response.headers);
  const vary = headers.get('Vary');
  if (!vary) headers.set('Vary', 'User-Agent');
  else if (!/(^|,)\s*(user-agent|\*)\s*(,|$)/i.test(vary)) headers.set('Vary', `${vary}, User-Agent`);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
