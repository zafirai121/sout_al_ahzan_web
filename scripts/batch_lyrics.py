#!/usr/bin/env python3
"""Synced lyrics ahead of time for the most heard tracks.

Takes the most listened public tracks that have no lyrics yet
(lyrics_status = 'none'), has Gemini write each one's lines with their times,
and keeps them in Supabase: the same columns, the same rules and the same
words to Gemini as the site's /api/lyrics (functions/api/lyrics.js,
cloudflare/lyrics.js), so a listener later gets them at once.

Run from a computer, never from the site:

    pip install -r scripts/requirements.txt
    export SUPABASE_URL=https://<project>.supabase.co
    export SUPABASE_SERVICE_ROLE_KEY=...      # Supabase > Settings > API (secret)
    export GEMINI_API_KEY=...                 # Google AI Studio
    python scripts/batch_lyrics.py            # the 500 most heard
    python scripts/batch_lyrics.py --limit 20 --dry-run

Keeps within Gemini's free quota: 6 seconds between tracks, and on 429
(too many requests) or 503 (busy) it waits 60 seconds and asks again.
GEMINI_MODEL and GEMINI_THINKING may be set as for the site. Each track is locked
('processing') while it is written, so the site never writes the same one at
the same time; a track it can't finish is given back ('none') or marked
'failed' when Gemini refuses it or hears no words. Keys are never printed.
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
from urllib.parse import quote, unquote, urlparse

import requests
from google import genai
from google.genai import errors, types

# gemini-2.5-flash is no longer offered to new keys; 3.5 Flash wrote the words best
DEFAULT_MODEL = "gemini-3.5-flash"
DELAY_SECONDS = 6
RATE_LIMIT_WAIT = 60
MAX_TRIES = 5
MAX_LINES = 1500
MAX_LINE_LENGTH = 300

# The same text as PROMPT in cloudflare/lyrics.js (a test checks they match)
PROMPT = """You are transcribing an Arabic Shia elegy (latmiya, qasida or nai) sung or recited by a reciter (radood).
Write down only the words the reciter sings or recites, line by line, with the moment each line starts.

Rules:
- Only the reciter's voice. Skip music-only intros and endings, the sound of chest-beating (latm), the crowd's responses and chants, applause, silence, and anything said that is not part of the poem.
- One entry per verse or half-verse, as it is sung. When a line or a chorus is sung again, write it again at the time it is sung again.
- "time" is when the reciter starts that line, as MM:SS from the start of the audio (H:MM:SS after the first hour). Times only grow.
- "text" in Arabic script, exactly as pronounced: Iraqi dialect in its usual Iraqi spelling when it is sung in dialect, correct Modern Standard Arabic spelling when it is sung in fusha. No diacritics unless a word would be misread without them. No translation, no transliteration, no notes.
- When a word is unclear, write your best guess; never invent lines that are not sung.
- If there are no sung or recited words at all, return an empty array."""

RESPONSE_SCHEMA = {
    "type": "ARRAY",
    "items": {
        "type": "OBJECT",
        "properties": {
            "time": {"type": "STRING", "description": "When the reciter starts this line, MM:SS (H:MM:SS after an hour)"},
            "text": {"type": "STRING", "description": "The line in Arabic script, as sung"},
        },
        "required": ["time", "text"],
        "property_ordering": ["time", "text"],
    },
}

# Gemini's own reasons to stop; asking again changes none of them
REFUSED = {"SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "LANGUAGE", "OTHER", "MAX_TOKENS"}
AUDIO_TYPES = {"mp3": "audio/mpeg", "m4a": "audio/mp4", "aac": "audio/aac", "opus": "audio/opus", "ogg": "audio/ogg", "wav": "audio/wav", "flac": "audio/flac"}
ARABIC_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789")


class Refused(Exception):
    """Gemini read it and won't (or heard no words): the track is marked failed."""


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


def clean_lines(raw, duration=None):
    """Gemini's lines made safe to keep (the same rules as cleanLines in cloudflare/lyrics.js)."""
    if not isinstance(raw, list):
        return []
    lines = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        t = parse_clock(item.get("time"))
        text = item.get("text")
        text = " ".join(text.split())[:MAX_LINE_LENGTH] if isinstance(text, str) else ""
        if t is None or not text or (duration and t > duration + 2):
            continue
        # To a tenth, rounded half up as Math.round does (Python's round() would not)
        lines.append({"time": math.floor(t * 10 + 0.5) / 10, "text": text})
    lines.sort(key=lambda line: line["time"])
    return lines[:MAX_LINES]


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


def transcribe(client, model, path, mime, name, thinking_level=""):
    """Gemini's lines for one file; its uploaded copy is deleted in every case."""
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
            "temperature": 0.2,
            "max_output_tokens": 32768,
            "response_mime_type": "application/json",
            "response_schema": RESPONSE_SCHEMA,
        }
        # As cloudflare/lyrics.js: no thinking for 2.5 Flash; a level for 3.x only when one is set
        if model.startswith("gemini-2.5-flash"):
            config["thinking_config"] = {"thinking_budget": 0}
        elif model.startswith("gemini-3") and thinking_level in ("MINIMAL", "LOW", "MEDIUM", "HIGH"):
            config["thinking_config"] = {"thinking_level": thinking_level}
        response = client.models.generate_content(model=model, contents=[uploaded, PROMPT], config=config)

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
    parser = argparse.ArgumentParser(description="Synced lyrics for the most heard tracks")
    parser.add_argument("--limit", type=int, default=500, help="how many tracks (default 500)")
    parser.add_argument("--max-minutes", type=float, default=60, help="skip tracks longer than this (default 60)")
    parser.add_argument("--delay", type=float, default=DELAY_SECONDS, help="seconds between tracks (default 6)")
    parser.add_argument("--dry-run", action="store_true", help="list the tracks only; nothing is sent or saved")
    args = parser.parse_args()

    missing = [name for name in ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "GEMINI_API_KEY") if not os.environ.get(name)]
    if missing:
        sys.exit("Missing environment variables: " + ", ".join(missing))
    supabase_url = os.environ["SUPABASE_URL"]
    db = Supabase(supabase_url, os.environ["SUPABASE_SERVICE_ROLE_KEY"])
    model = os.environ.get("GEMINI_MODEL") or DEFAULT_MODEL
    thinking_level = (os.environ.get("GEMINI_THINKING") or "").upper()
    client = genai.Client(api_key=os.environ["GEMINI_API_KEY"])

    rows = db.get(
        "audio_library?select=id,title,file_url,duration,lyrics"
        "&lyrics_status=eq.none&status=eq.public"
        f"&order=listen_count.desc.nullslast,id.asc&limit={max(1, args.limit)}"
    )
    print(f"{len(rows)} tracks with no lyrics, most heard first (model {model})")

    done = failed = skipped = 0
    for n, row in enumerate(rows, 1):
        track_id = row["id"]
        label = f"[{n}/{len(rows)}] #{track_id} {row.get('title') or ''}"
        duration = parse_clock(row.get("duration"))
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
            print(f"{label}: would be written ({row.get('duration')})")
            continue

        # The lock: only if the site has not taken this track meanwhile
        if not db.patch(f"audio_library?id=eq.{track_id}&lyrics_status=eq.none", {"lyrics_status": "processing", "lyrics_updated_at": now_iso()}):
            print(f"{label}: skipped (being written by the site)")
            skipped += 1
            continue

        def release(fields):
            db.patch(f"audio_library?id=eq.{track_id}&lyrics_status=eq.processing", {**fields, "lyrics_updated_at": now_iso()})

        for attempt in range(1, MAX_TRIES + 1):
            try:
                with tempfile.TemporaryDirectory() as folder:
                    path, mime = download(url, folder)
                    raw = transcribe(client, model, path, mime, f"track-{track_id}", thinking_level)
                lines = clean_lines(raw, duration)
                if not lines:
                    raise Refused("no words")
                release({"synced_lyrics": lines, "lyrics_status": "done"})
                # The plain words too, when the track has none (and nobody wrote some meanwhile)
                current = row.get("lyrics")
                if not (isinstance(current, str) and current.strip()):
                    unchanged = "is.null" if current is None else "eq." + quote(current, safe="")
                    db.patch(f"audio_library?id=eq.{track_id}&lyrics={unchanged}", {"lyrics": "\n".join(l["text"] for l in lines)})
                print(f"{label}: {len(lines)} lines")
                done += 1
                break
            except Refused as err:
                release({"lyrics_status": "failed"})
                print(f"{label}: failed ({err})")
                failed += 1
                break
            except errors.APIError as err:
                # 429: too many requests; 503: Gemini busy (often, for a moment)
                if err.code in (429, 503) and attempt < MAX_TRIES:
                    print(f"{label}: Gemini {'says too many requests' if err.code == 429 else 'is busy'}; waiting {RATE_LIMIT_WAIT} s (try {attempt}/{MAX_TRIES})")
                    time.sleep(RATE_LIMIT_WAIT)
                    continue
                if isinstance(err, errors.ClientError) and err.code != 429:
                    release({"lyrics_status": "failed"})
                    print(f"{label}: failed (Gemini {err.code})")
                    failed += 1
                else:
                    release({"lyrics_status": "none"})
                    print(f"{label}: left for later (Gemini {err.code})")
                    skipped += 1
                break
            except Exception as err:  # the network, the file, Supabase: left for another run
                release({"lyrics_status": "none"})
                print(f"{label}: left for later ({type(err).__name__})")
                skipped += 1
                break

        time.sleep(args.delay)

    print(f"Done: {done} written, {failed} failed, {skipped} skipped")


if __name__ == "__main__":
    main()
