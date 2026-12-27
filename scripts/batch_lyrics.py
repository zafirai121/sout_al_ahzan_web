#!/usr/bin/env python3
"""Synced lyrics ahead of time for the most heard tracks.

Takes the most listened public tracks whose words someone has written (their
`lyrics`) and that are not timed yet (lyrics_status = 'none'), has Gemini say
when each written line is sung, and keeps the result in Supabase: the same
columns, the same rules and the same words to Gemini as the site's
/api/lyrics (functions/api/lyrics.js, cloudflare/lyrics.js), so a listener
later gets them at once. Gemini answers with line numbers and times only: the
words kept are always the ones written (lyrics_sync_source = 'aligned_from_text'),
and `lyrics` is never changed. A track with none written is never sent: its
words are not written from the audio (that made up whole lines over
chest-beating and Iraqi dialect).

Tracks already timed are passed over; with --force they are timed again from
the words written now (if that fails, the lines timed before stay). Lines the
admin timed by hand in the studio (/studio) are never timed again here.

Run from a computer, never from the site:

    pip install -r scripts/requirements.txt
    export SUPABASE_URL=https://<project>.supabase.co
    export SUPABASE_SERVICE_ROLE_KEY=...      # Supabase > Settings > API (secret)
    export GEMINI_API_KEY=...                 # Google AI Studio
    python scripts/batch_lyrics.py            # the 500 most heard
    python scripts/batch_lyrics.py --limit 20 --dry-run
    python scripts/batch_lyrics.py --force --limit 50   # time the timed ones again too

Keeps within Gemini's free quota: 6 seconds between tracks, and on 429
(too many requests) or 503 (busy) it waits 60 seconds and asks again.
GEMINI_MODEL and GEMINI_THINKING may be set as for the site. Each track is locked
('processing') while it is timed, so the site never times the same one at
the same time; a track it can't finish is given back ('none') or marked
'failed' when Gemini refuses it or hears none of its lines. Keys are never printed.
(tests: scripts/test_batch_lyrics.py)
"""

import argparse
import json
import math
import mimetypes
import os
import re
import sys
import tempfile
import time
from datetime import datetime, timezone
from urllib.parse import unquote, urlparse

import requests
from google import genai
from google.genai import errors, types

# gemini-2.5-flash is no longer offered to new keys; 3.5 Flash heard them best
DEFAULT_MODEL = "gemini-3.5-flash"
# lyrics_sync_source of lines the admin timed by hand (cloudflare/lyrics.js MANUAL)
MANUAL = "manual"
DELAY_SECONDS = 6
RATE_LIMIT_WAIT = 60
MAX_TRIES = 5
MAX_LINES = 1500
MAX_UNITS = 600
MAX_UNIT_LENGTH = 300
CUT_LENGTH = 120

# Where a written poem breaks into the lines sung one at a time: the same
# pattern as UNIT_BREAKS in cloudflare/lyrics.js (a test checks they match)
UNIT_BREAKS = r"\r\n|\r|\n|\t| {3,}|\s*\*+\s*"

# The same text as PROMPT in cloudflare/lyrics.js (a test checks they match);
# the numbered lines follow it
PROMPT = """You are timing the lyrics of an Arabic Shia elegy (latmiya, qasida or nai) sung or recited by a reciter (radood).
After these rules come the poem's lines exactly as a person wrote them, one per row, each after its number. Listen to the audio and say when the reciter starts singing each line.

Rules:
- Answer with line numbers and times only. Never write, correct or add words.
- Give a line each time it is sung: when a line or a chorus is sung again, give its number again at the time it is sung again.
- "time" is when the reciter starts that line, as MM:SS from the start of the audio (H:MM:SS after the first hour). Times only grow.
- Lines the reciter does not sing are left out. Music, chest-beating (latm), the crowd's chants and applause are not lines.
- If none of the lines is sung, return an empty array.

The lines:"""

RESPONSE_SCHEMA = {
    "type": "ARRAY",
    "items": {
        "type": "OBJECT",
        "properties": {
            "time": {"type": "STRING", "description": "When the reciter starts this line, MM:SS (H:MM:SS after an hour)"},
            "line": {"type": "INTEGER", "description": "The line's number in the list given"},
        },
        "required": ["time", "line"],
        "property_ordering": ["time", "line"],
    },
}

# Gemini's own reasons to stop; asking again changes none of them
REFUSED = {"SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "LANGUAGE", "OTHER", "MAX_TOKENS"}
# Errors that are no track's fault (MAY_PASS in cloudflare/lyrics.js): the key, the credit, the model, the quota
MAY_PASS = {401, 402, 403, 404, 429}
AUDIO_TYPES = {"mp3": "audio/mpeg", "m4a": "audio/mp4", "aac": "audio/aac", "opus": "audio/opus", "ogg": "audio/ogg", "wav": "audio/wav", "flac": "audio/flac"}
ARABIC_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789")


class Refused(Exception):
    """Gemini read it and won't (or heard none of its lines): the track is marked failed."""


def lyric_units(text):
    """The lines of a written poem, as lyricUnits in cloudflare/lyrics.js makes them."""
    if not isinstance(text, str):
        return []
    units = []
    for piece in re.split(UNIT_BREAKS, text):
        unit = " ".join((piece or "").split())
        if not any(ch.isalnum() for ch in unit):
            continue
        if len(unit) <= MAX_UNIT_LENGTH:
            units.append(unit)
        else:
            part = ""
            for word in unit.split(" "):
                if part and len(part) + 1 + len(word) > CUT_LENGTH:
                    units.append(part)
                    part = word
                else:
                    part = f"{part} {word}" if part else word
            if part:
                units.append(part)
        if len(units) >= MAX_UNITS:
            return units[:MAX_UNITS]
    return units


def text_key(units):
    """The same mark of the written lines as textKey in cloudflare/lyrics.js."""
    h = 0x811C9DC5
    for ch in "\n".join(units):
        h = ((h ^ ord(ch)) * 0x01000193) & 0xFFFFFFFF
    return f"{h:08x}"


def prompt_for(units):
    return PROMPT + "\n" + "\n".join(f"{i}. {unit}" for i, unit in enumerate(units, 1))


def parse_clock(value):
    """Seconds from "MM:SS", "M:SS.s", "H:MM:SS" or a number; None otherwise (as cloudflare/lyrics.js)."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value) if value >= 0 else None
    if not isinstance(value, str):
        return None
    s = value.strip().translate(ARABIC_DIGITS)
    if re.fullmatch(r"\d+(\.\d+)?", s):
        return float(s)
    m = re.fullmatch(r"(?:(\d+):)?(\d{1,3}):(\d{1,2}(?:\.\d+)?)", s)
    if not m:
        return None
    h, mm, ss = m.groups()
    if float(ss) >= 60 or (h is not None and int(mm) >= 60):
        return None
    return int(h or 0) * 3600 + int(mm) * 60 + float(ss)


def clean_lines(raw, units, duration=None):
    """Numbers turned into the written lines they name (the same rules as cleanLines in cloudflare/lyrics.js)."""
    if not isinstance(raw, list):
        return []
    lines, seen = [], set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        t = parse_clock(item.get("time"))
        n = item.get("line")
        if isinstance(n, str) and re.fullmatch(r"\d+", n.strip()):
            n = int(n)
        if isinstance(n, float) and n.is_integer():
            n = int(n)
        if t is None or isinstance(n, bool) or not isinstance(n, int) or not 1 <= n <= len(units):
            continue
        if duration and t > duration + 2:
            continue
        # To a tenth, rounded half up as Math.round does (Python's round() would not)
        at = math.floor(t * 10 + 0.5) / 10
        if (at, n) in seen:
            continue
        seen.add((at, n))
        lines.append({"time": at, "text": units[n - 1]})
    lines.sort(key=lambda line: line["time"])
    return lines[:MAX_LINES]


def failure_mark(units):
    """What synced_lyrics holds for words Gemini failed on, as failureMark in
    cloudflare/lyrics.js: a list, as the database takes nothing else there."""
    return [{"failed": text_key(units)}]


class Supabase:
    def __init__(self, url, key):
        self.base = url.rstrip("/") + "/rest/v1/"
        self.session = requests.Session()
        self.session.headers.update({
            "apikey": key,
            "authorization": f"Bearer {key}",
            "content-type": "application/json",
            "prefer": "return=representation",
        })

    def get(self, path):
        res = self.session.get(self.base + path, timeout=60)
        res.raise_for_status()
        return res.json()

    def patch(self, path, fields):
        res = self.session.patch(self.base + path, data=json.dumps(fields, ensure_ascii=False).encode(), timeout=60)
        res.raise_for_status()
        return res.json()


def timed_lines_ok(lines, units, duration=None):
    """As timedLinesOk in cloudflare/lyrics.js: at least one line, each a line
    written, times from 0 to the end of the track (2 seconds over allowed) that
    never go back."""
    written = set(units)
    if not lines:
        return False
    last = 0
    for line in lines:
        time_ = line.get("time")
        if line.get("text") not in written or not isinstance(time_, (int, float)) or not math.isfinite(time_) or time_ < last:
            return False
        if duration and time_ > duration + 2:
            return False
        last = time_
    return True


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def audio_url(file_url, supabase_url):
    """The track's file, only from our own storage."""
    if not isinstance(file_url, str):
        return None
    if file_url.startswith("https://soutalahzan.com/") or file_url.startswith(supabase_url.rstrip("/") + "/storage/v1/object/public/"):
        return file_url
    return None


def mime_of(url, stored):
    stored = (stored or "").split(";")[0].strip().lower()
    if re.fullmatch(r"audio/[a-z0-9.+-]+", stored):
        return stored
    ext = unquote(urlparse(url).path).rsplit(".", 1)[-1].lower()
    return AUDIO_TYPES.get(ext) or mimetypes.guess_type(url)[0] or "audio/mpeg"


def download(url, folder):
    with requests.get(url, stream=True, timeout=120) as res:
        res.raise_for_status()
        mime = mime_of(url, res.headers.get("content-type"))
        path = os.path.join(folder, "audio")
        with open(path, "wb") as out:
            for chunk in res.iter_content(1 << 20):
                out.write(chunk)
    return path, mime


def align(client, model, path, mime, name, units, thinking_level=""):
    """Gemini's numbers and times for one file and its written lines; its uploaded copy is deleted in every case."""
    uploaded = client.files.upload(file=path, config={"mime_type": mime, "display_name": name})
    try:
        for _ in range(30):
            state = getattr(uploaded.state, "name", str(uploaded.state))
            if state != "PROCESSING":
                break
            time.sleep(2)
            uploaded = client.files.get(name=uploaded.name)
        state = getattr(uploaded.state, "name", str(uploaded.state))
        if state == "FAILED":
            raise Refused("Gemini could not read the file")
        if state == "PROCESSING":
            raise RuntimeError("file still processing")

        config = {
            "temperature": 0,
            "max_output_tokens": 32768,
            "response_mime_type": "application/json",
            "response_schema": RESPONSE_SCHEMA,
        }
        # As cloudflare/lyrics.js: no thinking for 2.5 Flash; a level for 3.x only when one is set
        if model.startswith("gemini-2.5-flash"):
            config["thinking_config"] = {"thinking_budget": 0}
        elif model.startswith("gemini-3") and thinking_level in ("MINIMAL", "LOW", "MEDIUM", "HIGH"):
            config["thinking_config"] = {"thinking_level": thinking_level}
        response = client.models.generate_content(model=model, contents=[uploaded, prompt_for(units)], config=config)

        feedback = getattr(response, "prompt_feedback", None)
        if feedback is not None and getattr(feedback, "block_reason", None):
            raise Refused(f"refused: {feedback.block_reason}")
        candidates = response.candidates or []
        if not candidates:
            raise RuntimeError("no answer")
        reason = getattr(candidates[0].finish_reason, "name", str(candidates[0].finish_reason))
        if reason in REFUSED:
            raise Refused(f"stopped: {reason}")
        try:
            return json.loads(response.text or "")
        except ValueError:
            raise Refused("answer is not JSON")
    finally:
        try:
            client.files.delete(name=uploaded.name)
        except Exception:
            pass


def main():
    parser = argparse.ArgumentParser(description="Synced lyrics for the most heard tracks whose words are written")
    parser.add_argument("--limit", type=int, default=500, help="how many tracks (default 500)")
    parser.add_argument("--max-minutes", type=float, default=60, help="skip tracks longer than this (default 60)")
    parser.add_argument("--delay", type=float, default=DELAY_SECONDS, help="seconds between tracks (default 6)")
    parser.add_argument("--dry-run", action="store_true", help="list the tracks only; nothing is sent or saved")
    parser.add_argument("--force", action="store_true", help="time again the tracks already timed (from the words written now)")
    args = parser.parse_args()

    missing = [name for name in ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "GEMINI_API_KEY") if not os.environ.get(name)]
    if missing:
        sys.exit("Missing environment variables: " + ", ".join(missing))
    supabase_url = os.environ["SUPABASE_URL"]
    db = Supabase(supabase_url, os.environ["SUPABASE_SERVICE_ROLE_KEY"])
    model = os.environ.get("GEMINI_MODEL") or DEFAULT_MODEL
    thinking_level = (os.environ.get("GEMINI_THINKING") or "").upper()
    client = genai.Client(api_key=os.environ["GEMINI_API_KEY"])

    statuses = "in.(none,done)" if args.force else "eq.none"
    rows = db.get(
        "audio_library?select=id,title,file_url,duration,lyrics,lyrics_status,lyrics_sync_source"
        f"&lyrics_status={statuses}&status=eq.public&lyrics=not.is.null&lyrics=neq."
        # Lines the admin timed by hand in the studio stay as they are, --force or not
        f"&or=(lyrics_sync_source.is.null,lyrics_sync_source.neq.{MANUAL})"
        f"&order=listen_count.desc.nullslast,id.asc&limit={max(1, args.limit)}"
    )
    which = "not timed yet, or timed (--force)" if args.force else "not timed yet"
    print(f"{len(rows)} tracks with written words {which}, most heard first (model {model})")

    done = failed = skipped = 0
    for n, row in enumerate(rows, 1):
        track_id = row["id"]
        label = f"[{n}/{len(rows)}] #{track_id} {row.get('title') or ''}"
        duration = parse_clock(row.get("duration"))
        units = lyric_units((row.get("lyrics") or "").strip())
        if row.get("lyrics_sync_source") == MANUAL:
            print(f"{label}: skipped (timed by hand in the studio)")
            skipped += 1
            continue
        if not units:
            print(f"{label}: skipped (no words written)")
            skipped += 1
            continue
        url = audio_url(row.get("file_url"), supabase_url)
        if not url:
            print(f"{label}: skipped (file not on our storage)")
            skipped += 1
            continue
        if duration and duration > args.max_minutes * 60:
            print(f"{label}: skipped ({row.get('duration')} is longer than {args.max_minutes:g} minutes)")
            skipped += 1
            continue
        if args.dry_run:
            print(f"{label}: would be timed ({row.get('duration')}, {len(units)} lines)")
            continue

        # The lock: only if the site has not taken this track meanwhile
        was = row.get("lyrics_status") or "none"
        if not db.patch(f"audio_library?id=eq.{track_id}&lyrics_status=eq.{was}", {"lyrics_status": "processing", "lyrics_updated_at": now_iso()}):
            print(f"{label}: skipped (being timed by the site)")
            skipped += 1
            continue

        def release(fields):
            """Whether the database took it (its own words are not printed: only its number)."""
            # Timed again (--force) and not done: the lines timed before stay
            if was == "done" and fields.get("lyrics_status") != "done":
                fields = {"lyrics_status": "done"}
            try:
                db.patch(f"audio_library?id=eq.{track_id}&lyrics_status=eq.processing", {**fields, "lyrics_updated_at": now_iso()})
                return True
            except requests.RequestException as err:
                why = err.response.status_code if err.response is not None else type(err).__name__
                print(f"{label}: not saved as {fields['lyrics_status']} ({why})")
                return False

        def give_back(fields):
            # What the database won't take must not keep the track locked: once more, with its state alone
            return release(fields) or release({"lyrics_status": "none"})

        for attempt in range(1, MAX_TRIES + 1):
            try:
                with tempfile.TemporaryDirectory() as folder:
                    path, mime = download(url, folder)
                    raw = align(client, model, path, mime, f"track-{track_id}", units, thinking_level)
                lines = clean_lines(raw, units, duration)
                if not lines:
                    raise Refused("no line heard")
                if not timed_lines_ok(lines, units, duration):
                    raise Refused("lines out of order")
                if not release({"synced_lyrics": lines, "lyrics_status": "done", "lyrics_sync_source": "aligned_from_text"}):
                    raise RuntimeError("lines not saved")
                print(f"{label}: {len(lines)} lines timed")
                done += 1
                break
            except Refused as err:
                give_back({"lyrics_status": "failed", "synced_lyrics": failure_mark(units)})
                print(f"{label}: failed ({err})")
                failed += 1
                break
            except errors.APIError as err:
                # 429: too many requests; 503: Gemini busy (often, for a moment)
                if err.code in (429, 503) and attempt < MAX_TRIES:
                    print(f"{label}: Gemini {'says too many requests' if err.code == 429 else 'is busy'}; waiting {RATE_LIMIT_WAIT} s (try {attempt}/{MAX_TRIES})")
                    time.sleep(RATE_LIMIT_WAIT)
                    continue
                if isinstance(err, errors.ClientError) and err.code not in MAY_PASS:
                    give_back({"lyrics_status": "failed", "synced_lyrics": failure_mark(units)})
                    print(f"{label}: failed (Gemini {err.code})")
                    failed += 1
                else:
                    give_back({"lyrics_status": "none"})
                    print(f"{label}: left for later (Gemini {err.code})")
                    skipped += 1
                break
            except Exception as err:  # the network, the file, Supabase: left for another run
                give_back({"lyrics_status": "none"})
                print(f"{label}: left for later ({type(err).__name__})")
                skipped += 1
                break

        time.sleep(args.delay)

    print(f"Done: {done} timed, {failed} failed, {skipped} skipped")


if __name__ == "__main__":
    main()
