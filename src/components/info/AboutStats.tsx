"use client";

// «من نحن»'s numbers: as counted when the site was built, then as the library
// has them today, read in the visitor's browser (W5: the built ones went stale,
// and said fewer tracks than one category page alone).
import React, { useEffect, useState } from 'react';
import { librarySize, LibrarySize } from '@/lib/library_size';
import { formatNumber, nounAfter, RECITERS, SECTIONS, TRACKS } from '@/utils/plural';

export default function AboutStats({ built }: { built: LibrarySize }) {
  const [size, setSize] = useState(built);
  useEffect(() => {
    let live = true;
    librarySize().then(now => { if (live && now.tracks > 0) setSize(now); });
    return () => { live = false; };
  }, []);
  const { tracks, reciters, sections } = size;
  if (tracks <= 0) return null;
  return (
    <div className="info-stats">
      <div className="info-stat"><span className="info-stat-number">{formatNumber(tracks)}</span><span className="info-stat-label">{nounAfter(tracks, TRACKS)} في المكتبة</span></div>
      <div className="info-stat"><span className="info-stat-number">{formatNumber(reciters)}</span><span className="info-stat-label">{nounAfter(reciters, RECITERS)} على المنصة</span></div>
      {sections > 0 ? <div className="info-stat"><span className="info-stat-number">{formatNumber(sections)}</span><span className="info-stat-label">{nounAfter(sections, SECTIONS)}، من القصائد إلى الزيارات</span></div> : null}
    </div>
  );
}
