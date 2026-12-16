// Addresses people guess, files no one reads, and the logo's colour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const sources = (dir) => readdirSync(new URL(dir, root), { recursive: true }).filter((f) => /\.(tsx?|css|svg)$/.test(f)).map((f) => `${dir}/${f}`);

test('thePolicyAndTheTermsAnswerTheirGuessedAddresses', () => {
  // public/_redirects (Cloudflare Pages): "from to status" lines
  const rules = read('public/_redirects').split('\n').filter((l) => l.trim() && !l.startsWith('#')).map((l) => l.trim().split(/\s+/));
  const to = Object.fromEntries(rules.map(([from, target, status]) => [from, `${target} ${status}`]));
  assert.equal(to['/privacy'], '/privacy-policy 301');
  assert.equal(to['/privacy/'], '/privacy-policy 301');
  assert.equal(to['/terms'], '/legal 301');
  assert.equal(to['/terms/'], '/legal 301');
  // Each goes to a page the site has
  for (const [, target] of rules) assert.ok(existsSync(new URL(`src/app${target}/page.tsx`, root)), target);
});

test('theOldUpdateFileIsGone', () => {
  // 1.0.0 and a link that answers 404; the apps read their own (zafirai121.github.io/…/android/version.json)
  assert.equal(existsSync(new URL('public/version.json', root)), false);
});

test('linksCarryNoTrackingCode', () => {
  for (const f of sources('src')) assert.doesNotMatch(read(f), /[?&]igsh=/, f);
  assert.match(read('src/components/Footer.tsx'), /'https:\/\/www\.instagram\.com\/sout_alahzan\/'/);
  assert.match(read('src/app/contact/page.tsx'), /'https:\/\/www\.instagram\.com\/sout_alahzan\/'/);
  // The Telegram channel stays as it was: older links point to it
  assert.match(read('src/components/Footer.tsx'), /'https:\/\/t\.me\/Zafir1199'/);
});

test('theLogoIsTheGoldGradient', () => {
  // The site's gold is always the gradient (--gold-gradient), never a flat gold
  // and never the old orange
  for (const f of [...sources('src'), ...sources('public')]) assert.doesNotMatch(read(f), /#F1592A|#F05B28|#FBBF24/i, f);
  const stops = read('src/app/globals.css').match(/--gold-gradient: linear-gradient\(120deg, ([^)]+)\)/)[1].split(', ');
  assert.equal(stops.length, 5);
  for (const [f, id, stop] of [['src/components/TopBar.tsx', 'top-bar-logo-gold', 'stopColor'], ['public/logo-s.svg', 'gold', 'stop-color'], ['public/icon.svg', 'gold', 'stop-color']]) {
    const svg = read(f);
    assert.match(svg, new RegExp(`fill="url\\(#${id}\\)"`), f);
    const used = [...svg.slice(svg.indexOf(`id="${id}"`)).matchAll(new RegExp(`${stop}="(#[0-9a-f]{6})"`, 'gi'))].slice(0, 5).map((m) => m[1].toLowerCase());
    assert.deepEqual(used, stops, f);
  }
});

test('goldFillsUseTheGradient', () => {
  // Buttons, badges, chips and bars: the gradient, not var(--primary) as a flat fill.
  // A hover can't recolour a gradient with background-color, so it brightens it instead.
  for (const f of sources('src')) {
    const text = read(f);
    assert.doesNotMatch(text, /background(-color)?:\s*var\(--primary(-hover)?\)|backgroundColor:\s*'var\(--primary\)'/, f);
    assert.doesNotMatch(text, /background:\s*#f6e073/i, f);
  }
  const globals = read('src/app/globals.css');
  for (const button of ['.play-btn', '.big-play-btn', '.btn-play-large']) {
    const rule = globals.slice(globals.indexOf(`\n${button} {`)).split('}')[0];
    assert.match(rule, /background: var\(--gold-gradient\)/, button);
    assert.match(globals.slice(globals.indexOf(`\n${button}:hover {`)).split('}')[0], /filter: brightness/, `${button}:hover`);
  }
  // The played part of the progress bar in Chrome and Safari
  assert.match(read('src/components/player.css'), /var\(--gold-gradient\) 0 0 \/ var\(--fill\) 100% no-repeat/);
});
