// What stands in for a picture that is missing or can't load: plain black with
// a small white microphone, no frame, no glow, no shadow; and where it would
// have been a large empty square, a small tile (public/cover-placeholder.svg,
// globals.css, context-bar.css).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { COVER_PLACEHOLDER } from '../../src/utils/image.ts';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const css = (path) => read(path).replace(/\/\*[\s\S]*?\*\//g, '');
/** The declarations of the first rule whose selector list matches `selector` */
const rule = (sheet, selector) => {
  for (const [, selectors, body] of sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (selector.test(selectors.trim())) return body;
  return assert.fail(`no rule for ${selector}`);
};
// How the style sheets know the stand-in: the page's script puts its address on
// a picture that failed, so the address is the only thing both cases share
const MARK = "img[src*='cover-placeholder']";

test('theStandInIsPlainBlackWithASmallWhiteMicrophone', () => {
  const svg = read(`public${COVER_PLACEHOLDER}`);
  assert.match(svg, /<rect width="100" height="100" fill="#000000"\/>/);
  assert.doesNotMatch(svg, /gradient|opacity|rotate|debe4f/i);
  const colours = new Set([...svg.matchAll(/(?:stroke|fill)="(#[^"]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...colours].sort(), ['#000000', '#FFFFFF']);
  // The microphone is drawn on 24 units: at most 30 % of the tile (it was 36 %)
  const scale = Number(/scale\(([\d.]+)\)/.exec(svg)[1]);
  assert.ok(scale * 24 <= 30, `the microphone takes ${scale * 24} % of the tile`);
  // Its own size, which a larger place does not stretch (object-fit below)
  assert.ok(Number(/<svg[^>]* width="(\d+)"/.exec(svg)[1]) <= 120);
});

test('theStandInLooksTheSameWhereverItIsDrawn', () => {
  const sheet = css('src/app/globals.css');
  assert.ok(COVER_PLACEHOLDER.includes('cover-placeholder'));
  const body = rule(sheet, /^img\[src\*='cover-placeholder'\]$/);
  assert.match(body, /background:\s*#000\s*!important/);
  assert.match(body, /object-fit:\s*scale-down\s*!important/);
  assert.match(body, /box-shadow:\s*none\s*!important/);
});

test('aPictureStillComingShowsPlainBlack', () => {
  const sheet = css('src/app/globals.css');
  assert.match(rule(sheet, /^img$/), /^\s*background:\s*#000;\s*$/);
  // An <img> with no address at all has nothing to wait for: the stand-in
  assert.match(rule(sheet, /^img:not\(\[src\]\)$/), /url\('\/cover-placeholder\.svg'\)/);
  // The gold drawing behind every picture is gone, and nothing asks for it
  assert.ok(!existsSync(new URL('public/cover-mark.svg', root)));
  for (const f of readdirSync(new URL('src', root), { recursive: true }).filter((x) => /\.(tsx?|css)$/.test(x))) {
    assert.doesNotMatch(read(`src/${f}`), /cover-mark/, f);
  }
});

test('noLargeEmptySquareInTheNowPlayingColumn', () => {
  const sheet = css('src/components/context-bar.css');
  assert.match(read('src/components/ContextBar.tsx'), /<div className="panel-top">\s*<Link href=\{trackHref\}[^>]*className="panel-cover"/);
  assert.ok(sheet.includes(`.panel-top:has(${MARK})`));
  assert.match(rule(sheet, /^\.panel-top:has\(img\[src\*='cover-placeholder'\]\) \.panel-cover$/), /width:\s*64px;[\s\S]*box-shadow:\s*none/);
  // "لمحة عن الرادود": no band across the top, a small round tile by the name
  assert.match(rule(sheet, /^\.panel-about:has\(img\[src\*='cover-placeholder'\]\) \.panel-about-photo img$/), /width:\s*48px;\s*height:\s*48px/);
});

test('noLargeEmptySquareInThePageHeaders', () => {
  for (const [file, name] of [
    ['src/components/track/track.css', 'track-cover'],
    ['src/components/reciter/reciter.css', 'reciter-portrait'],
  ]) assert.match(rule(css(file), new RegExp(`^\\.${name}\\[src\\*='cover-placeholder'\\]$`)), /width:\s*96px/, file);
});

test('aMissingPictureInTheListsIsTheSameStandIn', () => {
  // The library beside the page and a category's reciters had icons of their own
  const side = read('src/components/SideBar.tsx');
  assert.match(side, /src=\{thumb\(r\.image_url \|\| COVER_PLACEHOLDER, isGrid \? 240 : 96\)\}/);
  assert.match(side, /src=\{thumb\(t\.imageUrl \|\| COVER_PLACEHOLDER, isGrid \? 240 : 96\)\}/);
  assert.match(read('src/components/CategoryClient.tsx'), /src=\{thumb\(r\.image_url \|\| COVER_PLACEHOLDER, 240\)\}/);
});

test('theStandInTintsNothing', () => {
  // Its white lines, softened at 40 × 40, would read as a grey picture's grey
  assert.match(read('src/utils/palette.ts'), /const url = picture === COVER_PLACEHOLDER \? null : picture;/);
});
