"""Tests for aac96_ci.py and .github/workflows/aac96.yml:
python -m unittest discover -s scripts/audio -v

A server on this machine stands in for the site (/api/admin/audio), the bucket
behind soutalahzan.com and GitHub's token service: an MP3 made with ffmpeg is
converted, streamed up, fetched back and swapped as a run would; the token
never shows in the log but on its mask line; the plan keeps to its caps.
"""
import contextlib
import hashlib
import http.server
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.parse
import urllib.request
import unittest.mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aac96  # noqa: E402
import aac96_ci as ci  # noqa: E402

HAVE_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TOKEN = "eyJ.secret-oidc-token.sig"
OWN = "https://soutalahzan.com/"


def state(i, url, mp3=None, copy=None):
    return {"id": i, "url": url, "mp3": mp3, "copy": copy}


class Pure(unittest.TestCase):
    def test_ids_counts_and_jobs_are_bounded(self):
        self.assertEqual(ci.parse_ids("12, 15 20,12"), [12, 15, 20])
        self.assertEqual(ci.parse_ids(""), [])
        with self.assertRaises(SystemExit):
            ci.parse_ids("12; rm -rf /")
        with self.assertRaises(SystemExit):
            ci.parse_ids("-3")
        self.assertEqual(ci.bounded("", 50, 2000, "count"), 50)
        self.assertEqual(ci.bounded("2000", 50, 2000, "count"), 2000)
        for bad in ("2001", "0", "1e3", "x"):
            with self.assertRaises(SystemExit):
                ci.bounded(bad, 50, 2000, "count")
        self.assertEqual(ci.bounded("6", 4, ci.MAX_JOBS, "jobs"), 6)
        with self.assertRaises(SystemExit):
            ci.bounded("7", 4, ci.MAX_JOBS, "jobs")
        self.assertEqual((ci.DEFAULT_JOBS, ci.MAX_JOBS, ci.MAX_BATCH), (4, 6, 2000))

    def test_lengths_and_bit_rates(self):
        self.assertEqual(ci.length_of("5:30"), 330)
        self.assertEqual(ci.length_of(330), 330)
        self.assertEqual(ci.length_of("330.5"), 330.5)
        self.assertEqual(ci.length_of(None), 0)
        self.assertEqual(ci.estimated_kbps(330 * 128 * 1000 // 8, 330), 128)
        self.assertIsNone(ci.estimated_kbps(1000, 0))

    def test_what_each_track_needs(self):
        mp3 = {"key": "r/a.mp3", "size": 330 * 320 * 125, "etag": "e1"}
        ours = {"ours": True, "sourceEtag": "e1"}
        self.assertEqual(ci.classify(state(1, OWN + "r/a.mp3", mp3), 330), "todo")
        self.assertEqual(ci.classify(state(1, OWN + "r/a.mp3", mp3), 0), "todo")  # length unknown: converted, the probe decides
        self.assertEqual(ci.classify(state(1, OWN + "r/a.mp3", {**mp3, "size": 330 * 128 * 125}), 330), "low")
        self.assertEqual(ci.classify(state(1, OWN + "r/a.mp3", mp3, ours), 330), "ready")
        self.assertEqual(ci.classify(state(1, OWN + "r/a.mp3", mp3, {"ours": True, "sourceEtag": "old"}), 330), "stale copy")
        self.assertEqual(ci.classify(state(1, OWN + "r/a.mp3", mp3, {"ours": False}), 330), "foreign file there")
        self.assertEqual(ci.classify(state(1, OWN + "r/a.m4a", mp3, ours), 330), "swapped")
        self.assertEqual(ci.classify(state(1, OWN + "r/a.mp3", None), 330), "no mp3")
        self.assertEqual(ci.classify(state(1, "https://example.com/a.mp3", mp3), 330), "not ours")

    def test_the_plan_keeps_to_its_count_most_listened_first_each_mp3_once(self):
        big = lambda k, e="e": {"key": k, "size": 300 * 320 * 125, "etag": e}  # noqa: E731
        states = [
            state(1, OWN + "r/1.mp3", big("r/1.mp3")),
            state(2, OWN + "r/2.mp3", big("r/2.mp3")),
            state(3, OWN + "r/2.mp3", big("r/2.mp3")),  # the same file as 2
            state(4, OWN + "r/4.mp3", big("r/4.mp3"), {"ours": True, "sourceEtag": "e"}),
            state(5, OWN + "r/5.mp3", {"key": "r/5.mp3", "size": 300 * 96 * 125, "etag": "e"}),
        ]
        library = {str(i): {"id": i, "duration": "5:00", "listen_count": str(n)} for i, n in [(1, 5), (2, 50), (3, 1), (4, 0), (5, 9)]}
        plan = ci.make_plan(states, library, count=1)
        self.assertEqual([e["id"] for e in plan["todo"]], [2])
        self.assertEqual(plan["more"], 1)
        self.assertEqual([e["id"] for e in plan["ready"]], [4])
        self.assertEqual(plan["counts"], {"todo": 3, "ready": 1, "low": 1})
        # What is left to convert in all, whatever the count: each MP3 once, its size and its AAC 96 size
        self.assertEqual(plan["left"], {"tracks": 2, "bytes": 2 * 300 * 320 * 125, "aac_bytes": 2 * 300 * 96 * 125, "timed": 2})
        plan = ci.make_plan(states, library, count=10)
        self.assertEqual([e["id"] for e in plan["todo"]], [2, 1])
        self.assertEqual(ci.shards_for(plan, 4), [0, 1])
        self.assertEqual(ci.shards_for({"todo": []}, 4), [0])
        self.assertEqual(ci.shards_for({"todo": list(range(100))}, 6), [0, 1, 2, 3, 4, 5])
        self.assertEqual([ci.share(list(range(10)), s, 4) for s in range(4)], [[0, 4, 8], [1, 5, 9], [2, 6], [3, 7]])

    def test_the_summary_says_counts_and_sizes_only(self):
        text = ci.summarize([
            {"id": 1, "status": "done", "src_bytes": 10_000_000, "out_bytes": 3_000_000},
            {"id": 2, "status": "kept"},
            {"id": 3, "status": "failed", "error": "x"},
        ])
        self.assertIn("| done | 1 |", text)
        self.assertIn("saved 70%", text)


# ------------------------------------------------------- reading the states

BIG = 300 * 320 * 125  # an MP3 of 5 minutes at 320 kbps


class FakeStates:
    """The site's "state" calls, answered here: how many at once, and which."""

    def __init__(self, kind=lambda i: "todo", pause=0.02):
        self.kind, self.pause = kind, pause
        self.calls, self.now, self.most = [], 0, 0
        self.lock = threading.Lock()

    def post(self, body):
        assert body["action"] == "state" and 1 <= len(body["ids"]) <= ci.STATE_IDS
        with self.lock:
            self.calls.append(body["ids"])
            self.now += 1
            self.most = max(self.most, self.now)
        import time
        time.sleep(self.pause)
        with self.lock:
            self.now -= 1
        out = []
        for i in body["ids"]:
            key = f"r/{i}.mp3"
            k = self.kind(i)
            mp3 = {"key": key, "size": BIG if k != "low" else 300 * 96 * 125, "etag": "e"}
            copy = {"ours": True, "sourceEtag": "e"} if k == "ready" else None
            out.append(state(i, OWN + key, mp3, copy))
        return {"tracks": out}


def library_of(n):
    """n tracks of ours, 5 minutes each, listened to in no simple order."""
    return [{"id": i, "file_url": f"{OWN}r/{i}.mp3", "duration": "5:00", "listen_count": str((i * 7919) % 10007)} for i in range(1, n + 1)]


class Scan(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.out = os.path.join(self.tmp, "plan.json")

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def plan(self, site, library, *args):
        lines = []
        with unittest.mock.patch.object(ci, "log", lambda *p: lines.append(" ".join(map(str, p)))), \
                unittest.mock.patch.dict(os.environ, {"GITHUB_OUTPUT": "", "GITHUB_STEP_SUMMARY": ""}):
            ci.main(["plan", "--out", self.out, *args], site=site, library_tracks=lambda: library)
        with open(self.out, encoding="utf-8") as f:
            return json.load(f), lines

    def test_four_calls_at_once_at_most_in_order_with_a_line_every_ten(self):
        self.assertEqual((ci.STATE_CALLS, ci.PROGRESS_EVERY, ci.STATE_IDS), (4, 10, 100))
        site = FakeStates()
        ids = list(range(1, 2501))
        lines = []
        states, complete = ci.states_of(site, ids, calls=50, say=lines.append)  # asked for 50: still 4
        self.assertTrue(complete)
        self.assertEqual(site.most, 4)
        self.assertEqual(len(site.calls), 25)
        self.assertEqual([s["id"] for s in states], ids)  # in the order asked, whatever came back first
        self.assertEqual(lines, ["state: 10/25 calls, 1000 tracks", "state: 20/25 calls, 2000 tracks", "state: 25/25 calls, 2500 tracks"])
        self.assertEqual(ci.states_of(site, []), ([], True))

    def test_the_lines_are_flushed_as_they_are_printed(self):
        with unittest.mock.patch("builtins.print") as printed:
            ci.states_of(FakeStates(pause=0), list(range(1, 1001)))
        self.assertTrue(printed.call_args_list)
        for call in printed.call_args_list:
            self.assertIs(call.kwargs.get("flush"), True)

    def test_a_failed_call_stops_the_scan(self):
        class Broken(FakeStates):
            def post(self, body):
                if body["ids"][0] > 500:
                    raise RuntimeError("state: 503 x")
                return super().post(body)
        site = Broken(pause=0.01)
        with self.assertRaises(RuntimeError):
            ci.states_of(site, list(range(1, 3001)), say=lambda *_: None)
        self.assertLess(len(site.calls), 30)

    def test_plan_reads_the_whole_library_and_says_what_is_left_in_all(self):
        library = library_of(2000)
        site = FakeStates(kind=lambda i: "low" if i % 10 == 0 else "todo", pause=0)
        plan, lines = self.plan(site, library, "--mode", "plan", "--count", "50")
        self.assertEqual(len(site.calls), 20)
        self.assertTrue(plan["complete"])
        self.assertEqual((plan["looked_at"], plan["candidates"]), (2000, 2000))
        self.assertEqual(plan["counts"], {"todo": 1800, "low": 200})
        self.assertEqual(plan["left"]["tracks"], 1800)
        self.assertEqual(plan["left"]["bytes"], 1800 * BIG)
        self.assertEqual(len(plan["todo"]), 50)
        self.assertEqual(plan["more"], 1750)
        self.assertIn(f"left to convert in all: 1800 tracks, {1800 * BIG / 1e9:.2f} GB of MP3; as AAC 96 about "
                      f"{1800 * 300 * 96 * 125 / 1e9:.2f} GB (from the lengths of 1800 of them)", lines)
        self.assertIn(f"this run: convert 50 ({50 * BIG / 1e9:.2f} GB of MP3), swap ready 0, left for later 1750", lines)

    def test_a_batch_stops_once_full_and_takes_the_most_listened_of_all(self):
        library = library_of(2000)
        everything, _ = self.plan(FakeStates(pause=0), library, "--mode", "plan", "--count", "50")
        for mode in ("convert", "convert-swap"):
            site = FakeStates()
            plan, lines = self.plan(site, library, "--mode", mode, "--count", "50")
            # One call of 100 holds the 50: it and the 3 started with it, no more
            self.assertLessEqual(len(site.calls), 1 + ci.STATE_CALLS - 1, mode)
            self.assertFalse(plan["complete"])
            self.assertEqual([e["id"] for e in plan["todo"]], [e["id"] for e in everything["todo"]], mode)
            self.assertIn("left to convert in all: not counted (the scan stopped once the batch was full)", lines)
            self.assertTrue(any(line.startswith("this run: convert 50 ") and line.endswith("left for later not counted") for line in lines))
        # A batch of 250 needs 3 calls: then it stops
        site = FakeStates()
        plan, _ = self.plan(site, library, "--mode", "convert", "--count", "250")
        self.assertLessEqual(len(site.calls), 3 + ci.STATE_CALLS - 1)
        self.assertEqual(len(plan["todo"]), 250)

    def test_a_batch_counts_only_what_it_takes(self):
        # The 300 most listened are at 160 kbps or less: the batch reads on past them
        library = library_of(2000)
        order = ci.ordered([t["id"] for t in library], {str(t["id"]): t for t in library})
        low = set(order[:300])
        site = FakeStates(kind=lambda i: "low" if i in low else "todo")
        plan, _ = self.plan(site, library, "--mode", "convert", "--count", "50")
        self.assertEqual(len(plan["todo"]), 50)
        self.assertTrue({e["id"] for e in plan["todo"]}.isdisjoint(low))
        self.assertLessEqual(len(site.calls), 4 + ci.STATE_CALLS - 1)
        # swap: it reads on until it has [count] ready to swap
        ready = set(order[1000:1010])
        site = FakeStates(kind=lambda i: "ready" if i in ready else "todo")
        plan, _ = self.plan(site, library, "--mode", "swap", "--count", "10")
        self.assertEqual(sorted(e["id"] for e in plan["ready"]), sorted(ready))
        self.assertLessEqual(len(site.calls), 11 + ci.STATE_CALLS - 1)
        self.assertFalse(plan["complete"])
        # Not enough anywhere: every call made, and it says so
        site = FakeStates(kind=lambda i: "todo")
        plan, _ = self.plan(site, library, "--mode", "swap", "--count", "10")
        self.assertEqual(len(site.calls), 20)
        self.assertTrue(plan["complete"])

    def test_the_mode_is_one_of_four(self):
        with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
            ci.main(["plan", "--mode", "unswap"], site=FakeStates())


# ----------------------------------------------------------- the fake world

class World:
    """The bucket, the site's endpoint and GitHub's token service, on 127.0.0.1."""

    def __init__(self):
        self.files = {}  # key → (bytes, content-type, etag)
        self.tracks = {}  # id → file_url
        self.puts = []
        self.posts = []
        self.put_status = None  # to answer every PUT with this instead
        self.auth_seen = set()
        world = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def answer(self, status, body=b"", headers=None):
                self.send_response(status)
                for k, v in (headers or {}).items():
                    self.send_header(k, v)
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                url = urllib.parse.urlsplit(self.path)
                if url.path == "/token":
                    q = urllib.parse.parse_qs(url.query)
                    ok = self.headers.get("authorization") == "bearer request-token" and q.get("audience") == [ci.AUDIENCE]
                    return self.answer(200 if ok else 403, json.dumps({"value": TOKEN}).encode())
                key = urllib.parse.unquote(url.path[len("/files/"):])
                if key not in world.files:
                    return self.answer(404)
                data, kind, etag = world.files[key]
                rng = self.headers.get("range")
                if rng:
                    start, end = re.match(r"bytes=(\d+)-(\d*)", rng).groups()
                    start, end = int(start), min(int(end) if end else len(data) - 1, len(data) - 1)
                    return self.answer(206, data[start:end + 1], {"content-type": kind, "etag": f'"{etag}"', "content-range": f"bytes {start}-{end}/{len(data)}"})
                return self.answer(200, data, {"content-type": kind, "etag": f'"{etag}"'})

            def authorized(self):
                world.auth_seen.add(self.headers.get("authorization"))
                return self.headers.get("authorization") == f"Bearer {TOKEN}"

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["content-length"])))
                world.posts.append(body)
                if not self.authorized():
                    return self.answer(403, b'{"error":"forbidden"}')
                if body["action"] in ("swap", "unswap"):
                    key = "swapped" if body["action"] == "swap" else "unswapped"
                    done = []
                    for i in body["ids"]:
                        url = world.tracks.get(i, "")
                        if body["action"] == "swap" and url.endswith(".mp3"):
                            world.tracks[i] = url[:-4] + ".m4a"
                            done.append(i)
                        elif body["action"] == "unswap" and url.endswith(".m4a"):
                            world.tracks[i] = url[:-4] + ".mp3"
                            done.append(i)
                    return self.answer(200, json.dumps({key: done, "skipped": [[i, "no"] for i in body["ids"] if i not in done]}).encode())
                if body["action"] == "state":
                    out = []
                    for i in body["ids"]:
                        url = world.tracks[i]
                        key = urllib.parse.unquote(url[len(OWN):])
                        f = world.files.get(key)
                        out.append(state(i, url, f and {"key": key, "size": len(f[0]), "etag": f[2]}))
                    return self.answer(200, json.dumps({"tracks": out}).encode())
                return self.answer(400, b'{"error":"unknown action"}')

            def do_PUT(self):
                if not self.authorized():
                    return self.answer(403, b'{"error":"forbidden"}')
                if "content-length" not in self.headers or self.headers.get("transfer-encoding"):
                    return self.answer(411, b'{"error":"content-length required"}')
                data = self.rfile.read(int(self.headers["content-length"]))
                key = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)["key"][0]
                world.puts.append({"key": key, "size": len(data), "headers": {k.lower(): v for k, v in self.headers.items()}})
                if world.put_status:
                    return self.answer(world.put_status, b'{"error":"something else is there"}')
                if hashlib.sha256(data).hexdigest() != self.headers["x-sha256"]:
                    return self.answer(400, b'{"error":"bad sha"}')
                world.files[key[:-4] + ".m4a"] = (data, "audio/mp4", "copyetag")
                return self.answer(201, json.dumps({"key": key[:-4] + ".m4a", "size": len(data), "etag": "copyetag"}).encode())

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def opener(self, req, timeout=None):
        """urlopen, with soutalahzan.com's files served from here."""
        url = req.full_url
        if url.startswith(OWN):
            url = f"{self.base}/files/{url[len(OWN):]}"
        moved = urllib.request.Request(url, data=req.data, headers=dict(req.header_items()), method=req.get_method())
        return urllib.request.urlopen(moved, timeout=timeout)

    def site(self, say):
        env = {"ACTIONS_ID_TOKEN_REQUEST_URL": f"{self.base}/token?x=1", "ACTIONS_ID_TOKEN_REQUEST_TOKEN": "request-token"}
        return ci.Site(endpoint=f"{self.base}/api/admin/audio", env=env, opener=self.opener, say=say, wait=lambda s: None)


def make_mp3(path, kbps=192, seconds=8):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}",
                    "-ac", "2", "-c:a", "libmp3lame", "-b:a", f"{kbps}k", path], check=True)
    with open(path, "rb") as f:
        return f.read()


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not installed")
class EndToEnd(unittest.TestCase):
    def setUp(self):
        self.world = World()
        self.tmp = tempfile.mkdtemp()
        self.lines = []
        self.site = self.world.site(self.lines.append)
        self.mp3 = make_mp3(os.path.join(self.tmp, "src.mp3"))
        self.key = "باسم الكربلائي/يا حسين.mp3"
        self.world.files[self.key] = (self.mp3, "audio/mpeg", "mp3etag")
        self.world.tracks[7] = OWN + urllib.parse.quote(self.key)
        self.entry = {"id": 7, "url": self.world.tracks[7], "key": self.key, "size": len(self.mp3), "etag": "mp3etag", "seconds": 8, "listens": 3}
        self.work = os.path.join(self.tmp, "work")
        os.makedirs(self.work)

    def tearDown(self):
        self.world.close()
        shutil.rmtree(self.tmp)

    def convert(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            record = ci.convert_entry(self.site, self.entry, self.work, self.world.opener)
            print(ci.line_of(record))
        self.lines += out.getvalue().splitlines()
        return record

    def test_a_track_is_converted_streamed_up_and_fetched_back(self):
        record = self.convert()
        self.assertEqual(record["status"], "done", record)
        self.assertGreater(record["saved"], 0.3)
        put = self.world.puts[0]
        self.assertEqual(put["key"], self.key)
        self.assertEqual(put["headers"]["content-type"], "audio/mp4")
        self.assertEqual(put["headers"]["x-source-etag"], "mp3etag")
        self.assertEqual(int(put["headers"]["content-length"]), put["size"])
        copy = self.world.files["باسم الكربلائي/يا حسين.m4a"][0]
        self.assertEqual(copy[4:8], b"ftyp")
        self.assertEqual(os.listdir(self.work), [], "nothing left on the runner")
        # The swap that follows
        moved = ci.move(self.site, "swap", [7], say=self.lines.append)
        self.assertEqual(moved["done"], [7])
        self.assertTrue(self.world.tracks[7].endswith(".m4a"))

    def test_the_token_shows_only_on_its_mask_line_and_the_log_names_no_file(self):
        self.convert()
        ci.move(self.site, "swap", [7], say=self.lines.append)
        self.assertIn(f"::add-mask::{TOKEN}", self.lines)
        self.assertEqual(self.lines[0], f"::add-mask::{TOKEN}", "masked before anything else")
        leaks = [line for line in self.lines if TOKEN in line and not line.startswith("::add-mask::")]
        self.assertEqual(leaks, [])
        joined = "\n".join(self.lines)
        self.assertNotIn("soutalahzan.com", joined)
        self.assertNotIn("حسين", joined)
        self.assertEqual(self.world.auth_seen, {f"Bearer {TOKEN}"})

    def test_an_mp3_that_is_not_the_one_in_the_plan_is_not_converted(self):
        self.entry["etag"] = "an-older-etag"
        record = self.convert()
        self.assertEqual(record["status"], "changed")
        self.assertEqual(self.world.puts, [])

    def test_a_refused_upload_is_said_and_not_swapped(self):
        self.world.put_status = 409
        record = self.convert()
        self.assertEqual(record["status"], "refused")
        self.assertIn("something else is there", record["error"])

    def test_an_mp3_at_160_kbps_or_less_is_kept(self):
        low = make_mp3(os.path.join(self.tmp, "low.mp3"), kbps=128)
        self.world.files[self.key] = (low, "audio/mpeg", "mp3etag")
        record = self.convert()
        self.assertEqual(record["status"], "kept")
        self.assertEqual(self.world.puts, [])

    def test_the_plan_from_the_bucket_and_its_outputs(self):
        outputs = os.path.join(self.tmp, "outputs")
        plan_path = os.path.join(self.tmp, "plan.json")
        library = [{"id": 7, "file_url": self.world.tracks[7], "duration": "0:08", "listen_count": "3"},
                   {"id": 8, "file_url": "https://example.com/x.mp3", "duration": "1:00"}]
        env = {"GITHUB_OUTPUT": outputs}
        with unittest.mock.patch.dict(os.environ, env), contextlib.redirect_stdout(io.StringIO()):
            ci.main(["plan", "--count", "10", "--jobs", "4", "--out", plan_path], site=self.site, library_tracks=lambda: library)
        with open(plan_path, encoding="utf-8") as f:
            plan = json.load(f)
        self.assertEqual([e["id"] for e in plan["todo"]], [7])
        with open(outputs, encoding="utf-8") as f:
            self.assertEqual(f.read().split(), ["shards=[0]", "runners=1", "todo=1", "ready=0"])
        self.assertEqual(self.world.posts[0], {"action": "state", "ids": [7]})


class Moves(unittest.TestCase):
    def test_twenty_tracks_a_call_and_unswap_needs_ids(self):
        calls = []

        class FakeSite:
            def post(self, body):
                calls.append(body)
                return {"swapped": body["ids"], "skipped": []}

        moved = ci.move(FakeSite(), "swap", list(range(1, 46)), say=lambda *_: None)
        self.assertEqual([len(c["ids"]) for c in calls], [20, 20, 5])
        self.assertEqual(len(moved["done"]), 45)
        with self.assertRaises(SystemExit):
            ci.main(["unswap", "--ids", ""], site=FakeSite())


# -------------------------------------------------------------- the workflow

try:
    import yaml
except ImportError:  # not on every machine: the workflow's checks are then skipped
    yaml = None


@unittest.skipUnless(yaml, "PyYAML not installed")
class Workflow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(os.path.join(ROOT, ".github", "workflows", "aac96.yml"), encoding="utf-8") as f:
            cls.text = f.read()
        cls.flow = yaml.safe_load(cls.text)
        cls.on = cls.flow.get("on", cls.flow.get(True))

    def test_started_by_hand_only_one_run_at_a_time(self):
        self.assertEqual(list(self.on), ["workflow_dispatch"])
        self.assertEqual(self.flow["concurrency"], {"group": "aac96", "cancel-in-progress": False})
        inputs = self.on["workflow_dispatch"]["inputs"]
        self.assertEqual(inputs["mode"]["default"], "plan")
        self.assertEqual(inputs["jobs"]["options"], ["1", "2", "3", "4", "5", "6"])
        self.assertEqual(inputs["jobs"]["default"], "4")
        self.assertEqual(inputs["count"]["default"], "50")

    def test_plan_has_an_hour_and_is_told_the_mode(self):
        plan = self.flow["jobs"]["plan"]
        self.assertEqual(plan["timeout-minutes"], 60)
        step = next(s for s in plan["steps"] if s.get("id") == "plan")
        self.assertEqual(step["env"]["MODE"], "${{ inputs.mode }}")
        self.assertIn('plan --mode "$MODE" ', step["run"])

    def test_least_permissions_and_runners_bounded(self):
        self.assertEqual(self.flow["permissions"], {})
        for name, job in self.flow["jobs"].items():
            self.assertEqual(job.get("permissions"), {"contents": "read", "id-token": "write"}, name)
            self.assertLessEqual(job["timeout-minutes"], 340, name)
        convert = self.flow["jobs"]["convert"]
        self.assertLessEqual(convert["strategy"]["max-parallel"], 6)
        self.assertFalse(convert["strategy"]["fail-fast"])

    def test_actions_pinned_and_no_credentials_kept(self):
        for name, job in self.flow["jobs"].items():
            for step in job["steps"]:
                if "uses" in step:
                    self.assertRegex(step["uses"], r"^actions/[a-z-]+@[0-9a-f]{40}$", name)
                    if step["uses"].startswith("actions/checkout@"):
                        self.assertEqual(step["with"]["persist-credentials"], False, name)

    def test_inputs_reach_the_scripts_only_through_the_environment(self):
        # ${{ … }} inside run: would put what someone typed into the shell itself
        for name, job in self.flow["jobs"].items():
            for step in job["steps"]:
                self.assertNotIn("${{", step.get("run", ""), f"{name}: {step.get('name')}")
        self.assertNotIn("secrets.", self.text)
