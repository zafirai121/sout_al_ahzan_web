// Phones go to the web app from the pages people listen on, and only those:
// the home page, a track, a reciter, the search, a category and the radio.
// Every other page (the privacy policy, the terms, «اتصل بنا», the download
// page, help…) stays here for phones too: the apps open them («سياسة
// الخصوصية», «الإبلاغ عن خطأ في المعلومات»), and the web app has no copy of
// most of them, so a phone sent on landed on its home page instead.
//
// A computer is never sent, however narrow its window, and neither are search
// engines and page checkers (they read the page itself), nor a return from
// Google, Facebook or an e-mail link (its session is in this address's #part,
// read by this page: see lib/auth_return.ts).
// (tests: scripts/site/phone_redirect.test.mjs)

/** The web app phones are sent to */
export const WEB_APP = 'https://zafirai121.github.io/sawt-alahzan-app/';

const BOT = /bot|crawl|spider|slurp|Google-InspectionTool|GoogleOther|Mediapartners-Google|APIs-Google|Google-Read-Aloud|Google-Safety|Lighthouse|PageSpeed/i;
const PHONE = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i;

/**
 * The script for the page's <head>, run before anything is drawn. A shared
 * link keeps what it showed: the web app opens that track, reciter or search.
 * [authReturn]: lib/auth_return.ts's AUTH_RETURN.
 */
export function phoneRedirectScript(authReturn: RegExp): string {
  return `(function () {
  var ua = navigator.userAgent;
  if (${BOT}.test(ua) || !${PHONE}.test(ua)) return;
  if (/${authReturn.source}/.test(location.hash)) return;
  var p = location.pathname.replace(/\\/+$/, '') || '/';
  var listening = p === '/' || /^\\/(track|reciter|search|radio)$/.test(p) || /^\\/category\\/[^\\/]+$/.test(p);
  if (!listening) return;
  var app = ${JSON.stringify(WEB_APP)};
  var q = new URLSearchParams(location.search), id = q.get('id');
  if (id && /^\\d+$/.test(id) && p === '/track') app += '?track=' + id;
  else if (id && /^\\d+$/.test(id) && p === '/reciter') app += '?reciter=' + id;
  else if (p === '/search' && q.get('q')) app += '?q=' + encodeURIComponent(q.get('q'));
  location.replace(app);
})();`;
}
