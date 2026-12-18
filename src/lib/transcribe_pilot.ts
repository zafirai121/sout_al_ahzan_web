// The admin's side of phase 1 of searching by a line (/admin/transcribe),
// through /api/admin/transcribe-pilot (functions/api/admin/transcribe-pilot.js),
// which checks again that the caller is the admin. The answers are kept in
// this browser only: nothing is kept on the server.

export type PilotTrack = { id: number; title: string; reciter: string; seconds: number | null; lyrics?: string };
export type Library = { tracks: number; minutes: number };
export type PilotList =
  | { ok: true; tracks: PilotTrack[]; library: Library; models: string[] }
  | { ok: false; error: 'admin-only' | 'unavailable' };

export type Usage = { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; totalTokenCount?: number };
export type Heard = { lines: string[]; ms?: number; usage?: Usage | null };
export type HeardError = 'quota' | 'busy' | 'failed' | 'too long' | 'file' | 'admin-only' | 'unavailable';
export type HeardResult = { ok: true; heard: Heard } | { ok: false; error: HeardError; why?: string };

const ENDPOINT = '/api/admin/transcribe-pilot';

/** The tracks tried and the library's size */
export async function readPilot(accessToken: string): Promise<PilotList> {
  try {
    const res = await fetch(ENDPOINT, { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' });
    if (res.status === 401 || res.status === 403) return { ok: false, error: 'admin-only' };
    const body = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(body?.tracks) || !Array.isArray(body?.models)) return { ok: false, error: 'unavailable' };
    return { ok: true, tracks: body.tracks, library: body.library, models: body.models };
  } catch {
    return { ok: false, error: 'unavailable' };
  }
}

const ERRORS = new Set<HeardError>(['quota', 'busy', 'failed', 'too long', 'file']);

/** One track heard by [model]; the answer comes after a minute or two (empty lines until then) */
export async function hearTrack(accessToken: string, id: number, model: string, signal?: AbortSignal): Promise<HeardResult> {
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ id, model }),
      signal,
    });
    if (res.status === 401 || res.status === 403) return { ok: false, error: 'admin-only' };
    if (!res.ok) return { ok: false, error: 'unavailable' };
    const last = (await res.text()).split('\n').map((l) => l.trim()).filter(Boolean).pop();
    const body = last ? JSON.parse(last) : null;
    if (Array.isArray(body?.lines)) return { ok: true, heard: { lines: body.lines, ms: body.ms, usage: body.usage ?? null } };
    const error: HeardError = ERRORS.has(body?.error) ? body.error : 'unavailable';
    return { ok: false, error, why: typeof body?.why === 'string' ? body.why : undefined };
  } catch {
    return { ok: false, error: 'unavailable' };
  }
}

/** The answers kept in this browser: { [model]: { [trackId]: Heard } } */
export type Kept = Record<string, Record<string, Heard>>;
const KEY = 'transcribe-pilot-v1';

export function readKept(): Kept {
  try {
    const raw = localStorage.getItem(KEY);
    const kept = raw ? JSON.parse(raw) : {};
    return kept && typeof kept === 'object' ? kept : {};
  } catch {
    return {};
  }
}

export function writeKept(kept: Kept) {
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // A private window or a full store: the answers stay on the page until it is closed
  }
}

export function clearKept() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing kept
  }
}

// The numbers, worked out here from the answers kept (cloudflare/transcribe_pilot.js)
export { measureModel, trackFound, SHORT_QUERY_WORDS, FOUND_AT } from '../../cloudflare/transcribe_pilot.js';
