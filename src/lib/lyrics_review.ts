// The admin's review of the words listeners sent (/admin/lyrics), through
// /api/lyrics-review (functions/api/lyrics-review.js), which checks again
// that the caller is the admin.

export type PendingLyrics = {
  id: number;
  trackId: number;
  title: string;
  reciter: string;
  /** The track's words now ('' when it has none) */
  currentLyrics: string;
  /** The words sent */
  lyricsText: string;
  sourceUrl: string | null;
  createdAt: string;
};

export type ReviewList = { ok: true; items: PendingLyrics[] } | { ok: false; error: 'admin-only' | 'unavailable' };

/** The sendings waiting, the oldest first */
export async function readPending(accessToken: string): Promise<ReviewList> {
  try {
    const res = await fetch('/api/lyrics-review', { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' });
    if (res.status === 401 || res.status === 403) return { ok: false, error: 'admin-only' };
    const body = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(body?.items)) return { ok: false, error: 'unavailable' };
    return { ok: true, items: body.items };
  } catch {
    return { ok: false, error: 'unavailable' };
  }
}

export type ReviewResult =
  | { ok: true; status: 'approved' | 'rejected' }
  | { ok: false; error: 'reviewed' | 'short' | 'long' | 'unavailable' };

/** Approves a sending (with the words as edited, when they were) or rejects it */
export async function reviewLyrics(accessToken: string, id: number, action: 'approve' | 'reject', editedText?: string): Promise<ReviewResult> {
  try {
    const res = await fetch('/api/lyrics-review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(editedText === undefined ? { id, action } : { id, action, editedText }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && (body.status === 'approved' || body.status === 'rejected')) return { ok: true, status: body.status };
    if (res.status === 409) return { ok: false, error: 'reviewed' };
    if (body.error === 'text too short') return { ok: false, error: 'short' };
    if (body.error === 'text too long') return { ok: false, error: 'long' };
    return { ok: false, error: 'unavailable' };
  } catch {
    return { ok: false, error: 'unavailable' };
  }
}
