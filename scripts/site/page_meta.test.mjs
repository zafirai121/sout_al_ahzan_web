// Each information and legal page names its own address to search engines
// (canonical) and in a shared link (og:url), not the home page's
// (src/lib/page_meta.ts). With out/ built, the pages themselves are read too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { ownPage, SITE_URL, SHARE_IMAGE } from '../../src/lib/page_meta.ts';

const PAGES = ['about', 'ads', 'artists', 'contact', 'cookies', 'download', 'help', 'jobs', 'legal', 'privacy-center', 'privacy-policy', 'publishers', 'support'];
const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

test('aPageNamesItsOwnAddress', () => {
  const m = ownPage('/privacy-policy', 'سياسة الخصوصية | صوت الأحزان', 'وصف');
  assert.equal(m.alternates.canonical, 'https://web.soutalahzan.com/privacy-policy');
  assert.equal(m.openGraph.url, 'https://web.soutalahzan.com/privacy-policy');
  assert.equal(m.openGraph.title, 'سياسة الخصوصية | صوت الأحزان');
  assert.equal(m.openGraph.description, 'وصف');
  assert.deepEqual(m.openGraph.images, [SHARE_IMAGE]);
  assert.equal(m.twitter.title, 'سياسة الخصوصية | صوت الأحزان');
  assert.deepEqual(ownPage('/jobs', 't', 'd', { robots: { index: false, follow: true } }).robots, { index: false, follow: true });
});

test('everyInformationPageUsesItsOwnPath', () => {
  for (const p of PAGES) {
    const file = [`src/app/${p}/layout.tsx`, `src/app/${p}/page.tsx`].find((f) => existsSync(new URL(f, root)) && /export const metadata/.test(read(f)));
    assert.ok(file, p);
    assert.match(read(file), new RegExp(`ownPage\\('/${p}', `), p);
  }
});

test('theBuiltPagesCarryTheirOwnAddress', { skip: !existsSync(new URL('out/index.html', root)) && 'out/ not built' }, () => {
  for (const p of PAGES) {
    const html = read(`out/${p}.html`);
    const url = `${SITE_URL}/${p}`;
    assert.ok(html.includes(`<link rel="canonical" href="${url}"/>`), `${p} canonical`);
    assert.ok(html.includes(`<meta property="og:url" content="${url}"/>`), `${p} og:url`);
    assert.equal(html.match(/<link rel="canonical"/g).length, 1, `${p} one canonical`);
    assert.equal(html.match(/property="og:url"/g).length, 1, `${p} one og:url`);
  }
  // The home page still names itself
  assert.ok(read('out/index.html').includes(`<link rel="canonical" href="${SITE_URL}"/>`));
});
