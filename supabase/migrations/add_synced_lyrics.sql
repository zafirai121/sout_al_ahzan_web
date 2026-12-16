-- Synced lyrics: the reciter's words, each line with the second it starts at,
-- written by Gemini (functions/api/lyrics.js on request, scripts/batch_lyrics.py
-- ahead of time for the most heard tracks).
--
-- Why a new column and not `lyrics`: `lyrics` is already text that the Android
-- app, the web app, the track page and its search description all read as
-- text, and that an uploader may edit (functions/api/update-track.js). Turning
-- it into JSON would break all of them. The synced lines go in
-- `synced_lyrics`; when `lyrics` is empty it is filled with the same lines as
-- plain text, so those readers get the words too.
--
--   synced_lyrics      [{"time": 12.5, "text": "..."}, ...]  (seconds, in order)
--   lyrics_status      none | processing | done | failed
--                      processing locks a track while one request writes it,
--                      so the same track is never sent to Gemini twice at once
--   lyrics_updated_at  when the status last changed: a lock older than 15
--                      minutes (a request that died half way) may be taken again
--
-- Run once in the Supabase SQL editor. All in one transaction: if any line
-- fails, nothing changes. Adding columns with a constant default does not
-- rewrite the table.

begin;

alter table public.audio_library
  add column if not exists synced_lyrics jsonb default null,
  add column if not exists lyrics_status text not null default 'none',
  add column if not exists lyrics_updated_at timestamptz;

alter table public.audio_library drop constraint if exists audio_library_lyrics_status_check;
alter table public.audio_library
  add constraint audio_library_lyrics_status_check
  check (lyrics_status in ('none', 'processing', 'done', 'failed'));

alter table public.audio_library drop constraint if exists audio_library_synced_lyrics_is_array;
alter table public.audio_library
  add constraint audio_library_synced_lyrics_is_array
  check (synced_lyrics is null or jsonb_typeof(synced_lyrics) = 'array');

-- The batch script asks for "the most heard tracks with no lyrics yet":
-- one index answers it in that order
create index if not exists audio_library_lyrics_status_listens_idx
  on public.audio_library (lyrics_status, listen_count desc nulls last);

commit;

-- To undo:
-- begin;
-- drop index if exists public.audio_library_lyrics_status_listens_idx;
-- alter table public.audio_library
--   drop constraint if exists audio_library_synced_lyrics_is_array,
--   drop constraint if exists audio_library_lyrics_status_check,
--   drop column if exists lyrics_updated_at,
--   drop column if exists lyrics_status,
--   drop column if exists synced_lyrics;
-- commit;
