// Cover images are stored at full size (often 400–800 KB) but shown as small
// thumbnails. Nothing is resized on request: Cloudflare's resizing
// (/cdn-cgi/image/) ran out of its monthly allowance and then refused every
// cover it had not resized before (429, error 9422), so the site no longer
// asks for it at all.
//
// Instead our own covers have a small copy made beside them, compressed once
// (functions/api/thumbs.js and the thumbs workflow: WebP, shorter side 640 px),
// and the pages show that copy, sized by their CSS and loaded lazily. A cover
// without one yet, or from elsewhere, is shown as stored; one that can't load
// at all shows a placeholder: a small white microphone on black (see
// COVER_FALLBACK_SCRIPT). (tests: scripts/site/images.test.mjs)

const OWN = 'https://soutalahzan.com/';
const SMALL_BASE = 'https://soutalahzan.com/thumbs/640/';
const SMALL_PX = 640;
// The small copy still looks right drawn up to twice its size; only larger
// asks get the cover as stored.
const SMALL_ENOUGH = SMALL_PX * 2;
// Cloudflare keeps a 404 for a day: a copy asked for before it was made would
// stay "missing" that long. The query makes these links new ones (bump it if
// the copies are ever made anew).
const SMALL_QUERY = '?v=1';
// A link saved as a Cloudflare resize ("…/cdn-cgi/image/<options>/<cover>"):
// the cover inside it is shown instead, so nothing is resized on request
const RESIZE_LINK = /^https:\/\/soutalahzan\.com\/cdn-cgi\/image\/[^/]+\/(.+)$/;

/** What a missing or unloadable cover shows (its look: globals.css, by this address). */
export const COVER_PLACEHOLDER = '/cover-placeholder.svg';

// Where browsers kept the covers Cloudflare refused this month: no longer used, cleared
const OLD_UNRESIZED_KEY = 'sawt_unresized';

declare global {
  interface Window { __sawtCovers?: { noSmall: Set<string> } }
}

/** URL of `url` for an image drawn `pixels` real pixels wide: its small copy, or the image as stored. */
export function resized(url: string | null | undefined, pixels: number): string | undefined {
  // undefined (not '') so <img> renders without a src instead of an empty one
  if (!url) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url; // relative URL such as /cover-placeholder.svg
  }
  // Saved links may hold Arabic and spaces (".../reciters/باسم_الكربلائي/...",
  // ".../اجيتك باربعينك 1447ه.jpg"): written as they are, a space splits the
  // link in srcset, and in the preload hints Cloudflare sends as headers the
  // Arabic arrives garbled. Percent-encoded, they work everywhere.
  url = parsed.href;
  const inner = RESIZE_LINK.exec(url)?.[1];
  if (inner) return resized(/^https?:\/\//.test(inner) ? inner : OWN + inner, pixels);
  // Its small copy, when it serves that size and has been made (see SMALL_BASE)
  const own = url.startsWith(OWN) && !url.startsWith(SMALL_BASE);
  if (own && pixels <= SMALL_ENOUGH && !(typeof window !== 'undefined' && window.__sawtCovers?.noSmall.has(url))) {
    return SMALL_BASE + url.slice(OWN.length) + SMALL_QUERY;
  }
  return url;
}

/** URL of `url` for an image shown `width` CSS pixels wide (2x for sharp screens). */
export function thumb(url: string | null | undefined, width: number): string | undefined {
  return resized(url, width * 2);
}

/**
 * Makes the small copy of a cover just uploaded (see SMALL_BASE: shorter side
 * 640 px; WebP, or JPEG where the browser can't write WebP) and stores it
 * beside the cover (functions/api/thumbs.js) before the track is saved, so it
 * is there before anyone sees the track. Nothing is lost when it fails: the
 * workflow makes the missing ones every three hours.
 */
export async function storeSmallCopy(image: Blob, coverUrl: string, token: string): Promise<void> {
  try {
    const bitmap = await createImageBitmap(image);
    const scale = Math.min(1, SMALL_PX / Math.min(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const encode = (type: string, quality: number) => new Promise<Blob | null>((done) => canvas.toBlob(done, type, quality));
    let small = await encode('image/webp', 0.82);
    if (!small || small.type !== 'image/webp') small = await encode('image/jpeg', 0.85);
    if (!small) return;
    await fetch(`/api/thumbs?for=${encodeURIComponent(new URL(coverUrl).href)}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': small.type },
      body: small,
    });
  } catch {
    // made by the workflow later
  }
}

/**
 * Runs in the page's <head>, before any image: an image that fails is caught
 * from the start. A small copy that fails (a cover uploaded since the copies
 * were last made) is asked for as stored; a cover that still can't load shows
 * COVER_PLACEHOLDER, never the site's logo or the browser's broken-picture
 * sign. Images that failed before they were put in the page (the error went
 * nowhere) are caught as they go in.
 */
export const COVER_FALLBACK_SCRIPT = `(function () {
  var PLACEHOLDER = ${JSON.stringify(COVER_PLACEHOLDER)}, OWN = ${JSON.stringify(OWN)}, SMALL = ${JSON.stringify(SMALL_BASE)};
  var noSmall = new Set();
  window.__sawtCovers = { noSmall: noSmall };
  try { localStorage.removeItem(${JSON.stringify(OLD_UNRESIZED_KEY)}); } catch (e) {}
  // The next thing to show after [src] failed: a small copy not made yet →
  // the cover itself, for this visit; anything else → the placeholder.
  // Decided by the failed link alone: the page may draw the picture again
  // meanwhile and start over.
  function failed(img) {
    var src = img.currentSrc || img.getAttribute('src') || '';
    if (!src) return;
    if (src.indexOf(PLACEHOLDER) !== -1) { img.style.visibility = 'hidden'; return; }
    var next = null;
    if (src.indexOf(SMALL) === 0) {
      next = OWN + src.slice(SMALL.length).replace(/\\?v=\\d+$/, '');
      noSmall.add(next);
    }
    img.removeAttribute('srcset');
    img.removeAttribute('sizes');
    img.src = next || PLACEHOLDER;
  }
  document.addEventListener('error', function (e) { var t = e.target; if (t && t.tagName === 'IMG') failed(t); }, true);
  // Hidden after even the placeholder failed (offline), then drawn again and loaded: shown
  document.addEventListener('load', function (e) { var t = e.target; if (t && t.tagName === 'IMG' && t.style.visibility === 'hidden') t.style.visibility = ''; }, true);
  function check(img) {
    if (img.complete && img.naturalWidth === 0 && (img.currentSrc || img.getAttribute('src')) && img.style.visibility !== 'hidden') failed(img);
  }
  new MutationObserver(function (records) {
    for (var i = 0; i < records.length; i++) {
      var added = records[i].addedNodes;
      for (var j = 0; j < added.length; j++) {
        var n = added[j];
        if (n.nodeType !== 1) continue;
        if (n.tagName === 'IMG') { check(n); continue; }
        var imgs = n.getElementsByTagName('img');
        for (var k = 0; k < imgs.length; k++) check(imgs[k]);
      }
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
})();`;
