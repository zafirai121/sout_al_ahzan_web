// Covers are never resized on request (src/utils/image.ts): Cloudflare's
// /cdn-cgi/image/ ran out each month (429, error 9422). Our own covers show
// their compressed small copy, anything else the image as stored, and the
// pictures below the first screen load lazily.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync, readdirSync } from 'node:fs';
import { resized, thumb, COVER_FALLBACK_SCRIPT, COVER_PLACEHOLDER } from '../../src/utils/image.ts';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const OWN_COVER = 'https://soutalahzan.com/user_uploads/u1/image_1.jpg';
const SMALL = 'https://soutalahzan.com/thumbs/640/user_uploads/u1/image_1.jpg?v=1';

test('ourCoversShowTheirSmallCopy', () => {
  for (const width of [48, 96, 160, 240, 320, 480, 640]) assert.equal(thumb(OWN_COVER, width), SMALL, String(width));
  // Bigger than the copy serves: the cover as stored
  assert.equal(resized(OWN_COVER, 2000), OWN_COVER);
  // Arabic and spaces, percent-encoded so srcset and headers keep them whole
  assert.equal(thumb('https://soutalahzan.com/reciters/باسم_الكربلائي/a b.jpg', 96),
    'https://soutalahzan.com/thumbs/640/reciters/%D8%A8%D8%A7%D8%B3%D9%85_%D8%A7%D9%84%D9%83%D8%B1%D8%A8%D9%84%D8%A7%D8%A6%D9%8A/a%20b.jpg?v=1');
  // A small copy is shown as it is
  assert.equal(thumb(SMALL, 96), SMALL);
});

test('otherPicturesAreShownAsStored', () => {
  const supabase = 'https://ckhtndmrcypkqrpjlzli.supabase.co/storage/v1/object/public/avatars/a.png';
  assert.equal(thumb(supabase, 96), supabase);
  assert.equal(thumb('https://images.unsplash.com/photo-1?w=800', 320), 'https://images.unsplash.com/photo-1?w=800');
  assert.equal(thumb(COVER_PLACEHOLDER, 96), COVER_PLACEHOLDER);
  assert.equal(thumb(null, 96), undefined);
  assert.equal(thumb('', 96), undefined);
});

test('nothingAsksCloudflareToResize', () => {
  const inputs = [OWN_COVER, SMALL, 'https://ckhtndmrcypkqrpjlzli.supabase.co/x.jpg', 'https://pub-8168942d67ae4c1fb48c404f11458b4a.r2.dev/x.jpg',
    'https://soutalahzan.com/cdn-cgi/image/width=1080,quality=75,format=auto,fit=scale-down/https://soutalahzan.com/user_uploads/u1/image_1.jpg',
    'https://soutalahzan.com/cdn-cgi/image/width=320/user_uploads/u1/image_1.jpg'];
  for (const url of inputs) for (const px of [96, 640, 1280, 3840]) assert.doesNotMatch(resized(url, px), /cdn-cgi/, `${url} ${px}`);
  // A link saved as a resize shows the cover inside it
  assert.equal(thumb(inputs[4], 96), SMALL);
  assert.equal(thumb(inputs[5], 96), SMALL);
  assert.doesNotMatch(COVER_FALLBACK_SCRIPT, /cdn-cgi|remember\(/);
  // No page builds such a link either
  const files = readdirSync(new URL('src', root), { recursive: true }).filter((f) => /\.(tsx?|css)$/.test(f));
  for (const f of files) {
    const s = read(`src/${f}`).split('\n').filter((l) => /cdn-cgi\/image/.test(l) && !/^\s*\/\//.test(l));
    // Only the patterns that read such a link back to its cover
    for (const line of s) assert.match(line, /RESIZE_LINK =|cdnMatch = url\.match/, `${f}: ${line.trim()}`);
  }
  assert.match(read('next.config.ts'), /loaderFile: '\.\/src\/lib\/image-loader\.ts'/);
});

test('aCopyNotMadeYetFallsBackToTheCoverThenThePlaceholder', () => {
  // The <head> script, run against a stand-in page
  const listeners = {};
  const window = {};
  const document = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    documentElement: {},
  };
  class MutationObserver { observe() {} }
  const localStorage = { removed: [], removeItem(k) { this.removed.push(k); } };
  vm.runInNewContext(COVER_FALLBACK_SCRIPT, { window, document, MutationObserver, localStorage, Set });
  assert.deepEqual(localStorage.removed, ['sawt_unresized']);
  const img = (src) => ({ tagName: 'IMG', currentSrc: src, style: {}, getAttribute: () => src, removeAttribute() {}, src });
  const a = img(SMALL);
  listeners.error({ target: a });
  assert.equal(a.src, OWN_COVER);
  assert.ok(window.__sawtCovers.noSmall.has(OWN_COVER));
  const b = img(OWN_COVER);
  listeners.error({ target: b });
  assert.equal(b.src, COVER_PLACEHOLDER);
});

test('picturesBelowTheFirstScreenLoadLazily', () => {
  // A page's own first picture (its cover, portrait or hero) loads at once;
  // every other <img> says loading= (their boxes are sized by the CSS)
  const FIRST_SCREEN = ['track-cover', 'reciterImage, 96', 'reciter-portrait', 'heroCoverUrl', 'search-top-art', "'/cover-placeholder.svg', 112", 'coverPreview', '/logo-s.svg', 'src={avatar}'];
  const files = readdirSync(new URL('src', root), { recursive: true }).filter((f) => f.endsWith('.tsx'));
  for (const f of files) {
    for (const [tag] of read(`src/${f}`).matchAll(/<img\b[\s\S]*?\/>/g)) {
      const shown = `${f}: ${tag.replace(/\s+/g, ' ').slice(0, 90)}`;
      if (FIRST_SCREEN.some((k) => tag.includes(k))) assert.match(tag, /width=[\s\S]*height=|style=|className=/, shown);
      else assert.match(tag, /loading=/, shown);
    }
  }
  // The pictures that had no size of their own now say it (no jump while they load)
  assert.match(read('src/app/playlists/page.tsx'), /width=\{big \? 240 : 160\} height=\{big \? 240 : 160\} loading="lazy"/);
  assert.match(read('src/app/radio/page.tsx'), /width=\{160\} height=\{160\} loading=\{i === 0 \? 'eager' : 'lazy'\}/);
  assert.match(read('src/components/ContextBar.tsx'), /640\)\} alt="" width=\{320\} height=\{320\} loading="lazy"/);
});
