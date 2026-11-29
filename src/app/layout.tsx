import type { Metadata } from "next";
import { Amiri_Quran, Rubik } from "next/font/google";
import "./globals.css";
import React from "react";
import ClientLayout from "@/components/ClientLayout";
import { COVER_FALLBACK_SCRIPT } from "@/utils/image";
import { AUTH_RETURN } from "@/lib/auth_return";

// The Android app's faces, self-hosted by next/font (no request to Google from
// visitors), used where the app uses them: Rubik for everything, titles too;
// Amiri Quran for words read (the app's reading screen; here a track's words)
const rubik = Rubik({ subsets: ["arabic", "latin"], variable: "--font-rubik", display: "swap" });
const amiriQuran = Amiri_Quran({ subsets: ["arabic"], weight: "400", variable: "--font-reading", display: "swap" });

// The picture shown with a shared link (public/og-image.png, 1200 × 630)
const SHARE_IMAGE = { url: 'https://web.soutalahzan.com/og-image.png', width: 1200, height: 630, alt: 'صوت الأحزان' };

export const metadata: Metadata = {
  title: "صوت الأحزان | Sout Al Ahzan",
  description: "منصة صوت الأحزان - المنصة الأولى للاستماع للقصائد واللطميات الحسينية والمواليد والأدعية بجودة عالية. استمع إلى أفضل الرواديد.",
  keywords: ["صوت الأحزان", "لطميات", "قصائد حسينية", "مواليد", "نعي", "أدعية", "محرم", "عاشوراء", "رواديد", "Sout Al Ahzan", "Soutalahzan"],
  authors: [{ name: "Sout Al Ahzan" }],
  creator: "Sout Al Ahzan",
  publisher: "Sout Al Ahzan",
  openGraph: {
    title: "صوت الأحزان | Sout Al Ahzan",
    description: "منصة صوت الأحزان - المنصة الأولى للاستماع للقصائد واللطميات الحسينية.",
    url: 'https://web.soutalahzan.com',
    siteName: 'صوت الأحزان',
    locale: 'ar_SA',
    type: 'website',
    images: [SHARE_IMAGE],
  },
  twitter: {
    card: 'summary_large_image',
    title: "صوت الأحزان | Sout Al Ahzan",
    description: "المنصة الأولى للقصائد واللطميات الحسينية.",
    images: [SHARE_IMAGE.url],
  },
  manifest: "/manifest.json",
  // Google needs a square favicon whose size is a multiple of 48px
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '16x16 32x32 48x48' },
      { url: '/favicon-48.png', sizes: '48x48', type: 'image/png' },
      { url: '/favicon-96.png', sizes: '96x96', type: 'image/png' },
      { url: '/favicon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    shortcut: '/favicon.ico',
    apple: '/icon.png',
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "صوت الأحزان",
  },
};
// Zooming is the visitor's to use (WCAG 1.4.4): no maximum scale, no lock (W7)
export const viewport = {
  themeColor: "#121212",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ar" dir="rtl" className={`${rubik.variable} ${amiriQuran.variable}`}>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `
              var isBot = /bot|crawl|spider|slurp|Google-InspectionTool|Lighthouse/i.test(navigator.userAgent);
              // Back from Google, Facebook or an e-mail link: the session is in this
              // address's #part, read by this page (lib/auth_return.ts); sent on, it would be lost
              var authReturn = /${AUTH_RETURN.source}/.test(location.hash);
              // Phones go to the web app, those who came from a search result too: to the
              // same track, reciter or search they chose, so what they find is what the
              // search engine showed them (search engines themselves still read this page)
              if (!isBot && !authReturn && (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) || window.innerWidth <= 768)) {
                // Carry shared links over: the app opens that track / reciter / search
                var app = 'https://zafirai121.github.io/sawt-alahzan-app/';
                var q = new URLSearchParams(location.search), id = q.get('id'), p = location.pathname;
                if (id && /^\\d+$/.test(id) && p.indexOf('/track') === 0) app += '?track=' + id;
                else if (id && /^\\d+$/.test(id) && p.indexOf('/reciter') === 0) app += '?reciter=' + id;
                else if (p.indexOf('/search') === 0 && q.get('q')) app += '?q=' + encodeURIComponent(q.get('q'));
                window.location.replace(app);
              }
            `,
          }}
        />
        <script dangerouslySetInnerHTML={{ __html: COVER_FALLBACK_SCRIPT }} />
        {/* The browser's offer to install the site comes once, often before the
            top bar is drawn: kept here for its «تثبيت التطبيق» */}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              window.addEventListener('beforeinstallprompt', function (e) {
                e.preventDefault();
                window.__installPrompt = e;
                window.dispatchEvent(new Event('install-ready'));
              });
            `,
          }}
        />
      </head>
      <body>
        <ClientLayout>
          {children}
        </ClientLayout>
      </body>
    </html>
  );
}
