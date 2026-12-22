// Which pages send phones on to the web app (src/lib/phone_redirect.ts): the
// pages people listen on only. The script that runs is the one the page
// carries, run here against a stand-in browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { phoneRedirectScript, WEB_APP } from '../../src/lib/phone_redirect.ts';
import { AUTH_RETURN } from '../../src/lib/auth_return.ts';

const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const GOOGLEBOT_PHONE = `${ANDROID} (compatible; Googlebot/2.1; +http://www.google.com/bot.html)`;
const SCRIPT = phoneRedirectScript(AUTH_RETURN);

/** Where the page goes when [address] is opened by [ua] (null: it stays) */
function opened(address, ua = ANDROID, innerWidth = 390) {
  const url = new URL(address, 'https://web.soutalahzan.com');
  let went = null;
  const location = { pathname: url.pathname, search: url.search, hash: url.hash, replace: (to) => { went = to; } };
  vm.runInNewContext(SCRIPT, { navigator: { userAgent: ua }, location, window: { innerWidth, location }, URLSearchParams, encodeURIComponent });
  return went;
}

test('thePoliciesTheTermsAndContactStayForPhones', () => {
  // «سياسة الخصوصية» and «الإبلاغ عن خطأ في المعلومات» in the apps open these
  for (const page of ['/privacy-policy', '/privacy-policy#delete-account', '/privacy-center', '/legal', '/cookies', '/contact',
    '/download', '/help', '/support', '/about', '/ads', '/artists', '/publishers', '/jobs', '/no-such-page']) {
    for (const ua of [ANDROID, IPHONE]) assert.equal(opened(page, ua), null, `${page} ${ua.slice(13, 30)}`);
  }
  assert.equal(opened('/privacy-policy/'), null);
  assert.equal(opened('/contact?from=app'), null);
});

test('theListeningPagesSendPhonesToTheWebApp', () => {
  assert.equal(opened('/'), WEB_APP);
  assert.equal(opened('/radio'), WEB_APP);
  assert.equal(opened('/radio?ids=2'), WEB_APP);
  assert.equal(opened('/category/naei'), WEB_APP);
  assert.equal(opened('/category/naei/', IPHONE), WEB_APP);
  assert.equal(opened('/search'), WEB_APP);
});

test('aSharedLinkOpensTheSameThingInTheWebApp', () => {
  assert.equal(opened('/track?id=11710'), `${WEB_APP}?track=11710`);
  assert.equal(opened('/reciter?id=2', IPHONE), `${WEB_APP}?reciter=2`);
  assert.equal(opened('/search?q=باسم الكربلائي'), `${WEB_APP}?q=${encodeURIComponent('باسم الكربلائي')}`);
  // Not a number: the web app's home, never a made-up link
  assert.equal(opened('/track?id=1;alert(1)'), WEB_APP);
});

test('onlyThosePagesAreListeningPages', () => {
  // A page whose name starts like one is not one
  for (const page of ['/tracks', '/track-list', '/reciters', '/searching', '/radio-old', '/category', '/category/naei/more']) {
    assert.equal(opened(page), null, page);
  }
});

test('aComputerStaysHoweverNarrowItsWindow', () => {
  for (const width of [1280, 768, 500, 320]) {
    assert.equal(opened('/', DESKTOP, width), null, String(width));
    assert.equal(opened('/track?id=12', DESKTOP, width), null, String(width));
  }
});

test('searchEnginesAndPageCheckersReadThePageItself', () => {
  assert.equal(opened('/', GOOGLEBOT_PHONE), null);
  assert.equal(opened('/track?id=21009', GOOGLEBOT_PHONE), null);
  assert.equal(opened('/reciter?id=14', GOOGLEBOT_PHONE), null);
  assert.equal(opened('/track?id=12', `${ANDROID} Lighthouse`), null);
  assert.equal(opened('/track?id=12', `${ANDROID} Google-InspectionTool`), null);
  assert.equal(opened('/track?id=12', `${ANDROID} GoogleOther`), null);
  assert.equal(opened('/track?id=12', `${ANDROID} Mediapartners-Google`), null);
  assert.equal(opened('/track?id=12', `${ANDROID} Google-Read-Aloud`), null);
});

test('aReturnFromGoogleStaysToBeReadHere', () => {
  assert.equal(opened('/#access_token=eyJ.a.b&expires_in=3600&refresh_token=r1&token_type=bearer'), null);
  assert.equal(opened('/#error=access_denied&error_description=Email+link+is+invalid'), null);
  // Not a return: a phone opening the home page still goes
  assert.equal(opened('/#top'), WEB_APP);
});

test('thePageCarriesThisScriptAndNoWidthRule', () => {
  const layout = readFileSync(new URL('../../src/app/layout.tsx', import.meta.url), 'utf8');
  assert.match(layout, /phoneRedirectScript\(AUTH_RETURN\)/);
  assert.doesNotMatch(layout, /innerWidth/);
  assert.doesNotMatch(SCRIPT, /innerWidth/);
});
