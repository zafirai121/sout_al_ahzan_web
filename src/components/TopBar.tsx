"use client";

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import AuthModal from './AuthModal';
import DropdownMenu from './DropdownMenu';
import InstallHelp from './InstallHelp';
import NavMenu from './NavMenu';
import SearchBox from './search/SearchBox';
import { useAuth } from '@/context/AuthContext';
import { House } from 'lucide-react';
import { useBrowserValue } from '@/utils/browser_value';

// The browser's offer to install the site (kept by the layout's script, window.__installPrompt),
// and whether it already runs installed: read as the browser has them, and again when they change
type InstallPrompt = { prompt: () => void; userChoice: Promise<{ outcome: string }> };
const installWindow = () => window as unknown as { __installPrompt?: InstallPrompt | null };
let installedNow = false;
const onInstallChange = (changed: () => void) => {
  const done = () => { installedNow = true; changed(); };
  window.addEventListener('install-ready', changed);
  window.addEventListener('appinstalled', done);
  return () => {
    window.removeEventListener('install-ready', changed);
    window.removeEventListener('appinstalled', done);
  };
};
const readPrompt = () => installWindow().__installPrompt ?? null;
const readInstalled = () => installedNow || window.matchMedia('(display-mode: standalone)').matches;

export default function TopBar() {
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authMode, setAuthMode] = useState<'login'|'register'>('login');
  const router = useRouter();
  const { user, signOut } = useAuth();
  const installPrompt = useBrowserValue(readPrompt, null, onInstallChange);
  const installed = useBrowserValue(readInstalled, false, onInstallChange);
  const [showInstallHelp, setShowInstallHelp] = useState(false);

  // The browser's own install window when it offers one; how to do it otherwise
  const handleInstallClick = async () => {
    if (!installPrompt) {
      setShowInstallHelp(true);
      return;
    }
    installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    // An offer is good for one answer
    installWindow().__installPrompt = null;
    if (outcome === 'accepted') installedNow = true;
    window.dispatchEvent(new Event('install-ready'));
  };

  return (
    <header className="top-bar">
      <div className="top-bar-right" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <NavMenu />
        <Link href="/" aria-label="صوت الأحزان: الرئيسية">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '40px', height: '40px', cursor: 'pointer' }} title="صوت الأحزان">
            <svg width="36" height="36" viewBox="0 0 100 100" aria-hidden="true">
              {/* The same gold gradient as --gold-gradient (globals.css), never a flat gold */}
              <defs>
                <linearGradient id="top-bar-logo-gold" x1="-.09" y1=".16" x2="1.09" y2=".84">
                  <stop offset="0" stopColor="#f6e073" />
                  <stop offset=".25" stopColor="#c28f1a" />
                  <stop offset=".5" stopColor="#f9e37a" />
                  <stop offset=".75" stopColor="#b78c1a" />
                  <stop offset="1" stopColor="#f0d96c" />
                </linearGradient>
              </defs>
              <text x="50" y="80" fontSize="90" fontWeight="900" fontStyle="italic" fontFamily="Arial, Impact, sans-serif" fill="url(#top-bar-logo-gold)" textAnchor="middle">S</text>
            </svg>
          </div>
        </Link>
      </div>

      <div className="top-bar-center" style={{ gap: '8px', display: 'flex', alignItems: 'center' }}>
        {/* A link (not a button inside one), named for screen readers (W6) */}
        <Link href="/" className="icon-btn" title="الرئيسية" aria-label="الرئيسية">
          <House size={24} aria-hidden="true" />
        </Link>
        <SearchBox />
      </div>

      <div className="top-bar-left">
        {/* Not shown in the installed app itself */}
        {installed ? null : <button type="button" className="top-link" onClick={handleInstallClick}>تثبيت التطبيق</button>}
        <Link href="/download" prefetch={false} className="top-link">تنزيل</Link>
        <div className="divider-vertical"></div>
        {user ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            <DropdownMenu 
              buttonContent={
                <div style={{
                  width: '32px', height: '32px', borderRadius: '50%', background: 'var(--gold-gradient)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--on-primary)', fontWeight: 'bold'
                }} title={user.email}>
                  {user.email ? user.email.charAt(0).toUpperCase() : 'U'}
                </div>
              }
              menuStyle={{ insetInlineEnd: 0, insetInlineStart: 'auto' }}
              items={[
                { label: 'حسابك', onClick: () => router.push('/account') },
                { label: 'المكتبة الصوتية', onClick: () => router.push('/profile') },
                { label: 'رفع مقطع صوتي', onClick: () => router.push('/upload') },
                { label: 'أحدث الإصدارات', onClick: () => router.push('/explore?type=recent') },
                { label: 'الدعم', onClick: () => router.push('/support') },
                { label: 'تطبيق الهاتف', onClick: () => router.push('/download') },
                { label: 'الإعدادات', onClick: () => router.push('/settings') },
                { type: 'divider' },
                { label: 'سجّل الخروج', onClick: signOut },
              ]}
            />
          </div>
        ) : (
          <>
            {/* A button: it opens the sign-up window, it goes nowhere (W6) */}
            <button type="button" className="top-link-auth" style={{ color: '#b3b3b3', fontWeight: 'bold', fontSize: '14px', transition: 'color 0.2s' }} onClick={() => { setAuthMode('register'); setShowAuthModal(true); }} onMouseEnter={(e) => e.currentTarget.style.color = '#fff'} onMouseLeave={(e) => e.currentTarget.style.color = '#b3b3b3'}>تسجيل</button>
            <button className="btn-login" onClick={() => { setAuthMode('login'); setShowAuthModal(true); }}>سجل الدخول</button>
          </>
        )}
      </div>
      
      {showAuthModal && <AuthModal onClose={() => setShowAuthModal(false)} initialIsLogin={authMode === 'login'} />}
      {showInstallHelp && <InstallHelp onClose={() => setShowInstallHelp(false)} />}
    </header>
  );
}
