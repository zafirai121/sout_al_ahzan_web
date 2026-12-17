-- Lyrics sent in by listeners, waiting for the admin, and where a track's
-- timed lines came from. Runs after add_synced_lyrics.sql (which stays).
--
--   audio_library.lyrics_sync_source
--     aligned_from_text  Gemini was given the words a person wrote (`lyrics`)
--                        and said only when each line is sung: every word
--                        shown is a person's (functions/api/lyrics.js,
--                        scripts/batch_lyrics.py)
--     transcribed        Gemini wrote the words from the audio. No longer done
--                        (it made up whole lines over chest-beating and Iraqi
--                        dialect); kept for the tracks timed that way before
--     null               not timed yet
--
--   pending_lyrics       words a signed-in listener sent for a track
--                        (functions/api/lyrics-submit.js), until the admin
--                        approves or rejects them (functions/api/lyrics-review.js);
--                        an approved text becomes the track's `lyrics` and is
--                        timed again from it
--
-- Who may do what (Row Level Security): a signed-in account (not a guest)
-- adds its own, ten a day at most, and reads only its own; the admin
-- (app_metadata.role = 'admin', which only the server can set) reads,
-- changes and deletes all of them. The site's functions act as the service
-- role, which these rules do not limit.
--
-- Run once in the Supabase SQL editor, BEFORE the site that reads the new
-- column is published. All in one transaction: if any line fails, nothing
-- changes. Adding a column with no default does not rewrite the table.

begin;

-- ─── Where the timed lines came from ──────────────────────────────────────
alter table public.audio_library
  add column if not exists lyrics_sync_source text default null;

alter table public.audio_library drop constraint if exists audio_library_lyrics_sync_source_check;
alter table public.audio_library
  add constraint audio_library_lyrics_sync_source_check
  check (lyrics_sync_source is null or lyrics_sync_source in ('aligned_from_text', 'transcribed'));

-- The two tracks whose words Gemini wrote from the audio before that stopped
update public.audio_library
   set lyrics_sync_source = 'transcribed'
 where id in (28345, 28941) and lyrics_status = 'done' and lyrics_sync_source is null;
-- Any other track timed since: from the words a person wrote
update public.audio_library
   set lyrics_sync_source = 'aligned_from_text'
 where lyrics_status = 'done' and lyrics_sync_source is null and id not in (28345, 28941);

-- ─── Lyrics waiting for the admin ─────────────────────────────────────────
create table if not exists public.pending_lyrics (
  id           bigint generated always as identity primary key,
  track_id     bigint      not null references public.audio_library (id) on delete cascade,
  submitted_by uuid        not null references auth.users (id) on delete cascade,
  lyrics_text  text        not null,
  source_url   text        default null,
  status       text        not null default 'pending',
  created_at   timestamptz not null default now(),
  reviewed_at  timestamptz default null,
  reviewed_by  uuid        default null references auth.users (id) on delete set null,
  constraint pending_lyrics_status_check check (status in ('pending', 'approved', 'rejected')),
  -- The same bounds lyrics-submit.js checks (cloudflare/lyrics_submit.js)
  constraint pending_lyrics_text_length check (char_length(lyrics_text) between 10 and 20000),
  constraint pending_lyrics_source_url_check
    check (source_url is null or (source_url ~* '^https?://[^[:space:]]+$' and char_length(source_url) <= 1000))
);

-- The admin's list: the oldest waiting first; and a track's own
create index if not exists pending_lyrics_status_created_idx on public.pending_lyrics (status, created_at);
create index if not exists pending_lyrics_track_idx on public.pending_lyrics (track_id);
-- An account's sendings of the last day (the daily limit)
create index if not exists pending_lyrics_submitter_created_idx on public.pending_lyrics (submitted_by, created_at);

alter table public.pending_lyrics enable row level security;

-- Guests (anonymous sessions) and visitors who are not signed in: nothing
revoke all on public.pending_lyrics from anon;
grant select, insert on public.pending_lyrics to authenticated;
grant update, delete on public.pending_lyrics to authenticated; -- the admin only (policies below)

drop policy if exists pending_lyrics_insert_own on public.pending_lyrics;
create policy pending_lyrics_insert_own on public.pending_lyrics
  for insert to authenticated
  with check (
    submitted_by = auth.uid()
    and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
    and status = 'pending' and reviewed_at is null and reviewed_by is null
    -- Ten a day per account, as lyrics-submit.js allows
    and (select count(*) from public.pending_lyrics p
          where p.submitted_by = auth.uid() and p.created_at > now() - interval '1 day') < 10
  );

drop policy if exists pending_lyrics_select_own on public.pending_lyrics;
create policy pending_lyrics_select_own on public.pending_lyrics
  for select to authenticated
  using (submitted_by = auth.uid());

drop policy if exists pending_lyrics_admin_select on public.pending_lyrics;
create policy pending_lyrics_admin_select on public.pending_lyrics
  for select to authenticated
  using (coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'admin');

drop policy if exists pending_lyrics_admin_update on public.pending_lyrics;
create policy pending_lyrics_admin_update on public.pending_lyrics
  for update to authenticated
  using (coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'admin')
  with check (coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'admin');

drop policy if exists pending_lyrics_admin_delete on public.pending_lyrics;
create policy pending_lyrics_admin_delete on public.pending_lyrics
  for delete to authenticated
  using (coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'admin');

commit;

-- To undo:
-- begin;
-- drop table if exists public.pending_lyrics;
-- alter table public.audio_library
--   drop constraint if exists audio_library_lyrics_sync_source_check,
--   drop column if exists lyrics_sync_source;
-- commit;
