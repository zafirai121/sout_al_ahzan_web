// Back from Google, Facebook or an e-mail link (src/lib/auth_return.ts), and
// what the auth service says, in the site's words (src/lib/auth_errors.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AUTH_RETURN, isAuthReturn, isRecoveryReturn, returnAddress } from '../../src/lib/auth_return.ts';
import { errorText } from '../../src/lib/auth_errors.ts';

const SESSION = '#access_token=eyJ.a.b&expires_in=3600&refresh_token=r1&token_type=bearer';

test('aSessionOrItsErrorInTheAddressIsAReturn', () => {
  assert.ok(isAuthReturn(SESSION));
  assert.ok(isAuthReturn(`${SESSION}&type=recovery`));
  assert.ok(isAuthReturn('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid'));
  for (const hash of ['', '#', '#delete-account', '#lyrics', '#x_access_token=1', '#access_tokens=1']) {
    assert.equal(isAuthReturn(hash), false, hash);
  }
});

test('onlyANewPasswordLinkAsksForANewPassword', () => {
  assert.ok(isRecoveryReturn(`${SESSION}&type=recovery`));
  assert.ok(isRecoveryReturn(`#type=recovery&${SESSION.slice(1)}`));
  assert.equal(isRecoveryReturn(SESSION), false);
  assert.equal(isRecoveryReturn(`${SESSION}&type=signup`), false);
  assert.equal(isRecoveryReturn('#type=recovery'), false);
  assert.equal(isRecoveryReturn(`${SESSION}&type=recoveryx`), false);
});

test('thePageSendsAReturnToThisPageNotToThePhoneApp', () => {
  // The <head> script that sends phones to the web app leaves a return here
  // (lib/phone_redirect.ts; what it does: phone_redirect.test.mjs)
  const layout = readFileSync(new URL('../../src/app/layout.tsx', import.meta.url), 'utf8');
  assert.match(layout, /phoneRedirectScript\(AUTH_RETURN\)/);
  assert.ok(new RegExp(AUTH_RETURN.source).test(SESSION));
});

test('backFromGoogleToThisPageWithoutItsOwnHash', () => {
  assert.equal(
    returnAddress({ origin: 'https://web.soutalahzan.com', pathname: '/privacy-policy', search: '' }),
    'https://web.soutalahzan.com/privacy-policy',
  );
  assert.equal(
    returnAddress({ origin: 'https://web.soutalahzan.com', pathname: '/track', search: '?id=12' }),
    'https://web.soutalahzan.com/track?id=12',
  );
});

test('theAuthServiceIsSaidInTheSitesWords', () => {
  assert.equal(errorText('New password should be different from the old password.'), 'اختر كلمة مرور مختلفة عن القديمة');
  assert.equal(errorText('same_password'), 'اختر كلمة مرور مختلفة عن القديمة');
  assert.match(errorText('Auth session missing!'), /الرابط/);
  assert.match(errorText('Password should be at least 6 characters'), /ضعيفة/);
  assert.match(errorText('Invalid login credentials'), /غير صحيحة/);
  assert.match(errorText('anything else'), /حدث خطأ/);
  assert.match(errorText('', 429), /محاولات كثيرة/);
});
