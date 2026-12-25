// The track's and the reciter's page at the edge (cloudflare/phone.js,
// functions/track.js, functions/reciter.js): a phone sent on to the web app
// before the page asks the database for anything; a preview, a search engine,
// a page checker and a computer get the page, as before; every answer varies
// with the browser asking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { sendPhoneOn, varyOnUserAgent, WEB_APP, BOT } from '../../cloudflare/phone.js';
import { phoneRedirectScript } from '../../src/lib/phone_redirect.ts';
import { AUTH_RETURN } from '../../src/lib/auth_return.ts';

const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

/** People, on a phone: in its own browser or in an app's (sent on) */
const PEOPLE = {
  'Chrome, Android': ANDROID,
  'Safari, iPhone': IPHONE,
  'Samsung Internet': 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
  'Firefox, Android': 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0',
  'iPad (says iPad)': 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  "Facebook's browser, Android": 'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.39 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/489.0.0.36.109;]',
  "Facebook's browser, iPhone": 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/489.0.0.37.103;FBBV/650000000;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBCR/;FBID/phone;FBLC/ar_AR;FBOP/5]',
  "Messenger's browser, iPhone": 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/MessengerLiteForiOS;FBAV/489.0.0.25.110;FBBV/650000000;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBCR/;FBID/phone;FBLC/ar_AR;FBOP/0]',
  "Instagram's browser, Android": 'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.39 Mobile Safari/537.36 Instagram 357.0.0.25.101 Android (34/14; 420dpi; 1080x2400; Google/google; Pixel 7; panther; panther; ar_AR; 650000000)',
  "Instagram's browser, iPhone": 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0.25.101 (iPhone15,2; iOS 17_5; ar_AR; ar; scale=3.00; 1179x2556; 650000000)',
  "Telegram's browser, Android": 'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.39 Mobile Safari/537.36 Telegram-Android/11.5.3 (Google Pixel 7; Android 14; SDK 34; HIGH)',
  "Snapchat's browser, iPhone": 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Snapchat/13.20.0.43 (like Safari/8618.2.12.10.4, panda)',
};

/** Previews, search engines and page checkers (the page itself, never sent on) */
const READERS = {
  'WhatsApp preview, Android': 'WhatsApp/2.24.25.78 A',
  'WhatsApp preview, iPhone': 'WhatsApp/2.24.25.78 i',
  'Signal preview': 'WhatsApp',
  'Telegram preview': 'TelegramBot (like TwitterBot)',
  'Facebook preview': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
  'Facebook catalog': 'facebookcatalog/1.0',
  'Meta agent': 'meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)',
  'Facebook preview, as a phone': `${ANDROID} facebookexternalhit/1.1`,
  'iMessage preview': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0',
  'X preview': 'Twitterbot/1.0',
  'Discord preview': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
  'Snapchat preview': 'Mozilla/5.0 (Linux; Android 10) Snap URL Preview Service; bot; snapchat; https://developers.snap.com/robots',
  'Skype preview': `${IPHONE} SkypeUriPreview Preview/0.5`,
  'Googlebot, phone': 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  'Google-InspectionTool, phone': `${ANDROID} (compatible; Google-InspectionTool/1.0;)`,
  'GoogleOther, phone': `${ANDROID} (compatible; GoogleOther)`,
  'AdsBot-Google-Mobile': `${IPHONE} (compatible; AdsBot-Google-Mobile; +http://www.google.com/mobile/adsbot.html)`,
  'Mediapartners-Google, phone': `${ANDROID} (compatible; Mediapartners-Google/2.1; +http://www.google.com/bot.html)`,
  'APIs-Google': 'APIs-Google (+https://developers.google.com/webmasters/APIs-Google.html)',
  'APIs-Google, as a phone': `${ANDROID} APIs-Google`,
  'Google-Read-Aloud, phone': `${ANDROID} (compatible; Google-Read-Aloud; +https://support.google.com/webmasters/answer/1061943)`,
  'FeedFetcher-Google': `${ANDROID} FeedFetcher-Google; (+http://www.google.com/feedfetcher.html)`,
  'Lighthouse, phone': `${ANDROID} Chrome-Lighthouse`,
  'bingbot, phone': 'Mozilla/5.0 (iPhone; CPU iPhone OS 7_0 like Mac OS X) AppleWebKit/537.51.1 (KHTML, like Gecko) Version/7.0 Mobile/11A465 Safari/9537.53 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
  'Applebot, phone': `${IPHONE} (Applebot/0.1; +http://www.apple.com/go/applebot)`,
};

/** Computers, and what is not a whole phone browser (the page; its script decides) */
const STAYING = {
  'Chrome, Windows': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Safari, Mac (and an iPad that says it is one)': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  'no name': '',
  'Opera Mini (not Mozilla/5.0)': 'Opera/9.80 (J2ME/MIDP; Opera Mini/9.80 (S60; SymbOS; Opera Mobi/23.348; U; en) Presto/2.5.25 Version/10.54',
};

const asked = (path, ua, { method = 'GET', headers = {} } = {}) =>
  new Request(`https://web.soutalahzan.com${path}`, { method, headers: { 'user-agent': ua, ...headers } });

/** Where the edge sends [ua] opening [path] (null: the page) */
const sentTo = (path, ua, init, param = path.startsWith('/reciter') ? 'reciter' : 'track') =>
  sendPhoneOn(asked(path, ua, init), param)?.headers.get('location') ?? null;

test('peopleOnAPhoneAreSentOnInTheirOwnBrowserAndInAnAppsOwn', () => {
  for (const [who, ua] of Object.entries(PEOPLE)) {
    assert.equal(sentTo('/track?id=11710', ua), `${WEB_APP}?track=11710`, who);
    assert.equal(sentTo('/reciter?id=2', ua), `${WEB_APP}?reciter=2`, who);
  }
});

test('previewsSearchEnginesAndPageCheckersGetThePage', () => {
  for (const [who, ua] of Object.entries(READERS)) {
    assert.equal(sentTo('/track?id=11710', ua), null, who);
    assert.equal(sentTo('/reciter?id=2', ua), null, who);
  }
});

test('googlesCrawlersWithoutBotInTheirNamesAreNamed', () => {
  for (const name of ['Google-InspectionTool', 'GoogleOther', 'AdsBot-Google', 'Mediapartners-Google', 'APIs-Google']) {
    assert.match(BOT.source, new RegExp(name), name);
    assert.equal(sentTo('/track?id=12', `${ANDROID} ${name}`), null, name);
  }
});

test('computersAndWhatIsNotAWholePhoneBrowserGetThePage', () => {
  for (const [who, ua] of Object.entries(STAYING)) assert.equal(sentTo('/track?id=12', ua), null, who);
});

test('aPreviewOrAPrefetchSaidInItsPurposeGetsThePage', () => {
  for (const [name, value] of [['Purpose', 'prefetch'], ['X-Purpose', 'preview'], ['X-Purpose', 'Preview'], ['Sec-Purpose', 'prefetch'],
    ['Sec-Purpose', 'prefetch;prerender'], ['Sec-Purpose', 'prefetch;anonymous-client-ip']]) {
    assert.equal(sentTo('/track?id=12', ANDROID, { headers: { [name]: value } }), null, `${name}: ${value}`);
  }
  // Anything else said there: sent on
  assert.equal(sentTo('/track?id=12', ANDROID, { headers: { 'Sec-Purpose': 'something-else' } }), `${WEB_APP}?track=12`);
});

test('onlyOpeningThePageSendsOn', () => {
  for (const method of ['HEAD', 'POST', 'OPTIONS']) assert.equal(sentTo('/track?id=12', ANDROID, { method }), null, method);
});

test('theIdInTheAddressIsReadStrictlyElseTheWebAppsHome', () => {
  assert.equal(sentTo('/track?id=0012', ANDROID), `${WEB_APP}?track=0012`);
  assert.equal(sentTo('/track?id=999999999999', ANDROID), `${WEB_APP}?track=999999999999`);
  for (const id of ['', '12a', '1e3', '-1', '+1', '1.5', ' 12', '12%20', '12%0a', '1234567890123', '1;alert(1)', '12%0d%0aSet-Cookie:%20a=b',
    '12%0aLocation:%20https://evil.example', '%3Cscript%3E', '١٢']) {
    assert.equal(sentTo(`/track?id=${id}`, ANDROID), WEB_APP, JSON.stringify(id));
    assert.equal(sentTo(`/reciter?id=${id}`, IPHONE), WEB_APP, JSON.stringify(id));
  }
  assert.equal(sentTo('/track', ANDROID), WEB_APP);
  // The first id is the one read, as the page reads it
  assert.equal(sentTo('/track?id=12&id=x', ANDROID), `${WEB_APP}?track=12`);
  // The rest of the address does not ride along
  assert.equal(sentTo('/reciter?id=2&album=x&utm_source=wa', ANDROID), `${WEB_APP}?reciter=2`);
  // Whatever it is, it is the web app's address
  for (const id of ['12', 'x', '//evil.example', 'https://evil.example']) {
    assert.ok(sentTo(`/track?id=${encodeURIComponent(id)}`, ANDROID).startsWith(WEB_APP), id);
  }
});

test('theWayOnIsForNowForThisBrowserOnlyHttpsOnly', () => {
  const res = sendPhoneOn(asked('/track?id=11710', ANDROID), 'track');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.equal(res.headers.get('vary'), 'User-Agent');
  assert.equal(res.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.body, null);
});

test('theEdgeNeverSendsOnAnyoneThePagesScriptWouldKeep', () => {
  const script = phoneRedirectScript(AUTH_RETURN);
  const scriptSends = (ua) => {
    let went = null;
    const location = { pathname: '/track', search: '?id=12', hash: '', replace: (to) => { went = to; } };
    vm.runInNewContext(script, { navigator: { userAgent: ua }, location, URLSearchParams, encodeURIComponent });
    return went;
  };
  for (const [who, ua] of Object.entries({ ...PEOPLE, ...READERS, ...STAYING })) {
    const edge = sentTo('/track?id=12', ua);
    if (edge) assert.equal(scriptSends(ua), edge, who);
  }
  // And it sends on every person the script would
  for (const [who, ua] of Object.entries(PEOPLE)) assert.equal(sentTo('/track?id=12', ua), scriptSends(ua), who);
});

test('varyOnUserAgentAddsItOnce', () => {
  const vary = (v) => varyOnUserAgent(new Response('x', v === undefined ? {} : { headers: { Vary: v } })).headers.get('vary');
  assert.equal(vary(undefined), 'User-Agent');
  assert.equal(vary('Accept-Encoding'), 'Accept-Encoding, User-Agent');
  assert.equal(vary('accept-encoding, user-agent'), 'accept-encoding, user-agent');
  assert.equal(vary('*'), '*');
  const kept = varyOnUserAgent(new Response('body', { status: 404, statusText: 'Not Found', headers: { 'content-type': 'text/html', 'x-robots-tag': 'noindex' } }));
  assert.equal(kept.status, 404);
  assert.equal(kept.headers.get('x-robots-tag'), 'noindex');
});

// The two pages, run here: the database (fetch) and the page's own file (next)
// stand in, and the page is not rewritten (HTMLRewriter is the edge's only)
const PAGE_HTML = '<!DOCTYPE html><html><head><title>t</title></head><body><div data-seo-slot>جاري التحميل...</div></body></html>';
async function opened(fn, path, ua, rows = []) {
  const calls = { next: 0, fetch: 0 };
  const realFetch = globalThis.fetch;
  globalThis.HTMLRewriter ??= class { on() { return this; } transform(res) { return res; } };
  globalThis.fetch = async (url) => {
    calls.fetch++;
    return new Response(JSON.stringify(String(url).includes('id=eq.') ? rows : []), { headers: { 'content-type': 'application/json' } });
  };
  try {
    const next = async () => {
      calls.next++;
      return new Response(PAGE_HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=0, must-revalidate' } });
    };
    const res = await fn({ request: asked(path, ua), next });
    return { res, calls };
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('theTrackPageSendsAPhoneOnBeforeAskingAnything', async () => {
  const { onRequestGet } = await import('../../functions/track.js');
  const phone = await opened(onRequestGet, '/track?id=11710', ANDROID);
  assert.equal(phone.res.status, 302);
  assert.equal(phone.res.headers.get('location'), `${WEB_APP}?track=11710`);
  assert.deepEqual(phone.calls, { next: 0, fetch: 0 });

  const row = { id: 11710, title: 'قصيدة', reciter_name: 'رادود', reciter_id: null, image_url: null, category: null, duration: '4:05', created_at: '2026-05-15T00:00:00Z' };
  for (const ua of [READERS['WhatsApp preview, Android'], READERS['Facebook preview'], READERS['Googlebot, phone'], STAYING['Chrome, Windows']]) {
    const page = await opened(onRequestGet, '/track?id=11710', ua, [row]);
    assert.equal(page.res.status, 200, ua);
    assert.equal(page.res.headers.get('vary'), 'User-Agent', ua);
    assert.equal(page.calls.next, 1, ua);
    assert.ok(page.calls.fetch > 0, ua);
    assert.equal(await page.res.text(), PAGE_HTML, ua);
  }
  // Not in the library: its 404 page, varying as well
  const gone = await opened(onRequestGet, '/track?id=99', READERS['Facebook preview'], []);
  assert.equal(gone.res.status, 404);
  assert.equal(gone.res.headers.get('vary'), 'User-Agent');
});

test('theReciterPageSendsAPhoneOnBeforeAskingAnything', async () => {
  const { onRequestGet } = await import('../../functions/reciter.js');
  const phone = await opened(onRequestGet, '/reciter?id=2&album=x', PEOPLE["Instagram's browser, iPhone"]);
  assert.equal(phone.res.status, 302);
  assert.equal(phone.res.headers.get('location'), `${WEB_APP}?reciter=2`);
  assert.equal(phone.res.headers.get('vary'), 'User-Agent');
  assert.deepEqual(phone.calls, { next: 0, fetch: 0 });

  const page = await opened(onRequestGet, '/reciter?id=2', READERS['Telegram preview'], [{ id: 2, name: 'رادود', image_url: null }]);
  assert.equal(page.res.status, 200);
  assert.equal(page.res.headers.get('vary'), 'User-Agent');
  assert.equal(page.calls.next, 1);
});
