"use client";

import React, { useEffect } from "react";
import { PlayerProvider } from "@/context/PlayerContext";
import { PlaylistProvider } from "@/context/PlaylistContext";
import PlayerBar from "@/components/PlayerBar";
import TopBar from "@/components/TopBar";
import SideBar from "@/components/SideBar";
import ContextBar from "@/components/ContextBar";
import SyncedLyrics from "@/components/SyncedLyrics";
import MobileBottomNav from "@/components/MobileBottomNav";
import Footer from "@/components/Footer";

import { usePathname } from 'next/navigation';
import { AuthProvider } from '@/context/AuthContext';
import { restoreSizes, startResizing } from '@/utils/resizer';
import { usePlayer } from '@/context/PlayerContext';

function ContextBarWrapper() {
  const { contextView, currentTrack, toggleNowPlaying, toggleQueue } = usePlayer();
  const initializedRef = React.useRef(false);

  // At <= 1200px (e.g. phone desktop mode at ~980px or medium windows), keep
  // the left context panel hidden by default while allowing the user to open it
  // on demand as an overlay drawer from the player bar.
  useEffect(() => {
    const mql = window.matchMedia('(max-width: 1200px)');
    if (!initializedRef.current) {
      initializedRef.current = true;
      if (mql.matches && contextView === 'now-playing') {
        toggleNowPlaying();
      }
    }
    const onChange = (ev: MediaQueryListEvent) => {
      if (ev.matches && contextView === 'now-playing') {
        toggleNowPlaying();
      }
    };
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [contextView, toggleNowPlaying]);

  // Nothing playing: give the space back to the main content
  if (!contextView || !currentTrack) return null;

  const closeOverlay = () => {
    if (contextView === 'queue') toggleQueue();
    toggleNowPlaying();
  };

  return (
    <>
      <div className="context-overlay-backdrop" onClick={closeOverlay} aria-hidden="true" />
      <div className="resizer" onMouseDown={(e) => startResizing(e, 'left')} title="تغيير حجم القائمة" />
      <ContextBar />
    </>
  );
}

// The synced lyrics over the page, for whatever plays, while they are open
function LyricsWrapper() {
  const { lyricsOpen, currentTrack, toggleLyrics, seekTo, setPlaying } = usePlayer();
  if (!lyricsOpen || !currentTrack) return null;
  return (
    <SyncedLyrics
      key={currentTrack.id}
      track={currentTrack}
      onSeek={(time) => {
        seekTo(time);
        setPlaying(true);
      }}
      onClose={toggleLyrics}
    />
  );
}

export default function ClientLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isAuthPage = pathname.startsWith('/auth');

  useEffect(restoreSizes, []);

  // Once the page has loaded: by the time this runs it often has, and waiting
  // for a load that already happened left the worker (and the install) out
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const register = () => {
      navigator.serviceWorker.register('/sw.js').catch((err) => {
        console.warn('Service Worker registration failed:', err);
      });
    };
    if (document.readyState === 'complete') register();
    else {
      window.addEventListener('load', register, { once: true });
      return () => window.removeEventListener('load', register);
    }
  }, []);

  // A cover that fails to load: see COVER_FALLBACK_SCRIPT (in the layout's <head>)

  if (isAuthPage) {
    return <>{children}</>;
  }

  // The studio (/studio) is an app of its own, installed apart: none of the
  // site's bars or player, only who is signed in
  if (pathname.startsWith('/studio')) {
    return <AuthProvider>{children}</AuthProvider>;
  }

  return (
    <AuthProvider>
      <PlaylistProvider>
        <PlayerProvider>
          <div className="app-container">
            <TopBar />
            <div className="main-wrapper">
              <SideBar />
              <div className="resizer" onMouseDown={(e) => startResizing(e, 'right')} title="تغيير حجم القائمة" />
              <div className="main-stage">
                <main className="main-content">
                  {children}
                  <Footer />
                </main>
                <LyricsWrapper />
              </div>
              <ContextBarWrapper />
            </div>
            <PlayerBar />
            
            {/* Mobile Bottom Navigation (Visible only on mobile via CSS) */}
            <MobileBottomNav />
          </div>
        </PlayerProvider>
      </PlaylistProvider>
    </AuthProvider>
  );
}
