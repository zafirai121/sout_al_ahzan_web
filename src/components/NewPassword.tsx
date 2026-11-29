"use client";

// A new password, after the link of a "forgot password" e-mail: the link signs
// them in, and this is where the new password is chosen (without it the link
// only signed them in, and the old password stayed as it was).

import React, { useEffect, useRef, useState } from 'react';
import { Check, CircleX, Lock, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { errorText } from '@/lib/auth_errors';
import { AuthField } from '@/components/AuthModal';
import './AuthModal.css';

type Said = { text: string; error: boolean };

export default function NewPassword({ onClose }: { onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    first.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = async () => {
    if (busy || done) return;
    if (!password || !confirm) return setSaid({ text: 'يرجى تعبئة الحقلين', error: true });
    if (password.length < 6) return setSaid({ text: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل', error: true });
    if (password !== confirm) return setSaid({ text: 'كلمتا المرور غير متطابقتين', error: true });
    setBusy(true);
    setSaid(null);
    const { error } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (error) {
      // The link's session gone or never there: a new link is the way
      const expired = error.status === 401 || error.status === 403;
      return setSaid({
        text: expired ? 'انتهت صلاحية الرابط، اطلب رابطاً جديداً من «نسيت كلمة المرور؟»' : errorText(error.message ?? '', error.status),
        error: true,
      });
    }
    setPassword('');
    setConfirm('');
    setDone(true);
    setSaid({ text: 'عُيّنت كلمة المرور الجديدة، وأنت مسجّل الدخول بها الآن.', error: false });
  };

  return (
    <div className="auth-modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="auth-modal" role="dialog" aria-modal="true" aria-labelledby="new-password-title">
        <div className="auth-top">
          <button type="button" className="auth-close" onClick={onClose} aria-label="إغلاق">
            <X size={20} />
          </button>
        </div>
        <div className="auth-card">
          <form className="auth-face" noValidate onSubmit={e => { e.preventDefault(); save(); }}>
            <h2 id="new-password-title" className="auth-title">كلمة مرور جديدة</h2>
            {done ? null : (
              <div className="auth-fields">
                <AuthField inputRef={first} icon={<Lock size={18} />} hint="كلمة المرور الجديدة" value={password} onChange={setPassword} autoComplete="new-password" secret />
                <AuthField icon={<Lock size={18} />} hint="تأكيد كلمة المرور" value={confirm} onChange={setConfirm} autoComplete="new-password" secret />
              </div>
            )}
            {done ? (
              <button type="button" className="auth-gold" onClick={onClose}>تم</button>
            ) : (
              <button type="submit" className="auth-gold" disabled={busy}>
                {busy ? <span className="auth-spinner" aria-label="جارٍ الحفظ" /> : 'حفظ كلمة المرور'}
              </button>
            )}
            {said ? (
              <div className={`auth-message${said.error ? ' is-error' : ''}`} role={said.error ? 'alert' : 'status'}>
                {said.error ? <CircleX size={18} /> : <Check size={18} />}
                <span>{said.text}</span>
              </div>
            ) : null}
          </form>
        </div>
      </div>
    </div>
  );
}
