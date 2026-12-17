-- Lines timed by hand in the studio (/studio): the admin listens to the
-- track and taps each line as it starts (functions/api/lyrics-timing.js).
-- Runs after add_pending_lyrics_and_sync_mode.sql (which stays).
--
--   audio_library.lyrics_sync_source
--     aligned_from_text  Gemini timed the words a person wrote
--     transcribed        Gemini wrote the words from the audio (no longer done)
--     manual             the admin timed the words by hand: Gemini does not
--                        time them again (functions/api/lyrics.js gives the
--                        track as it is; scripts/batch_lyrics.py leaves it),
--                        unless the admin asks for it by name (forceResync)
--     null               not timed yet
--
-- Run once in the Supabase SQL editor, BEFORE the site with the studio is
-- published. One transaction: if a line fails, nothing changes. No row is
-- changed; only the values the column may hold.

begin;

alter table public.audio_library drop constraint if exists audio_library_lyrics_sync_source_check;
alter table public.audio_library
  add constraint audio_library_lyrics_sync_source_check
  check (lyrics_sync_source is null or lyrics_sync_source in ('aligned_from_text', 'transcribed', 'manual'));

commit;

-- To undo (only once no track is timed by hand: the old rule refuses 'manual'):
-- begin;
-- alter table public.audio_library drop constraint if exists audio_library_lyrics_sync_source_check;
-- alter table public.audio_library
--   add constraint audio_library_lyrics_sync_source_check
--   check (lyrics_sync_source is null or lyrics_sync_source in ('aligned_from_text', 'transcribed'));
-- commit;
