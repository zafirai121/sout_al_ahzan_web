// When the database or the account service refuses, the endpoints the apps
// call say only that it failed: the service's own words (table, constraint
// and column names) stay in the server's log.
// node --test scripts/site/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SUPABASE_URL } from '../../cloudflare/seo.js';

const ME = '11111111-2222-4333-8444-555555555555';
const SECRET_WORDS = 'violates check constraint "internal_constraint_name" on column secret_column';
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u === `${SUPABASE_URL}/auth/v1/user`) return new Response(JSON.stringify({ id: ME, app_metadata: {} }));
  if (u.includes('audio_library?id=eq.5&select=user_id')) return new Response(JSON.stringify([{ user_id: ME }]));
  return new Response(SECRET_WORDS, { status: 400 });
};
console.error = () => {};
const env = { SUPABASE_SERVICE_ROLE_KEY: 'service' };
const post = (body, auth = true) =>
  new Request('https://web.soutalahzan.com/api/x', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(auth && { authorization: 'Bearer me' }) },
    body: JSON.stringify(body),
  });

for (const [name, path, body] of [
  ['contact', '../../functions/api/contact.js', { kind: 'contact', name: 'زائر', email: 'a@b.co', message: 'مرحبا' }],
  ['update-track', '../../functions/api/update-track.js', { id: 5, fields: { title: 'عنوان' } }],
  ['delete-account', '../../functions/api/delete-account.js', {}],
]) {
  test(`${name}SaysOnlyThatItFailed`, async () => {
    const { onRequestPost } = await import(path);
    const res = await onRequestPost({ env, request: post(body) });
    const text = await res.text();
    assert.equal(res.status, 502);
    assert.equal(text.includes('constraint'), false, text);
    assert.equal('detail' in JSON.parse(text), false);
  });
}
