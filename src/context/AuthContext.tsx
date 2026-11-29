"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { arrivedToResetPassword, supabase } from '@/lib/supabase';
import { User } from '@supabase/supabase-js';
import NewPassword from '@/components/NewPassword';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  /** Out of this browser; false (and said on the page) when it could not be done */
  signOut: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  signOut: async () => false,
});

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  // Back from a "new password" e-mail link: the new password is asked for
  const [resetting, setResetting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    // Check active session
    supabase.auth.getSession().then(({ data: { session } }) => {
      setUser(session?.user ?? null);
      setLoading(false);
      if (session && arrivedToResetPassword) setResetting(true);
    });

    // Listen for auth changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      setUser(session?.user ?? null);
      setLoading(false);
      if (event === 'PASSWORD_RECOVERY') setResetting(true);
    });

    return () => {
      subscription.unsubscribe();
      clearTimeout(noticeTimer.current);
    };
  }, []);

  // Out of this browser only: the library's default would sign the phone app out too.
  // When it fails (no connection), the library keeps the session: they are told so,
  // rather than left thinking they are out (on a shared computer, above all)
  const signOut = async () => {
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (!error) return true;
    setNotice('تعذّر تسجيل الخروج، تحقق من اتصالك بالإنترنت ثم حاول مجدداً.');
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 6000);
    return false;
  };

  const closeReset = useCallback(() => setResetting(false), []);

  return (
    <AuthContext.Provider value={{ user, loading, signOut }}>
      {children}
      {notice && <div className="sync-notice" role="alert">{notice}</div>}
      {resetting && user ? <NewPassword onClose={closeReset} /> : null}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
