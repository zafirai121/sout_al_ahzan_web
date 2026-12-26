// The site's service worker (public/sw.js): only the site's own requests go
// through it. A track's sound passing through it was cut short: when its
// connection dropped, the browser no longer asked for the rest by itself (it
// does for a request it makes directly), so the sound stopped for a second,
// at random. Run: node --test scripts/site/service_worker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ORIGIN = 'https://web.soutalahzan.com';
const source = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');

/** The worker as the browser runs it, with a network that answers or not, and what it keeps */
function startWorker({ online = true, kept = {} } = {}) {
  const on = {};
  const added = [];
  const asked = [];
  const cache = { addAll: async (paths) => { added.push(...paths); } };
  vm.runInNewContext(source, {
    self: { addEventListener: (type, fn) => { on[type] = fn; }, location: new URL('/sw.js', ORIGIN) },
    caches: { open: async () => cache, match: async (request) => kept[request.url] },
    fetch: async (request) => {
      asked.push(request.url);
      if (!online) throw new TypeError('Failed to fetch');
      return `network: ${request.url}`;
    },
    URL,
  });
  return {
    added,
    asked,
    install: () => { let done; on.install({ waitUntil: (p) => { done = p; } }); return done; },
    /** What the worker answers [url] with (a promise); undefined: left to the browser */
    ask: (url, { destination = '', headers = {} } = {}) => {
      let answer;
      on.fetch({ request: { url, method: 'GET', destination, headers: new Headers(headers) }, respondWith: (p) => { answer = p; } });
      return answer;
    },
  };
}

test('a track\'s sound is left to the browser, wherever it is kept, from its start or from its middle', () => {
  const worker = startWorker();
  for (const url of [
    'https://soutalahzan.com/user_uploads/u/audio_1.mp3',
    'https://soutalahzan.com/%D8%A8%D8%A7%D8%B3%D9%85/a.m4a',
    'https://pub-8168942d67ae4c1fb48c404f11458b4a.r2.dev/a.mp3',
    'https://ckhtndmrcypkqrpjlzli.supabase.co/storage/v1/object/public/user-uploads/a.mp3',
  ]) {
    for (const range of ['bytes=0-', 'bytes=8300000-']) {
      assert.equal(worker.ask(url, { destination: 'audio', headers: { range } }), undefined, `${url} ${range}`);
    }
  }
  assert.deepEqual(worker.asked, [], 'nothing asked for by the worker itself');
});

test('every other request outside the site is left to the browser too', () => {
  const worker = startWorker();
  for (const [url, destination] of [
    ['https://soutalahzan.com/covers/a.webp', 'image'],
    ['https://ckhtndmrcypkqrpjlzli.supabase.co/rest/v1/audio_library?select=id', ''],
    ['https://fonts.gstatic.com/s/rubik/a.woff2', 'font'],
    ['https://challenges.cloudflare.com/turnstile/v0/api.js', 'script'],
    ['https://web.soutalahzan.com.example.org/', 'document'],
  ]) assert.equal(worker.ask(url, { destination }), undefined, url);
});

test('the site\'s own requests: from the network, and from what is kept when there is none', async () => {
  const page = `${ORIGIN}/`;
  assert.equal(await startWorker().ask(page, { destination: 'document' }), `network: ${page}`);
  const offline = startWorker({ online: false, kept: { [page]: 'the page kept' } });
  assert.equal(await offline.ask(page, { destination: 'document' }), 'the page kept');
});

test('it keeps nothing from outside the site, so nothing there depends on it', async () => {
  const worker = startWorker();
  await worker.install();
  assert.ok(worker.added.length > 0);
  for (const path of worker.added) assert.equal(new URL(path, ORIGIN).origin, ORIGIN, path);
});
