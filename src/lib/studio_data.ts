// What the studio (/studio) reads and keeps: the reciters, a reciter's tracks
// (or those found by name), one track with its words and timed lines, read as
// the signed-in admin reads the library; the admin's timing, kept through
// /api/lyrics-timing (functions/api/lyrics-timing.js); and the tracks sent to
// Gemini to be timed in the background, through /api/lyrics-queue
// (functions/api/lyrics-queue.js). Both check again that the caller is the admin.
import { supabase } from '@/lib/supabase';
import { readableTitle } from '@/utils/data_mapper';
import type { LyricLine, LyricsSource } from '@/lib/synced_lyrics';

export type StudioReciter = { id: number; name: string; image: string | null };

export type StudioTrack = {
  id: number;
  title: string;
  reciter: string;
  reciterId: number | null;
  fileUrl: string;
  image: string | null;
  duration: string | null;
  /** Timed: and by whom (null: not timed, or its words changed since) */
  timed: LyricsSource | null;
};

export type StudioTrackFull = StudioTrack & { lyrics: string; lines: LyricLine[] };

// Not a reciter: the uploads nobody named
const NOT_A_RECITER = 'مجهول';
const PAGE = 1000;
const TRACK_COLUMNS = 'id,title,reciter_name,reciter_id,file_url,image_url,duration,lyrics_status,lyrics_sync_source';

type Row = Record<string, unknown>;

const asSource = (row: Row): LyricsSource | null => {
  const source = row.lyrics_sync_source;
  if (row.lyrics_status !== 'done') return null;
  return source === 'manual' || source === 'aligned_from_text' || source === 'transcribed' ? source : 'aligned_from_text';
};

const trackOf = (row: Row): StudioTrack => ({
  id: Number(row.id),
  title: typeof row.title === 'string' && row.title ? readableTitle(row.title) : 'بدون عنوان',
  reciter: typeof row.reciter_name === 'string' ? row.reciter_name : '',
  reciterId: typeof row.reciter_id === 'number' ? row.reciter_id : row.reciter_id ? Number(row.reciter_id) : null,
  fileUrl: typeof row.file_url === 'string' ? row.file_url : '',
  image: typeof row.image_url === 'string' && row.image_url ? row.image_url : null,
  duration: typeof row.duration === 'string' ? row.duration : null,
  timed: asSource(row),
});

/** Every page of a query of up to a thousand rows each */
async function allPages(page: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: unknown }>): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
}

/** The reciters, by name */
export async function readReciters(): Promise<StudioReciter[]> {
  const rows = await allPages((from, to) =>
    supabase.from('reciters').select('id,name,image_url').neq('name', NOT_A_RECITER).order('name').range(from, to));
  return rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name ?? ''),
    image: typeof r.image_url === 'string' && r.image_url ? r.image_url : null,
  }));
}

/** A reciter's tracks, newest first (older uploads carry only the reciter's name) */
export async function readReciterTracks(reciter: StudioReciter): Promise<StudioTrack[]> {
  const byId = await allPages((from, to) =>
    supabase.from('audio_library').select(TRACK_COLUMNS).eq('reciter_id', reciter.id).order('id', { ascending: false }).range(from, to));
  if (byId.length) return byId.map(trackOf);
  const byName = await allPages((from, to) =>
    supabase.from('audio_library').select(TRACK_COLUMNS).ilike('reciter_name', `%${reciter.name}%`).order('id', { ascending: false }).range(from, to));
  return byName.map(trackOf);
}

/** Tracks whose title has [words] (the first 40) */
export async function findTracks(words: string): Promise<StudioTrack[]> {
  // % and _ would match anything in a LIKE pattern; commas and brackets end it
  const q = words.replace(/[%_,()*\\]/g, ' ').replace(/\s+/g, ' ').trim();
  if (q.length < 2) return [];
  const { data, error } = await supabase.from('audio_library').select(TRACK_COLUMNS).ilike('title', `%${q}%`)
    .order('listen_count', { ascending: false, nullsFirst: false }).limit(40);
  if (error) throw error;
  return (data ?? []).map(trackOf);
}

/** One track with its words and the lines timed for them; null when there is no such track */
export async function readStudioTrack(id: number): Promise<StudioTrackFull | null> {
  const { data, error } = await supabase.from('audio_library')
    .select(`${TRACK_COLUMNS},lyrics,synced_lyrics`).eq('id', id).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as Row;
  const lines = Array.isArray(row.synced_lyrics)
    ? (row.synced_lyrics as LyricLine[]).filter((l) => typeof l?.time === 'number' && typeof l?.text === 'string')
    : [];
  return { ...trackOf(row), lyrics: typeof row.lyrics === 'string' ? row.lyrics : '', lines: row.lyrics_status === 'done' ? lines : [] };
}

export type SaveError = 'sign-in' | 'admin-only' | 'short' | 'long' | 'lines' | 'not-found' | 'unavailable';
export type SaveResult = { ok: true; lines: LyricLine[] } | { ok: false; error: SaveError };

/** Keeps the admin's timing: the words and their lines in the order sung */
export async function saveTiming(accessToken: string, id: number, text: string, lines: LyricLine[]): Promise<SaveResult> {
  try {
    const res = await fetch('/api/lyrics-timing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ id, text, lines }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(body.lines)) return { ok: true, lines: body.lines };
    const error: SaveError =
      res.status === 401 ? 'sign-in'
        : res.status === 403 ? 'admin-only'
          : res.status === 404 ? 'not-found'
            : body.error === 'text too short' ? 'short'
              : body.error === 'text too long' ? 'long'
                : body.error === 'bad lines' ? 'lines'
                  : 'unavailable';
    return { ok: false, error };
  } catch {
    return { ok: false, error: 'unavailable' };
  }
}

/** What the admin is told when the timing could not be kept */
export const SAVE_SAID: Record<SaveError, string> = {
  'sign-in': 'انتهت جلسة الدخول. سجّل الدخول من جديد ثم احفظ.',
  'admin-only': 'الحفظ للمدير فقط.',
  short: 'النص قصير جداً. اكتب كلمات القصيدة كاملة.',
  long: 'النص أطول من المسموح (٢٠٬٠٠٠ حرف).',
  lines: 'في التوقيت خطأ: سطر ليس في النص، أو وقت بعد نهاية المقطع. راجعه ثم احفظ.',
  'not-found': 'لم نجد هذا المقطع.',
  unavailable: 'تعذّر الحفظ الآن. تحقق من الاتصال وحاول مجدداً؛ عملك محفوظ على هاتفك.',
};

// ─── Sent to Gemini, timed in the background ────────────────────────────────

/** waiting: not timed yet · done: timed, to be looked over · failed: not timed (why says why) */
export type QueueState = 'waiting' | 'done' | 'failed';
export type QueueWhy = 'failed' | 'busy' | 'too-long' | 'words' | 'file' | 'unavailable';
export type QueueEntry = { id: number; state: QueueState; at: string; why?: QueueWhy; lines?: number };

const STATES: QueueState[] = ['waiting', 'done', 'failed'];
const WHYS: QueueWhy[] = ['failed', 'busy', 'too-long', 'words', 'file', 'unavailable'];

/** The tracks sent to Gemini, the first sent first; null when they could not be read */
export async function readQueue(accessToken: string): Promise<QueueEntry[] | null> {
  try {
    const res = await fetch('/api/lyrics-queue', { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' });
    if (!res.ok) return null;
    const body = await res.json().catch(() => null);
    if (!Array.isArray(body?.tracks)) return null;
    return (body.tracks as Row[])
      .filter((t) => /^\d+$/.test(String(t.id)) && STATES.includes(t.state as QueueState))
      .map((t) => {
        const entry: QueueEntry = { id: Number(t.id), state: t.state as QueueState, at: String(t.at ?? '') };
        if (t.state === 'failed') entry.why = WHYS.includes(t.error as QueueWhy) ? (t.error as QueueWhy) : 'unavailable';
        if (typeof t.lines === 'number') entry.lines = t.lines;
        return entry;
      });
  } catch {
    return null;
  }
}

export type QueueError = 'sign-in' | 'admin-only' | 'short' | 'long' | 'not-found' | 'too-long' | 'unavailable';
export type QueueResult = { ok: true; at: string } | { ok: false; error: QueueError };

/** Sends track [id] to Gemini with these words (they become its words when new) */
export async function queueTrack(accessToken: string, id: number, text: string): Promise<QueueResult> {
  try {
    const res = await fetch('/api/lyrics-queue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ id, text }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.status === 'queued') return { ok: true, at: String(body.at ?? '') };
    const error: QueueError =
      res.status === 401 ? 'sign-in'
        : res.status === 403 ? 'admin-only'
          : res.status === 404 ? 'not-found'
            : res.status === 413 ? 'too-long'
              : body.error === 'text too short' ? 'short'
                : body.error === 'text too long' ? 'long'
                  : 'unavailable';
    return { ok: false, error };
  } catch {
    return { ok: false, error: 'unavailable' };
  }
}

/** Takes track [id] off the list (looked over, or sent by mistake); false when it could not be */
export async function unqueue(accessToken: string, id: number): Promise<boolean> {
  try {
    const res = await fetch(`/api/lyrics-queue?id=${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } });
    return res.ok;
  } catch {
    return false;
  }
}

/** These tracks, a hundred at a time (those sent to Gemini, for their titles and covers) */
export async function readTracks(ids: number[]): Promise<StudioTrack[]> {
  const tracks: StudioTrack[] = [];
  for (let from = 0; from < ids.length; from += 100) {
    const { data, error } = await supabase.from('audio_library').select(TRACK_COLUMNS).in('id', ids.slice(from, from + 100));
    if (error) throw error;
    tracks.push(...((data ?? []) as Row[]).map(trackOf));
  }
  return tracks;
}

/** What the admin is told when a track could not be sent */
export const QUEUE_SAID: Record<QueueError, string> = {
  'sign-in': 'انتهت جلسة الدخول. سجّل الدخول من جديد ثم أرسل.',
  'admin-only': 'الإرسال إلى Gemini للمدير فقط.',
  short: 'النص قصير جداً. اكتب كلمات القصيدة كاملة.',
  long: 'النص أطول من المسموح (٢٠٬٠٠٠ حرف).',
  'not-found': 'لم نجد هذا المقطع.',
  'too-long': 'هذا المقطع أطول من ساعة، ولا يوقّته Gemini. وقّته يدوياً.',
  unavailable: 'تعذّر الإرسال الآن. تحقق من الاتصال وحاول مجدداً.',
};

/** Why Gemini did not time a track it was sent */
export const QUEUE_WHY: Record<QueueWhy, string> = {
  failed: 'لم يستطع Gemini توقيت هذه الكلمات على صوت المقطع. تأكد أنها كلمات هذا المقطع نفسه، أو وقّته يدوياً.',
  busy: 'كان Gemini مشغولاً في كل المحاولات. أعد الإرسال لاحقاً.',
  'too-long': 'هذا المقطع أطول من ساعة، ولا يوقّته Gemini. وقّته يدوياً.',
  words: 'لا كلمات لهذا المقطع. أضف الكلمات ثم أعد الإرسال.',
  file: 'تعذّر على Gemini فتح ملف هذا المقطع. وقّته يدوياً.',
  unavailable: 'تعذّر توقيته. أعد الإرسال لاحقاً.',
};
