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
        <Link href="/" aria-label="صوت الأحزان: الرئيسية" style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '38px',
              height: '38px',
              borderRadius: '10px',
              border: '1.5px solid transparent',
              background: 'linear-gradient(#121212, #121212) padding-box, var(--gold-gradient) border-box',
              boxShadow: '0 2px 10px rgba(0, 0, 0, 0.35)',
              cursor: 'pointer',
              flexShrink: 0,
            }}
            title="صوت الأحزان"
          >
            <svg width="21" height="25" viewBox="0 0 215.4 252.99" aria-hidden="true">
              {/* Official web app sculpted mark with the five-stop --gold-gradient */}
              <defs>
                <linearGradient id="top-bar-logo-gold" x1="-.09" y1=".16" x2="1.09" y2=".84">
                  <stop offset="0" stopColor="#f6e073" />
                  <stop offset=".25" stopColor="#c28f1a" />
                  <stop offset=".5" stopColor="#f9e37a" />
                  <stop offset=".75" stopColor="#b78c1a" />
                  <stop offset="1" stopColor="#f0d96c" />
                </linearGradient>
              </defs>
              <path
                fill="url(#top-bar-logo-gold)"
                d="M93.30,252.99 L82.96,252.80 L77.64,252.38 L65.03,250.75 L55.48,249.31 L44.16,247.12 L38.05,245.48 L34.51,244.27 L18.43,239.60 L2.22,233.56 L0.96,232.83 L0.23,231.84 L0.00,230.52 L0.21,228.90 L3.62,217.07 L6.68,208.63 L11.05,193.75 L14.13,185.08 L18.19,171.14 L20.92,163.63 L23.21,156.17 L23.69,155.15 L24.39,154.42 L25.48,154.05 L26.85,154.26 L46.71,161.82 L51.90,163.38 L61.25,165.53 L72.88,167.40 L87.17,168.29 L89.98,168.17 L96.03,167.47 L98.33,166.78 L100.55,165.50 L101.64,164.10 L102.14,162.16 L102.13,160.86 L101.86,159.42 L101.31,157.97 L100.56,156.72 L99.61,155.67 L98.11,154.43 L94.56,152.22 L91.71,151.07 L88.80,150.23 L71.92,147.36 L66.60,145.93 L56.41,142.87 L49.57,140.47 L39.26,135.27 L34.17,132.11 L27.40,126.63 L24.77,124.01 L22.46,121.32 L18.29,115.74 L15.82,110.97 L12.57,102.21 L11.25,97.02 L10.83,93.95 L10.56,89.48 L10.54,83.24 L10.70,78.89 L11.11,74.56 L12.79,66.24 L14.70,60.15 L16.48,55.43 L17.80,52.50 L19.33,49.78 L23.41,43.37 L25.94,39.89 L28.35,37.06 L33.08,32.04 L39.58,26.53 L47.57,21.02 L52.15,18.36 L57.80,15.50 L66.94,11.64 L71.15,10.10 L76.89,8.34 L83.35,6.55 L91.04,4.74 L101.42,2.87 L118.53,0.97 L127.22,0.40 L136.80,0.00 L160.31,0.02 L179.31,0.96 L192.75,2.04 L195.93,2.62 L196.93,3.36 L197.37,4.59 L197.36,6.09 L196.86,9.81 L195.38,16.08 L190.89,43.84 L186.98,64.43 L184.54,79.74 L184.12,81.32 L183.46,82.41 L182.19,83.08 L180.53,83.18 L176.17,82.60 L161.60,81.18 L143.65,80.10 L129.17,80.07 L122.53,80.48 L118.98,80.93 L116.29,81.49 L113.24,82.44 L111.40,83.35 L109.71,84.66 L108.63,86.08 L108.07,87.73 L107.98,89.63 L108.20,90.84 L108.68,92.10 L109.45,93.33 L110.41,94.37 L113.19,96.34 L117.26,98.27 L123.10,99.93 L138.45,102.33 L147.34,104.20 L154.31,105.97 L166.03,109.50 L175.41,113.12 L182.84,116.69 L189.94,120.85 L195.14,124.64 L200.62,129.42 L204.17,133.36 L206.15,135.88 L210.52,143.26 L212.75,148.28 L214.01,153.02 L214.55,155.73 L215.08,160.71 L215.40,167.35 L215.38,173.14 L214.94,179.39 L214.31,184.51 L212.98,190.68 L212.38,192.84 L210.85,196.80 L207.13,204.83 L205.21,208.16 L199.98,215.19 L196.64,218.85 L190.37,224.57 L183.80,229.25 L177.44,233.14 L167.43,238.13 L159.45,241.40 L150.58,244.28 L147.31,245.51 L141.68,247.13 L133.58,248.78 L121.26,250.71 L107.16,252.35 L101.33,252.76 L93.30,252.99 Z"
              />
            </svg>
          </span>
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
