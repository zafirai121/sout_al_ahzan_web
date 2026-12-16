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

test('theLogoIsTheAppsGold', () => {
  // As in the Android app and the web app: #FBBF24, not the old orange
  for (const f of [...sources('src'), ...sources('public')]) assert.doesNotMatch(read(f), /#F1592A|#F05B28/i, f);
  assert.match(read('src/components/TopBar.tsx'), /fill="#FBBF24"[^>]*>S</);
  assert.match(read('public/logo-s.svg'), /fill="#FBBF24"/);
  assert.match(read('public/icon.svg'), /fill="#FBBF24"/);
});
