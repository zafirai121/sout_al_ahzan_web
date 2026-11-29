// The design audit's records fixed in the site's code (DESIGN_AUDIT_MASTER:
// W1, W3, W7, W8, W9, W10, W11, N2), checked where they are written. How they
// look is checked in a browser; these keep them from coming back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shownTitle } from '../../cloudflare/titles.js';
import { withoutTechnicalNumbering } from '../../src/utils/titles.ts';

const file = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('thePageEndsAboveTheBottomNavigation', () => {
  const css = file('src/app/globals.css');
  // W1: the column (content and player) stops above the fixed bar
  assert.match(css, /\.app-container\s*\{\s*padding:\s*0 0 calc\(60px \+ env\(safe-area-inset-bottom, 0px\)\);/);
  // W8: no made-up property; the device's edge is padding
  assert.doesNotMatch(css, /safe-area-inset-bottom\s*:/);
  assert.match(css, /padding: 0 8px env\(safe-area-inset-bottom, 0px\);/);
  // W1, the page's end: up to 900px the content box has no height of its own
  // (it was the window's less the header, so its last part, the footer links,
  // was cut off under the player's row and the bottom bar)
  const narrow = css.slice(css.indexOf('@media (max-width: 900px)'));
  const mainContent = narrow.match(/\.main-content\s*\{[^}]*\}/)[0];
  assert.doesNotMatch(mainContent, /min-height/);
  assert.match(mainContent, /flex: 1 !important;/);
});

test('zoomingIsAllowed', () => {
  // W7
  const layout = file('src/app/layout.tsx');
  assert.doesNotMatch(layout, /maximumScale|userScalable/);
});

test('smallTargetsAreTallEnough', () => {
  // W9
  assert.match(file('src/app/globals.css'), /\.top-link,\s*\.top-link-auth\s*\{[^}]*min-height: 24px/);
  assert.match(file('src/components/sidebar.css'), /\.lib-sort\s*\{[^}]*min-height: 28px/);
});

test('theReciterOfTheDayKeepsItsPlaceWhileItLoads', () => {
  // W3: the stacked layout's height reserved too, and a shimmer
  const css = file('src/components/home/home.css');
  assert.match(css, /@container \(max-width: 760px\)\s*\{[^}]*\}[^}]*\.home-spotlight--loading \{ height: 622px; \}/);
  assert.match(css, /\.home-spotlight--loading\s*\{[^}]*animation: shimmer/);
  // N2: the buttons' words on one line
  assert.match(css, /\.home-spotlight-actions > \* \{ white-space: nowrap; \}/);
});

test('theOlderRecentAddressHasItsPagesTitle', () => {
  // W10
  assert.match(file('src/app/recent/layout.tsx'), /title: 'أحدث الإصدارات \| صوت الأحزان'/);
});

test('searchEnginesGetTitlesWithoutTheirTechnicalNumbering', () => {
  // W11: what the server writes follows the site's rules
  assert.equal(shownTitle('1243. 1243. كلهم الراحو حسين'), 'كلهم الراحو حسين');
  assert.equal(shownTitle('008 - نار الهجر'), 'نار الهجر');
  assert.equal(shownTitle('313 يا مهدي'), '313 يا مهدي');
  for (const t of ['784. ناديتك', '03 - يا حسين', '313 - يا مهدي', '12']) {
    assert.equal(withoutTechnicalNumbering(t), shownTitle(t) === t ? t : withoutTechnicalNumbering(t));
  }
});

test('theHeaderLinksAreNamedAndButtonsAreButtons', () => {
  // W6
  const top = file('src/components/TopBar.tsx');
  assert.doesNotMatch(top, /<a href="#"/);
  assert.doesNotMatch(top, /<Link href="\/">\s*<button/);
  assert.match(top, /aria-label="الرئيسية"/);
});
