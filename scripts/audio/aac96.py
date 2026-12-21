#!/usr/bin/env python3
"""The library's MP3s as AAC at 96 kbps (64 kbps when mono), made on one's own
computer, a few at a time, and checked one by one.

    python scripts/audio/aac96.py --out aac96-pilot            # the pilot: 50 tracks
    python scripts/audio/aac96.py --out aac96-pilot --report   # the report again

Run it again after a stop (Ctrl+C, a lost connection, a restart): what is done
stays done, a download carries on where it stopped, a failure is tried again.

Nothing is uploaded and nothing is deleted on the website: it reads the public
library file and the audio as anyone can, and writes only in --out:

    plan.json       the tracks chosen (kept: a rerun goes on with the same ones)
    state.jsonl     one line per finished track (the record a rerun reads)
    aac/<id>.m4a    the new files (AAC-LC, no embedded picture or chapters, moov first)
    report/         summary.json, results.csv and compare.html (to listen to
                    the original beside the new one)

Each new file is checked: AAC audio only, no picture, the index at the start
(+faststart: plays while it downloads), as long as the original. A source
already at 160 kbps or less is left as it is (little to gain).

Needs Python 3.9+ and ffmpeg/ffprobe on the PATH; nothing else to install.
(tests: scripts/audio/test_aac96.py)
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import csv
import datetime as dt
import html
import json
import os
import random
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

POINTER = "https://soutalahzan.com/library/v1/latest.json"
OWN_HOST = "soutalahzan.com"
STEREO_KBPS = 96
MONO_KBPS = 64
MIN_SOURCE_KBPS = 160  # at or under this, the MP3 is kept (128 kbps MP3 ≈ 96 kbps AAC)
PILOT = 50
TOP_SHARE = 0.4  # of the pilot: the most listened; the rest drawn at random
SEED = 2026
CHUNK = 1 << 16
USER_AGENT = "aac96-pilot/1"
TIMEOUT = 60
RETRIES = 3


# ---------------------------------------------------------------- the tracks

def fetch_json(url: str):
    req = urllib.request.Request(url, headers={"user-agent": USER_AGENT, "accept-encoding": "identity"})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as res:
        return json.loads(res.read().decode("utf-8"))


def library_tracks() -> list[dict]:
    """The library as the apps read it: the file the public pointer names."""
    pointer = fetch_json(f"{POINTER}?t={int(time.time() // 300)}")
    return fetch_json(pointer["tracks"]["url"])


def fetchable(url: str) -> str:
    """The URL with its path's Arabic letters and spaces percent-encoded (what is already encoded stays)."""
    parts = urllib.parse.urlsplit(url)
    return urllib.parse.urlunsplit(parts._replace(path=urllib.parse.quote(parts.path, safe="/%")))


def seconds(duration) -> int:
    """'5:30' or '1:02:03' in seconds (0 when unknown)."""
    parts = str(duration or "").split(":")
    if not all(p.strip().isdigit() for p in parts):
        return 0
    total = 0
    for p in parts:
        total = total * 60 + int(p)
    return total


def convertible(t: dict) -> bool:
    """One of ours, an MP3, with an id."""
    url = str(t.get("file_url") or "")
    return bool(t.get("id")) and urllib.parse.urlsplit(url).netloc == OWN_HOST and urllib.parse.urlsplit(url).path.lower().endswith(".mp3")


def listens(t: dict) -> int:
    try:
        return int(t.get("listen_count") or 0)
    except (TypeError, ValueError):
        return 0


def pick(tracks: list[dict], n: int | None, seed: int = SEED) -> list[dict]:
    """
    The tracks to convert: all the MP3s (n None), or n of them for a pilot: the
    most listened first (what most people hear), the rest drawn at random with a
    fixed seed (every reciter, year and recording quality has its chance).
    """
    pool = [t for t in tracks if convertible(t)]
    if n is None or n >= len(pool):
        return sorted(pool, key=lambda t: (-listens(t), int(t["id"]) if str(t["id"]).isdigit() else 0))
    top = sorted(pool, key=lambda t: -listens(t))[: round(n * TOP_SHARE)]
    chosen = {t["id"] for t in top}
    rest = [t for t in pool if t["id"] not in chosen]
    rest.sort(key=lambda t: str(t["id"]))
    drawn = random.Random(seed).sample(rest, n - len(top))
    return top + drawn


def plan_entry(t: dict) -> dict:
    return {
        "id": str(t["id"]),
        "title": t.get("title") or "",
        "reciter": t.get("reciter_name") or "",
        "url": t["file_url"],
        "duration": t.get("duration") or "",
        "listens": listens(t),
    }


# ------------------------------------------------------------------ the record

class State:
    """state.jsonl: one line per finished track; the last line of a track counts."""

    def __init__(self, path: str):
        self.path = path
        self.lock = threading.Lock()
        self.records: dict[str, dict] = {}
        if os.path.exists(path):
            with open(path, encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        r = json.loads(line)
                    except json.JSONDecodeError:
                        continue  # a line cut by a stop: that track is done again
                    if r.get("id"):
                        self.records[str(r["id"])] = r

    def finished(self, track_id: str) -> bool:
        return self.records.get(track_id, {}).get("status") in ("done", "kept")

    def add(self, record: dict) -> None:
        with self.lock:
            self.records[record["id"]] = record
            with open(self.path, "a", encoding="utf-8") as f:
                f.write(json.dumps(record, ensure_ascii=False) + "\n")
                f.flush()
                os.fsync(f.fileno())


# ------------------------------------------------------------------- download

def download(url: str, dest: str, stop: threading.Event) -> int:
    """
    The file at url into dest, through dest + '.part': a stopped download carries
    on from where it was (HTTP Range); the bytes written in all.
    """
    part = dest + ".part"
    for attempt in range(RETRIES + 1):
        have = os.path.getsize(part) if os.path.exists(part) else 0
        headers = {"user-agent": USER_AGENT, "accept-encoding": "identity"}
        if have:
            headers["range"] = f"bytes={have}-"
        try:
            req = urllib.request.Request(fetchable(url), headers=headers)
            with urllib.request.urlopen(req, timeout=TIMEOUT) as res:
                if have and res.status != 206:
                    have = 0  # the server sent it whole: start the file again
                with open(part, "ab" if have else "wb") as f:
                    while True:
                        if stop.is_set():
                            raise KeyboardInterrupt
                        chunk = res.read(CHUNK)
                        if not chunk:
                            break
                        f.write(chunk)
            os.replace(part, dest)
            return os.path.getsize(dest)
        except urllib.error.HTTPError as e:
            if e.code == 416 and have:  # asked past the end: it was all there
                os.replace(part, dest)
                return os.path.getsize(dest)
            if e.code in (403, 404, 410) or attempt == RETRIES:
                raise RuntimeError(f"download: HTTP {e.code}") from None
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
            if attempt == RETRIES:
                raise RuntimeError(f"download: {e}") from None
        time.sleep(2 * (attempt + 1))
    raise RuntimeError("download failed")


# -------------------------------------------------------------------- ffmpeg

def probe(path: str) -> dict:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    if out.returncode != 0:
        raise RuntimeError(f"ffprobe: {out.stderr.strip()[:200]}")
    info = json.loads(out.stdout or "{}")
    streams = info.get("streams", [])
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    fmt = info.get("format", {})

    def num(v, cast=float):
        try:
            return cast(v)
        except (TypeError, ValueError):
            return 0

    return {
        "codec": audio.get("codec_name") if audio else None,
        "channels": num(audio.get("channels"), int) if audio else 0,
        "sample_rate": num(audio.get("sample_rate"), int) if audio else 0,
        "kbps": round(num((audio or {}).get("bit_rate") or fmt.get("bit_rate")) / 1000),
        "duration": num(fmt.get("duration")) or num((audio or {}).get("duration")),
        "video": sum(1 for s in streams if s.get("codec_type") == "video"),
        "streams": len(streams),
    }


def moov_first(path: str) -> bool:
    """Whether the MP4's index (moov) comes before its audio (mdat): +faststart."""
    order = []
    with open(path, "rb") as f:
        size_total = os.fstat(f.fileno()).st_size
        pos = 0
        while pos + 8 <= size_total and len(order) < 64:
            f.seek(pos)
            header = f.read(8)
            size = int.from_bytes(header[:4], "big")
            kind = header[4:8].decode("latin-1")
            if size == 1:
                size = int.from_bytes(f.read(8), "big")
            elif size == 0:
                size = size_total - pos
            if size < 8:
                break
            order.append(kind)
            pos += size
    return "moov" in order and "mdat" in order and order.index("moov") < order.index("mdat")


def encode(src: str, dest: str, channels: int) -> list[str]:
    """
    src as AAC-LC in an MP4 (.m4a): the first audio stream only (-vn: the
    embedded cover goes; -map_chapters -1: chapter marks too, which an MP4
    would carry as a second, text track), the tags kept, moov first; the
    decoder's complaints about damaged frames, returned.
    """
    kbps = MONO_KBPS if channels == 1 else STEREO_KBPS
    part = dest + ".part"
    cmd = [
        "ffmpeg", "-hide_banner", "-nostdin", "-y", "-loglevel", "warning",
        "-i", src,
        "-map", "0:a:0", "-vn", "-sn", "-dn", "-map_chapters", "-1",
        "-c:a", "aac", "-b:a", f"{kbps}k",
        "-map_metadata", "0",
        "-movflags", "+faststart",
        "-f", "mp4", part,
    ]
    out = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if out.returncode != 0:
        if os.path.exists(part):
            os.remove(part)
        raise RuntimeError(f"ffmpeg: {out.stderr.strip()[-300:]}")
    os.replace(part, dest)
    return [line for line in out.stderr.splitlines() if line.strip()]


def check(src_info: dict, out_path: str, listed_seconds: int) -> tuple[dict, list[str], list[str]]:
    """The new file's facts, what makes it wrong (problems) and what to listen to (warnings)."""
    info = probe(out_path)
    problems, warnings = [], []
    if info["codec"] != "aac":
        problems.append(f"codec {info['codec']}")
    if info["video"]:
        problems.append("still has a picture")
    if info["streams"] != 1:
        problems.append(f"{info['streams']} streams")
    if not moov_first(out_path):
        problems.append("index not at the start (no faststart)")
    if info["duration"] <= 0:
        problems.append("no duration")
    src_d, out_d = src_info["duration"], info["duration"]
    tolerance = max(1.0, src_d * 0.005)
    if src_d and out_d and out_d < src_d - tolerance:
        # Shorter than the MP3 says: cut short, or an MP3 whose header guesses its length
        if listed_seconds and abs(out_d - listed_seconds) <= max(2, listed_seconds * 0.01):
            warnings.append(f"MP3 header says {src_d:.0f}s, the library {listed_seconds}s, the new file {out_d:.0f}s")
        else:
            problems.append(f"shorter: {out_d:.1f}s of {src_d:.1f}s")
    elif src_d and out_d and out_d > src_d + tolerance:
        warnings.append(f"longer: {out_d:.1f}s of {src_d:.1f}s (the MP3's header was wrong)")
    return info, problems, warnings


# ------------------------------------------------------------------- the work

def convert_one(entry: dict, out_dir: str, keep_originals: bool, min_kbps: int, stop: threading.Event) -> dict:
    tid = entry["id"]
    src = os.path.join(out_dir, "originals", f"{tid}.mp3")
    dest = os.path.join(out_dir, "aac", f"{tid}.m4a")
    started = time.time()
    record = {"id": tid, "title": entry["title"], "reciter": entry["reciter"], "url": entry["url"],
              "listed": entry["duration"], "at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")}
    try:
        if not os.path.exists(src):
            download(entry["url"], src, stop)
        src_bytes = os.path.getsize(src)
        src_info = probe(src)
        record.update(src_bytes=src_bytes, src_kbps=src_info["kbps"], src_codec=src_info["codec"],
                      channels=src_info["channels"], src_seconds=round(src_info["duration"], 2),
                      src_pictures=src_info["video"])
        if src_info["codec"] != "mp3":
            raise RuntimeError(f"not an MP3 ({src_info['codec']})")
        if src_info["kbps"] and src_info["kbps"] <= min_kbps:
            record.update(status="kept", reason=f"source {src_info['kbps']} kbps")
            return record
        if stop.is_set():
            raise KeyboardInterrupt
        decoder = encode(src, dest, src_info["channels"])
        info, problems, warnings = check(src_info, dest, seconds(entry["duration"]))
        out_bytes = os.path.getsize(dest)
        record.update(out_bytes=out_bytes, out_kbps=info["kbps"], out_seconds=round(info["duration"], 2),
                      saved=round(1 - out_bytes / src_bytes, 4) if src_bytes else 0,
                      decoder_messages=len(decoder), warnings=warnings)
        if problems:
            os.remove(dest)
            record.update(status="failed", error="; ".join(problems))
        else:
            record["status"] = "done"
        return record
    except KeyboardInterrupt:
        raise
    except Exception as e:  # noqa: BLE001 — one track's failure is recorded, the rest go on
        if os.path.exists(dest):
            os.remove(dest)
        record.update(status="failed", error=str(e)[:300])
        return record
    finally:
        record["took"] = round(time.time() - started, 1)
        if not keep_originals and os.path.exists(src) and record.get("status") in ("done", "kept"):
            os.remove(src)


def run(out_dir: str, entries: list[dict], jobs: int, keep_originals: bool, min_kbps: int, log=print) -> State:
    os.makedirs(os.path.join(out_dir, "originals"), exist_ok=True)
    os.makedirs(os.path.join(out_dir, "aac"), exist_ok=True)
    state = State(os.path.join(out_dir, "state.jsonl"))
    todo = [e for e in entries if not state.finished(e["id"])]
    log(f"{len(entries)} tracks in the plan, {len(entries) - len(todo)} done already, {len(todo)} to do")
    stop = threading.Event()
    done = 0
    with cf.ThreadPoolExecutor(max_workers=max(1, jobs)) as pool:
        futures = {pool.submit(convert_one, e, out_dir, keep_originals, min_kbps, stop): e for e in todo}
        try:
            for fut in cf.as_completed(futures):
                record = fut.result()
                state.add(record)
                done += 1
                status = record["status"]
                detail = f"{record.get('saved', 0) * 100:.0f}% smaller" if status == "done" else record.get("error") or record.get("reason", "")
                log(f"[{done}/{len(todo)}] {record['id']}: {status} {detail}")
        except KeyboardInterrupt:
            stop.set()
            log("stopping: the tracks under way are left as they are; run it again to go on")
            for fut in futures:
                fut.cancel()
            raise
    return state


# ------------------------------------------------------------------ the report

def mb(b: float) -> str:
    return f"{b / 1048576:.1f} MB"


def report(out_dir: str, entries: list[dict], state: State, library: list[dict] | None) -> dict:
    rdir = os.path.join(out_dir, "report")
    os.makedirs(rdir, exist_ok=True)
    rows = [state.records[e["id"]] for e in entries if e["id"] in state.records]
    done = [r for r in rows if r.get("status") == "done"]
    kept = [r for r in rows if r.get("status") == "kept"]
    failed = [r for r in rows if r.get("status") == "failed"]
    src_total = sum(r["src_bytes"] for r in done)
    out_total = sum(r["out_bytes"] for r in done)
    summary = {
        "tracks": len(entries),
        "finished": len(rows),
        "done": len(done),
        "kept_low_bitrate": len(kept),
        "failed": len(failed),
        "with_warnings": sum(1 for r in done if r.get("warnings")),
        "source_bytes": src_total,
        "new_bytes": out_total,
        "saved_share": round(1 - out_total / src_total, 4) if src_total else 0,
        "source_kbps": dict(sorted(_count(r.get("src_kbps") for r in rows if r.get("src_kbps")).items())),
        "had_pictures": sum(1 for r in rows if r.get("src_pictures")),
        "seconds_per_track": round(sum(r.get("took", 0) for r in done) / len(done), 1) if done else 0,
    }
    if library is not None:
        mp3 = [t for t in library if convertible(t)]
        total_seconds = sum(seconds(t.get("duration")) for t in mp3)
        summary["library_mp3"] = len(mp3)
        summary["library_mp3_hours"] = round(total_seconds / 3600)
        # What all of them would weigh at 96 kbps (the mono ones would weigh less)
        summary["library_mp3_as_aac96_gb"] = round(total_seconds * STEREO_KBPS * 1000 / 8 / 1e9, 1)
    with open(os.path.join(rdir, "summary.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    fields = ["id", "status", "title", "reciter", "src_kbps", "channels", "src_bytes", "out_bytes", "saved",
              "src_seconds", "out_seconds", "listed", "src_pictures", "decoder_messages", "warnings", "error", "reason", "took", "url"]
    with open(os.path.join(rdir, "results.csv"), "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({**r, "warnings": " | ".join(r.get("warnings") or [])})
    with open(os.path.join(rdir, "compare.html"), "w", encoding="utf-8") as f:
        f.write(compare_page(summary, rows))
    return summary


def _count(values) -> dict:
    out: dict = {}
    for v in values:
        out[v] = out.get(v, 0) + 1
    return out


def compare_page(summary: dict, rows: list[dict]) -> str:
    """The original (from the website) beside the new one (from this folder), to listen to."""
    def row(r: dict) -> str:
        status = {"done": "تم", "kept": "أُبقي كما هو", "failed": "فشل"}.get(r.get("status"), r.get("status"))
        sizes = f"{mb(r['src_bytes'])} ← {mb(r['out_bytes'])} ({r['saved'] * 100:.0f}%-)" if r.get("status") == "done" else ""
        notes = html.escape(" | ".join(r.get("warnings") or []) or r.get("error") or r.get("reason") or "")
        new = f'<audio controls preload="none" src="../aac/{html.escape(r["id"])}.m4a"></audio>' if r.get("status") == "done" else ""
        return (
            f"<tr><td>{html.escape(r.get('title', ''))}<small>{html.escape(r.get('reciter', ''))} · {r.get('src_kbps', '')} kbps</small></td>"
            f"<td>{status}</td><td dir=\"ltr\">{sizes}</td>"
            f'<td><audio controls preload="none" src="{html.escape(fetchable(r["url"]))}"></audio></td>'
            f"<td>{new}</td><td class=\"n\">{notes}</td></tr>"
        )

    s = summary
    return f"""<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>تجربة ضغط الصوت</title>
<style>
body{{font-family:system-ui,sans-serif;background:#0d0d0d;color:#eee;margin:16px}}
h1{{background:linear-gradient(90deg,#f6e27a,#d4a017,#b8860b);-webkit-background-clip:text;background-clip:text;color:transparent}}
table{{border-collapse:collapse;width:100%}} td,th{{border-bottom:1px solid #333;padding:8px;vertical-align:top;text-align:right}}
small{{display:block;color:#999}} audio{{width:220px}} .n{{color:#e8b04a;font-size:13px}}
</style></head><body>
<h1>تجربة ضغط الصوت إلى AAC 96</h1>
<p>تم {s['done']} من {s['tracks']}، أُبقي {s['kept_low_bitrate']} (جودتها منخفضة أصلاً)، فشل {s['failed']}، يحتاج استماعاً {s['with_warnings']}.<br>
الحجم: {mb(s['source_bytes'])} ← {mb(s['new_bytes'])}، أي أصغر بنسبة {s['saved_share'] * 100:.0f}%.</p>
<p>استمع إلى الأصل (من الموقع) ثم الجديد (من هذا المجلد) في عدة مقاطع، خاصة ذات الملاحظات.</p>
<table><tr><th>المقطع</th><th>الحالة</th><th>الحجم</th><th>الأصل</th><th>الجديد</th><th>ملاحظات</th></tr>
{''.join(row(r) for r in rows)}
</table></body></html>
"""


# ---------------------------------------------------------------------- main

def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description="The library's MP3s as AAC 96 kbps, on this computer (nothing uploaded or deleted).")
    ap.add_argument("--out", required=True, help="the folder for the plan, the new files and the report")
    group = ap.add_mutually_exclusive_group()
    group.add_argument("--sample", type=int, default=PILOT, help=f"how many tracks for the pilot (default {PILOT})")
    group.add_argument("--all", action="store_true", help="every MP3 of the library")
    ap.add_argument("--jobs", type=int, default=max(1, min(4, (os.cpu_count() or 2) // 2)), help="tracks at once")
    ap.add_argument("--keep-originals", action="store_true", help="keep the downloaded MP3s in --out/originals")
    ap.add_argument("--min-source-kbps", type=int, default=MIN_SOURCE_KBPS, help="sources at or under this stay MP3")
    ap.add_argument("--report", action="store_true", help="write the report from what is done, nothing converted")
    args = ap.parse_args(argv)

    for tool in ("ffmpeg", "ffprobe"):
        if not shutil.which(tool):
            print(f"{tool} not found: install ffmpeg and put it on the PATH")
            return 2
    os.makedirs(args.out, exist_ok=True)
    plan_path = os.path.join(args.out, "plan.json")
    library = None
    if os.path.exists(plan_path):
        with open(plan_path, encoding="utf-8") as f:
            entries = json.load(f)["tracks"]
        print(f"the plan in {plan_path}: {len(entries)} tracks")
    else:
        library = library_tracks()
        chosen = pick(library, None if args.all else args.sample)
        entries = [plan_entry(t) for t in chosen]
        with open(plan_path, "w", encoding="utf-8") as f:
            json.dump({"made": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                       "all": args.all, "tracks": entries}, f, ensure_ascii=False, indent=1)
        print(f"{len(entries)} tracks chosen of {len(library)}: {plan_path}")

    if args.report:
        state = State(os.path.join(args.out, "state.jsonl"))
    else:
        try:
            state = run(args.out, entries, args.jobs, args.keep_originals, args.min_source_kbps)
        except KeyboardInterrupt:
            return 130
    if library is None:
        try:
            library = library_tracks()
        except Exception:  # noqa: BLE001 — the projection is left out offline
            library = None
    summary = report(args.out, entries, state, library)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    print(f"to listen: {os.path.join(args.out, 'report', 'compare.html')}")
    return 1 if summary["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
