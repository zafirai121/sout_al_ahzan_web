// A track saved to the device: fetched and saved under its own name and
// extension; when the bucket doesn't allow the fetch (CORS), opened in a new
// tab to save from there. (tests: scripts/site/player_rules.test.mjs)
export type DownloadResult = 'SUCCESS' | 'CORS_FALLBACK' | 'ERROR';

// What /api/upload stores, and the older files' kinds
const AUDIO_EXTS = ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac'];

/** "<name>.<the file's own extension>" (mp3 when the address doesn't say), with no characters a file name can't hold. */
export function downloadName(name: string, audioUrl: string): string {
  let ext = 'mp3';
  try {
    const found = /\.([a-z0-9]{2,5})$/i.exec(new URL(audioUrl).pathname)?.[1]?.toLowerCase();
    if (found && AUDIO_EXTS.includes(found)) ext = found;
  } catch {
    // not an address: the usual extension
  }
  const base = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim() || 'track';
  return base.toLowerCase().endsWith(`.${ext}`) ? base : `${base}.${ext}`;
}

/**
 * The address asked again, past the browser's cache: the player read the
 * file without CORS, and a cached copy of that answer fails a CORS fetch.
 * Added to the address's own query when it has one.
 */
export function withCacheBuster(audioUrl: string, t: number): string {
  const [address] = audioUrl.split('#');
  return `${address}${address.includes('?') ? '&' : '?'}t=${t}`;
}

/** What the page says after a download (the player's and the track page's alike). */
export const downloadSaid = (result: DownloadResult): string =>
  result === 'SUCCESS' ? 'نُزّل المقطع'
    : result === 'CORS_FALLBACK' ? 'فُتح المقطع في نافذة جديدة لتنزيله منها'
    : 'تعذّر تنزيل المقطع، حاول مجدداً';

export const downloadTrack = async (audioUrl: string, fileName: string): Promise<DownloadResult> => {
  try {
    const response = await fetch(withCacheBuster(audioUrl, Date.now()));

    if (!response.ok) {
      throw new Error(`Failed to fetch file: ${response.statusText}`);
    }

    const blob = await response.blob();
    const blobUrl = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = downloadName(fileName, audioUrl);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    // Let go a while after: some browsers still read it after click() returns
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    return 'SUCCESS';
  } catch (error) {
    console.warn('Download failed via blob (CORS issue), falling back to window.open:', error);
    // Fallback: If CORS blocks the fetch, we open in a new tab; a blocked
    // window (no tap behind it any more) is said as a failure, not as opened
    const opened = window.open(audioUrl, '_blank');
    return opened ? 'CORS_FALLBACK' : 'ERROR';
  }
};
