#!/usr/bin/env python3
"""The library's MP3s made AAC 96 in GitHub Actions (.github/workflows/aac96.yml),
written into the bucket and given to the tracks through /api/admin/audio
(functions/api/admin/audio.js), which checks every step again:

    plan     which tracks to convert (the bucket's own sizes and ETags, the
             library's lengths): those already at 160 kbps or less are left,
             those converted already are ready to swap; changes nothing.
             The states are read 100 tracks a call, 4 calls at once at most,
             the most listened first, with a line every 10 calls. --mode plan
             reads the whole library and says how many tracks are left to
             convert and their size; for a batch (convert, convert-swap, swap)
             it stops once the batch is full
    convert  this runner's share of the plan: each MP3 downloaded, converted
             (aac96.py: AAC-LC 96 kbps, 64 when mono, no picture, no chapters,
             index first) and checked, streamed to the bucket beside its MP3
             (X.m4a), then fetched back as the apps will (206, audio/mp4, size)
    swap     the tracks converted (and checked) moved to their copy, 20 at a time
    unswap   the tracks named moved back to their MP3

Nothing is deleted: the MP3s stay beside their copies. Run again, it goes on:
what is in the bucket already is not converted again. GitHub's token (OpenID
Connect, per call) is masked in the run's log, and the log says only ids, sizes
and outcomes: no title, no address, no answer of the site beyond its short error.
(tests: scripts/audio/test_aac96_ci.py)
"""
from __future__ import annotations

import argparse
import collections
import concurrent.futures
import hashlib
import json
import math
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aac96  # noqa: E402

ENDPOINT = "https://web.soutalahzan.com/api/admin/audio"
AUDIENCE = "soutalahzan-aac96"
OWN = "https://soutalahzan.com/"
MAX_BATCH = 2000  # tracks in one run at most: 500 per runner at 4 runners, well under GitHub's 6 hours
DEFAULT_COUNT = 50
MAX_JOBS = 6
DEFAULT_JOBS = 4
STATE_IDS = 100  # what the site takes in one call
STATE_CALLS = 4  # state calls at once, never more: each is a call of its own on Cloudflare
PROGRESS_EVERY = 10  # a line in the log every 10 state calls
AAC_KBPS = 96  # for the size the copies would have (mono ones are made at 64: less)
MODES = ("plan", "convert", "convert-swap", "swap")
SWAP_IDS = 20
TOKEN_AGE = 4 * 60  # seconds a token is used before another is asked for
TIMEOUT = 120
USER_AGENT = "aac96-ci/1"


def log(*parts) -> None:
    print(*parts, flush=True)


# ------------------------------------------------------------------ the site

class Site:
    """/api/admin/audio with GitHub's token: post(body) and put(...)."""

    def __init__(self, endpoint: str = ENDPOINT, env=os.environ, opener=urllib.request.urlopen, say=log, wait=time.sleep):
        self.endpoint = endpoint
        self.env = env
        self.opener = opener
        self.say = say
        self.wait = wait
        self._token = ""
        self._token_at = 0.0
        self._lock = threading.Lock()  # the state calls run side by side: one token asked for at a time

    def token(self) -> str:
        with self._lock:
            return self._fresh_token()

    def _fresh_token(self) -> str:
        if self._token and time.time() - self._token_at < TOKEN_AGE:
            return self._token
        url, auth = self.env.get("ACTIONS_ID_TOKEN_REQUEST_URL"), self.env.get("ACTIONS_ID_TOKEN_REQUEST_TOKEN")
        if not url or not auth:
            raise SystemExit("no GitHub OIDC token (the job needs id-token: write)")
        req = urllib.request.Request(f"{url}&audience={AUDIENCE}", headers={"authorization": f"bearer {auth}", "user-agent": USER_AGENT})
        with self.opener(req, timeout=30) as res:
            value = json.loads(res.read().decode("utf-8"))["value"]
        # Masked before anything else can print it: the runner shows *** in its place
        self.say(f"::add-mask::{value}")
        self._token, self._token_at = value, time.time()
        return value

    def _send(self, req: urllib.request.Request, retries: int = 6):
        for attempt in range(retries + 1):
            req.headers["Authorization"] = f"Bearer {self.token()}"
            try:
                with self.opener(req, timeout=TIMEOUT) as res:
                    return res.status, json.loads(res.read().decode("utf-8") or "{}")
            except urllib.error.HTTPError as e:
                body = e.read().decode("utf-8", "replace")
                e.close()
                try:
                    answer = json.loads(body)
                except ValueError:
                    answer = {"error": f"HTTP {e.code}"}  # Cloudflare's own page: not printed
                # Not deployed yet, or Cloudflare's own errors: a moment, then again (each call is safe twice)
                not_deployed = e.code in (404, 405) and not isinstance(answer.get("error"), str)
                if not_deployed or e.code in (502, 503, 520, 521, 522, 523, 524):
                    if attempt < retries:
                        self.wait(15 * (attempt + 1))
                        if req.data is not None and not isinstance(req.data, (bytes, str)):
                            req.data.seek(0)
                        continue
                return e.code, answer
            except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
                if attempt < retries:
                    self.wait(15 * (attempt + 1))
                    if req.data is not None and not isinstance(req.data, (bytes, str)):
                        req.data.seek(0)
                    continue
                return 0, {"error": f"network: {type(e).__name__}"}
        return 0, {"error": "no answer"}

    def post(self, body: dict) -> dict:
        req = urllib.request.Request(self.endpoint, data=json.dumps(body).encode("utf-8"), method="POST",
                                     headers={"content-type": "application/json", "user-agent": USER_AGENT})
        status, answer = self._send(req)
        if status != 200:
            raise RuntimeError(f"{body.get('action')}: {status} {str(answer.get('error'))[:100]}")
        return answer

    def put(self, mp3_key: str, path: str, sha256: str, source_etag: str, seconds: float):
        """The copy at [path] streamed as the body (read from the file as it is sent): (status, answer)."""
        size = os.path.getsize(path)
        with open(path, "rb") as body:
            req = urllib.request.Request(
                f"{self.endpoint}?key={urllib.parse.quote(mp3_key, safe='')}", data=body, method="PUT",
                headers={
                    "content-type": "audio/mp4",
                    "content-length": str(size),
                    "x-sha256": sha256,
                    "x-source-etag": source_etag,
                    "x-seconds": f"{seconds:.2f}",
                    "user-agent": USER_AGENT,
                },
            )
            return self._send(req, retries=3)


# ---------------------------------------------------------------- the plan

def parse_ids(text: str | None) -> list[int]:
    """'12, 15 20' → [12, 15, 20]; anything not a positive whole number refused."""
    ids = []
    for part in str(text or "").replace(",", " ").split():
        if not part.isdigit() or int(part) <= 0:
            raise SystemExit(f"not a track id: {part[:20]}")
        if int(part) not in ids:
            ids.append(int(part))
    return ids


def bounded(value, default: int, most: int, name: str) -> int:
    text = str(value if value not in (None, "") else default).strip()
    if not text.isdigit() or not 1 <= int(text) <= most:
        raise SystemExit(f"{name}: 1 to {most}")
    return int(text)


def length_of(duration) -> float:
    """A track's length as the library keeps it ('5:30', '1:02:03', 330 or '330.5') in seconds; 0 when unknown."""
    if isinstance(duration, (int, float)):
        return float(duration) if duration > 0 else 0.0
    text = str(duration or "").strip()
    try:
        return max(0.0, float(text))
    except ValueError:
        return float(aac96.seconds(text))


def estimated_kbps(size: int, seconds: float) -> float | None:
    """The MP3's bit rate from its size and length; never under the real one (tags and a cover only add bytes)."""
    if not size or not seconds:
        return None
    return size * 8 / seconds / 1000


def classify(state: dict, length: float, min_kbps: int = aac96.MIN_SOURCE_KBPS) -> str:
    """What one track (as /api/admin/audio says, "state") needs."""
    url = str(state.get("url") or "")
    mp3, copy = state.get("mp3"), state.get("copy")
    if url.lower().endswith(".m4a"):
        return "swapped" if copy and copy.get("ours") else "not ours"
    if not url.startswith(OWN) or not url.lower().endswith(".mp3"):
        return "not ours"
    if not mp3:
        return "no mp3"
    if copy:
        if not copy.get("ours"):
            return "foreign file there"
        return "ready" if copy.get("sourceEtag") == mp3.get("etag") else "stale copy"
    kbps = estimated_kbps(mp3.get("size") or 0, length)
    if kbps is not None and kbps <= min_kbps:
        return "low"
    return "todo"


def make_plan(states: list[dict], library: dict, count: int) -> dict:
    """
    The run's plan: "todo" (to convert, the most listened first, each MP3 once,
    [count] at most) and "ready" (converted, to swap, [count] at most), with
    how many tracks fell where.
    """
    counts: dict[str, int] = {}
    todo, ready, seen = [], [], set()
    for s in states:
        t = library.get(str(s["id"]), {})
        length = length_of(t.get("duration"))
        kind = classify(s, length)
        counts[kind] = counts.get(kind, 0) + 1
        if kind not in ("todo", "ready"):
            continue
        entry = {
            "id": s["id"], "url": s["url"], "key": s["mp3"]["key"], "size": s["mp3"]["size"], "etag": s["mp3"]["etag"],
            "seconds": length, "listens": aac96.listens(t),
        }
        if kind == "ready":
            ready.append(entry)
        elif entry["key"] not in seen:
            seen.add(entry["key"])
            todo.append(entry)
    order = lambda e: (-e["listens"], e["id"])  # noqa: E731
    todo.sort(key=order)
    ready.sort(key=order)
    timed = [e for e in todo if e["seconds"] > 0]
    left = {
        "tracks": len(todo),
        "bytes": sum(e["size"] for e in todo),
        # what they would be as AAC 96, from the lengths the library has (those without one are not in it)
        "aac_bytes": round(sum(e["seconds"] for e in timed) * AAC_KBPS * 1000 / 8),
        "timed": len(timed),
    }
    return {"todo": todo[:count], "ready": ready[:count], "counts": counts, "more": max(0, len(todo) - count), "left": left}


def ordered(ids: list[int], library: dict) -> list[int]:
    """The ids the most listened first (then by id): the order a batch takes them in."""
    return sorted(ids, key=lambda i: (-aac96.listens(library.get(str(i), {})), i))


def enough_for(mode: str, library: dict, count: int):
    """
    When a batch's scan can stop: [count] tracks to convert found (convert,
    convert-swap) or [count] ready to swap (swap). None for plan: the whole library.
    """
    if mode == "plan":
        return None
    want = "ready" if mode == "swap" else "todo"
    return lambda states: len(make_plan(states, library, count)[want]) >= count


def states_of(site: Site, ids: list[int], enough=None, calls: int = STATE_CALLS, say=log) -> tuple[list[dict], bool]:
    """
    The tracks' states, 100 a call and [calls] calls at once (STATE_CALLS at
    most), kept in the order of [ids], with a line every PROGRESS_EVERY calls.
    A call starts only when one of the [calls] before it is read, so never more
    than [calls] are under way. [enough](the states so far) True stops the scan
    there: the calls after it not started, those under way ([calls] - 1 at
    most) waited for and left out. (states, whether every id was read)
    """
    pages = [ids[i:i + STATE_IDS] for i in range(0, len(ids), STATE_IDS)]
    out: list[dict] = []
    if not pages:
        return out, True
    width = max(1, min(calls, STATE_CALLS))
    pool = concurrent.futures.ThreadPoolExecutor(max_workers=width)
    read = lambda page: site.post({"action": "state", "ids": page})["tracks"]  # noqa: E731
    try:
        under_way = collections.deque(pool.submit(read, page) for page in pages[:width])
        started, n = len(under_way), 0
        while under_way:
            out.extend(under_way.popleft().result())
            n += 1
            if n % PROGRESS_EVERY == 0 or n == len(pages):
                say(f"state: {n}/{len(pages)} calls, {len(out)} tracks")
            if enough and n < len(pages) and enough(out):
                say(f"state: the batch is full after {n}/{len(pages)} calls ({len(out)} of {len(ids)} tracks read); the rest not read")
                return out, False
            if started < len(pages):
                under_way.append(pool.submit(read, pages[started]))
                started += 1
        return out, True
    finally:
        pool.shutdown(wait=True, cancel_futures=True)


def shards_for(plan: dict, jobs: int) -> list[int]:
    """The runners the plan needs: [0 … n-1], at most [jobs] (at least one)."""
    return list(range(max(1, min(jobs, len(plan["todo"])))))


def share(entries: list[dict], shard: int, of: int) -> list[dict]:
    return entries[shard::of]


# ------------------------------------------------------------- converting

def bare(etag: str | None) -> str:
    return str(etag or "").replace("W/", "").replace('"', "")


def download(url: str, dest: str, opener=urllib.request.urlopen) -> str:
    """The MP3 into dest (whole, again from the start on a retry); its ETag as served."""
    for attempt in range(aac96.RETRIES + 1):
        try:
            req = urllib.request.Request(aac96.fetchable(url), headers={"user-agent": USER_AGENT, "accept-encoding": "identity"})
            with opener(req, timeout=TIMEOUT) as res, open(dest, "wb") as f:
                etag = bare(res.headers.get("etag"))
                while True:
                    chunk = res.read(aac96.CHUNK)
                    if not chunk:
                        break
                    f.write(chunk)
            return etag
        except urllib.error.HTTPError as e:
            e.close()
            if e.code in (403, 404, 410) or attempt == aac96.RETRIES:
                raise RuntimeError(f"download: HTTP {e.code}") from None
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
            if attempt == aac96.RETRIES:
                raise RuntimeError(f"download: {type(e).__name__}") from None
        time.sleep(3 * (attempt + 1))
    raise RuntimeError("download failed")


def sha256_of(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def copy_url(url: str) -> str:
    return url[:-4] + ".m4a"


def served_as_copy(url: str, size: int, opener=urllib.request.urlopen) -> list[str]:
    """What is wrong with the copy as the apps will fetch it (its first bytes by Range); [] when nothing."""
    req = urllib.request.Request(aac96.fetchable(copy_url(url)), headers={"user-agent": USER_AGENT, "range": "bytes=0-15", "accept-encoding": "identity"})
    try:
        with opener(req, timeout=60) as res:
            head = res.read(16)
            problems = []
            if res.status != 206:
                problems.append(f"served {res.status}, not 206")
            if (res.headers.get("content-type") or "").split(";")[0].strip() != "audio/mp4":
                problems.append("served without audio/mp4")
            total = (res.headers.get("content-range") or "").rpartition("/")[2]
            if total != str(size):
                problems.append("served at another size")
            if head[4:8] != b"ftyp":
                problems.append("not an MP4")
            return problems
    except urllib.error.HTTPError as e:
        e.close()
        return [f"served {e.code}"]
    except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
        return [f"not served ({type(e).__name__})"]


def convert_entry(site: Site, entry: dict, work: str, opener=urllib.request.urlopen, min_kbps: int = aac96.MIN_SOURCE_KBPS) -> dict:
    """One track: downloaded, converted, checked, uploaded and fetched back. Its record (ids and numbers only)."""
    tid = entry["id"]
    src = os.path.join(work, f"{tid}.mp3")
    dest = os.path.join(work, f"{tid}.m4a")
    started = time.time()
    record = {"id": tid}
    try:
        etag = download(entry["url"], src, opener)
        # The bytes converted must be the MP3 the bucket has (its ETag goes with the copy): a copy
        # served from an older cache, or with no ETag to tell, is not converted
        if not etag:
            record.update(status="failed", error="no ETag served with the MP3")
            return record
        if etag != entry["etag"]:
            record.update(status="changed", error="the MP3 served is not the one in the bucket")
            return record
        src_bytes = os.path.getsize(src)
        info = aac96.probe(src)
        record.update(src_bytes=src_bytes, src_kbps=info["kbps"])
        if info["codec"] != "mp3":
            record.update(status="failed", error=f"not an MP3 ({info['codec']})")
            return record
        if info["kbps"] and info["kbps"] <= min_kbps:
            record.update(status="kept")
            return record
        aac96.encode(src, dest, info["channels"])
        out_info, problems, warnings = aac96.check(info, dest, int(entry.get("seconds") or 0))
        if problems:
            record.update(status="failed", error="; ".join(problems)[:200])
            return record
        out_bytes = os.path.getsize(dest)
        record.update(out_bytes=out_bytes, out_kbps=out_info["kbps"], saved=round(1 - out_bytes / src_bytes, 4), warnings=len(warnings))
        status, answer = site.put(entry["key"], dest, sha256_of(dest), entry["etag"], out_info["duration"])
        if status not in (200, 201):
            record.update(status="refused" if status == 409 else "failed", error=f"upload {status}: {str(answer.get('error'))[:100]}")
            return record
        if answer.get("size") != out_bytes:
            record.update(status="failed", error="the bucket holds another size")
            return record
        served = served_as_copy(entry["url"], out_bytes, opener)
        if served:
            record.update(status="unverified", error="; ".join(served))
            return record
        record["status"] = "done"
        return record
    except Exception as e:  # noqa: BLE001 — one track's failure is recorded, the rest go on
        record.update(status="failed", error=str(e)[:200])
        return record
    finally:
        record["took"] = round(time.time() - started, 1)
        for path in (src, dest, dest + ".part"):
            if os.path.exists(path):
                os.remove(path)


def mb(b) -> str:
    return f"{(b or 0) / 1e6:.1f} MB"


def line_of(r: dict) -> str:
    if r.get("status") == "done":
        return f"id {r['id']}: done {mb(r.get('src_bytes'))} -> {mb(r.get('out_bytes'))} ({r.get('saved', 0):.0%}) {r.get('took')}s"
    extra = f" ({r['error']})" if r.get("error") else ""
    return f"id {r['id']}: {r.get('status')}{extra} {r.get('took', '')}s"


# ------------------------------------------------------------------ swapping

def move(site: Site, action: str, ids: list[int], say=log) -> dict:
    """swap / unswap, [SWAP_IDS] at a time: { done: [...], skipped: [[id, why], ...] }."""
    done, skipped = [], []
    key = "swapped" if action == "swap" else "unswapped"
    for i in range(0, len(ids), SWAP_IDS):
        answer = site.post({"action": action, "ids": ids[i:i + SWAP_IDS]})
        done += answer.get(key, [])
        skipped += answer.get("skipped", [])
    for tid, why in skipped:
        say(f"id {tid}: not {key} ({why})")
    say(f"{key}: {len(done)} of {len(ids)}")
    return {"done": done, "skipped": skipped}


def results_in(folder: str) -> list[dict]:
    out = []
    for root, _, files in os.walk(folder):
        for name in sorted(files):
            if name.endswith(".jsonl"):
                with open(os.path.join(root, name), encoding="utf-8") as f:
                    out += [json.loads(line) for line in f if line.strip()]
    return out


def summarize(results: list[dict]) -> str:
    by: dict[str, int] = {}
    for r in results:
        by[r.get("status", "?")] = by.get(r.get("status", "?"), 0) + 1
    done = [r for r in results if r.get("status") == "done"]
    before, after = sum(r.get("src_bytes", 0) for r in done), sum(r.get("out_bytes", 0) for r in done)
    lines = ["### AAC 96", "", "| outcome | tracks |", "|---|---|"] + [f"| {k} | {v} |" for k, v in sorted(by.items())]
    if done:
        lines += ["", f"Converted: {len(done)} tracks, {before / 1e9:.2f} GB -> {after / 1e9:.2f} GB (saved {1 - after / before:.0%})."]
    return "\n".join(lines)


def write_summary(text: str, env=os.environ) -> None:
    path = env.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            f.write(text + "\n")


def write_output(name: str, value: str, env=os.environ) -> None:
    path = env.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            f.write(f"{name}={value}\n")


# ---------------------------------------------------------------------- main

def main(argv: list[str] | None = None, site: Site | None = None, library_tracks=aac96.library_tracks) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("plan")
    p.add_argument("--ids", default="")
    p.add_argument("--count", default=str(DEFAULT_COUNT))
    p.add_argument("--jobs", default=str(DEFAULT_JOBS))
    p.add_argument("--out", default="plan.json")
    p.add_argument("--mode", default="plan", choices=MODES, help="plan: the whole library; a batch stops once full")
    c = sub.add_parser("convert")
    c.add_argument("--plan", default="plan.json")
    c.add_argument("--shard", type=int, default=0)
    c.add_argument("--of", type=int, default=1)
    c.add_argument("--out", default="results.jsonl")
    c.add_argument("--work", default="work")
    s = sub.add_parser("swap")
    s.add_argument("--plan", default="plan.json")
    s.add_argument("--results", default="")
    u = sub.add_parser("unswap")
    u.add_argument("--ids", default="")
    args = ap.parse_args(argv)
    site = site or Site()

    if args.cmd == "plan":
        count = bounded(args.count, DEFAULT_COUNT, MAX_BATCH, "count")
        jobs = bounded(args.jobs, DEFAULT_JOBS, MAX_JOBS, "jobs")
        ids = parse_ids(args.ids)
        tracks = library_tracks()
        library = {str(t["id"]): t for t in tracks if t.get("id") is not None}
        if not ids:
            ids = [int(t["id"]) for t in tracks if aac96.convertible(t) and str(t["id"]).isdigit()]
        ids = ordered(ids, library)
        log(f"mode {args.mode}: {len(ids)} tracks to look at, {math.ceil(len(ids) / STATE_IDS)} state calls, {STATE_CALLS} at once")
        states, complete = states_of(site, ids, enough_for(args.mode, library, count))
        plan = make_plan(states, library, count)
        plan.update(count=count, jobs=jobs, mode=args.mode, looked_at=len(states), candidates=len(ids), complete=complete,
                    at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(plan, f, ensure_ascii=False)
        size = sum(e["size"] for e in plan["todo"])
        left = plan["left"]
        log(f"tracks looked at: {len(states)} of {len(ids)} | " + " | ".join(f"{k}: {v}" for k, v in sorted(plan["counts"].items())))
        if complete:
            totals = (f"left to convert in all: {left['tracks']} tracks, {left['bytes'] / 1e9:.2f} GB of MP3; "
                      f"as AAC {AAC_KBPS} about {left['aac_bytes'] / 1e9:.2f} GB (from the lengths of {left['timed']} of them)")
            more = str(plan["more"])
        else:
            totals = "left to convert in all: not counted (the scan stopped once the batch was full)"
            more = "not counted"
        log(totals)
        log(f"this run: convert {len(plan['todo'])} ({size / 1e9:.2f} GB of MP3), swap ready {len(plan['ready'])}, left for later {more}")
        shards = shards_for(plan, jobs)
        write_output("shards", json.dumps(shards))
        write_output("runners", str(len(shards)))
        write_output("todo", str(len(plan["todo"])))
        write_output("ready", str(len(plan["ready"])))
        write_summary(f"### AAC 96 plan ({args.mode})\n\n{totals}.\n\nThis run: convert {len(plan['todo'])} ({size / 1e9:.2f} GB), "
                      f"ready to swap {len(plan['ready'])}, left for later {more}, on {len(shards)} runners.\n\n"
                      f"Tracks looked at: {len(states)} of {len(ids)}.\n\n"
                      + "\n".join(f"- {k}: {v}" for k, v in sorted(plan["counts"].items())))
        return 0

    if args.cmd == "convert":
        if not 0 <= args.shard < args.of <= MAX_JOBS:
            raise SystemExit("shard: 0 to of-1, of: 1 to 6")
        with open(args.plan, encoding="utf-8") as f:
            plan = json.load(f)
        mine = share(plan["todo"], args.shard, args.of)
        os.makedirs(args.work, exist_ok=True)
        log(f"runner {args.shard + 1} of {args.of}: {len(mine)} tracks")
        results = []
        with open(args.out, "a", encoding="utf-8") as out:
            for n, entry in enumerate(mine, 1):
                r = convert_entry(site, entry, args.work)
                results.append(r)
                out.write(json.dumps(r) + "\n")
                out.flush()
                log(f"[{n}/{len(mine)}] {line_of(r)}")
        write_summary(summarize(results))
        return 0

    if args.cmd == "swap":
        with open(args.plan, encoding="utf-8") as f:
            plan = json.load(f)
        done = [r["id"] for r in results_in(args.results) if r.get("status") == "done"] if args.results else []
        ids = list(dict.fromkeys(done + [e["id"] for e in plan["ready"]]))
        if not ids:
            log("nothing to swap")
            return 0
        moved = move(site, "swap", ids)
        write_summary(f"### AAC 96 swap\n\nSwapped {len(moved['done'])} of {len(ids)} tracks.")
        return 0 if not moved["skipped"] else 1

    if args.cmd == "unswap":
        ids = parse_ids(args.ids)
        if not ids:
            raise SystemExit("unswap: name the tracks (ids)")
        moved = move(site, "unswap", ids)
        write_summary(f"### AAC 96 unswap\n\nBack to their MP3: {len(moved['done'])} of {len(ids)} tracks.")
        return 0 if not moved["skipped"] else 1
    return 2


if __name__ == "__main__":
    sys.exit(main())
