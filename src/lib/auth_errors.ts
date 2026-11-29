// What the auth service said, in the site's words: never its own text
// (src/components/AuthModal.tsx, src/components/NewPassword.tsx).
// (tests: scripts/site/auth_return.test.mjs)

export function errorText(raw: string, status?: number): string {
  const m = raw.toLowerCase();
  if (m.includes('invalid login') || m.includes('invalid_credentials')) return 'البريد الإلكتروني أو كلمة المرور غير صحيحة';
  if (m.includes('already registered') || m.includes('already been registered') || m.includes('user_already_exists')) return 'هذا البريد الإلكتروني مسجل مسبقاً، سجّل الدخول بدلاً من ذلك';
  if (m.includes('not confirmed')) return 'يرجى تأكيد البريد الإلكتروني أولاً من الرسالة التي وصلتك';
  if (status === 429 || m.includes('rate limit') || m.includes('security purposes')) return 'محاولات كثيرة، انتظر قليلاً ثم حاول مجدداً';
  if (m.includes('invalid format') || m.includes('valid email') || m.includes('email_address_invalid')) return 'صيغة البريد الإلكتروني غير صحيحة';
  // A new password: the same as the old one, or the link's session gone
  if (m.includes('same_password') || m.includes('should be different')) return 'اختر كلمة مرور مختلفة عن القديمة';
  if (m.includes('reauthentication') || m.includes('session missing') || m.includes('session_not_found')) return 'انتهت صلاحية الرابط، اطلب رابطاً جديداً من «نسيت كلمة المرور؟»';
  if (m.includes('password')) return 'كلمة المرور ضعيفة، اختر كلمة أطول وأقوى';
  if (m.includes('signup') && m.includes('disabled')) return 'إنشاء الحسابات متوقف حالياً';
  return 'حدث خطأ، يرجى المحاولة مجدداً';
}
