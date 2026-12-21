"""Tests for aac96.py: python -m unittest discover -s scripts/audio -v

The end-to-end ones make small MP3s with ffmpeg (one with a cover inside, one
mono, one already at 128 kbps), serve them from this machine with HTTP Range,
and convert them as the pilot would, a stopped download and a rerun included.
"""
import http.server
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aac96  # noqa: E402

HAVE_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))


def track(i, url, listens=0, duration="0:10"):
    return {"id": str(i), "title": f"t{i}", "reciter_name": "r", "file_url": url, "listen_count": str(listens), "duration": duration}


class Pure(unittest.TestCase):
    def test_fetchable_encodes_arabic_and_spaces_once(self):
        self.assertEqual(
            aac96.fetchable("https://soutalahzan.com/a b/باسم.mp3"),
            "https://soutalahzan.com/a%20b/%D8%A8%D8%A7%D8%B3%D9%85.mp3",
        )
        self.assertEqual(aac96.fetchable("https://soutalahzan.com/a%20b.mp3"), "https://soutalahzan.com/a%20b.mp3")

    def test_seconds(self):
        self.assertEqual(aac96.seconds("5:30"), 330)
        self.assertEqual(aac96.seconds("1:02:03"), 3723)
        self.assertEqual(aac96.seconds(""), 0)
        self.assertEqual(aac96.seconds("x:10"), 0)

    def test_pick_only_our_mp3s_most_listened_then_a_fixed_draw(self):
        lib = [track(i, f"https://soutalahzan.com/a/{i}.mp3", listens=i) for i in range(1, 201)]
        lib += [track(500, "https://soutalahzan.com/a/x.m4a", 9999), track(501, "https://other.example/x.mp3", 9999)]
        a = aac96.pick(lib, 10)
        b = aac96.pick(list(reversed(lib)), 10)
        self.assertEqual(len(a), 10)
        self.assertEqual([t["id"] for t in a[:4]], ["200", "199", "198", "197"])  # 40% the most listened
        self.assertEqual({t["id"] for t in a}, {t["id"] for t in b})  # the same draw whatever the order
        self.assertFalse({"500", "501"} & {t["id"] for t in a})
        self.assertEqual(len(aac96.pick(lib, None)), 200)

    def test_check_tells_a_cut_file_from_a_wrong_mp3_header(self):
        info = {"codec": "aac", "video": 0, "streams": 1, "duration": 100.0, "kbps": 96}
        orig_probe, orig_moov = aac96.probe, aac96.moov_first
        aac96.probe, aac96.moov_first = (lambda p: info), (lambda p: True)
        try:
            _, problems, warnings = aac96.check({"duration": 160.0}, "x", 0)
            self.assertTrue(problems and "shorter" in problems[0])
            _, problems, warnings = aac96.check({"duration": 160.0}, "x", 100)  # the library says 1:40
            self.assertEqual(problems, [])
            self.assertTrue(warnings)
            _, problems, warnings = aac96.check({"duration": 100.4}, "x", 100)
            self.assertEqual((problems, warnings), ([], []))
        finally:
            aac96.probe, aac96.moov_first = orig_probe, orig_moov

    def test_state_keeps_the_last_line_and_skips_a_cut_one(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "state.jsonl")
            with open(p, "w", encoding="utf-8") as f:
                f.write(json.dumps({"id": "1", "status": "failed"}) + "\n")
                f.write(json.dumps({"id": "1", "status": "done"}) + "\n")
                f.write('{"id": "2", "sta')  # stopped while writing
            s = aac96.State(p)
            self.assertTrue(s.finished("1"))
            self.assertFalse(s.finished("2"))


class RangeHandler(http.server.SimpleHTTPRequestHandler):
    """Static files with HTTP Range (206), and a log of what was asked."""
    requests = []

    def log_message(self, *a):
        pass

    def do_GET(self):
        path = self.translate_path(self.path)
        RangeHandler.requests.append((self.path, self.headers.get("range")))
        if not os.path.isfile(path):
            self.send_error(404)
            return
        size = os.path.getsize(path)
        start = 0
        rng = self.headers.get("range")
        if rng and rng.startswith("bytes="):
            start = int(rng[6:].split("-")[0])
            if start >= size:
                self.send_response(416)
                self.end_headers()
                return
            self.send_response(206)
            self.send_header("content-range", f"bytes {start}-{size - 1}/{size}")
        else:
            self.send_response(200)
        self.send_header("content-length", str(size - start))
        self.end_headers()
        with open(path, "rb") as f:
            f.seek(start)
            shutil.copyfileobj(f, self.wfile)


def chapters_of(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-print_format", "json", "-show_chapters", path],
                         capture_output=True, text=True, check=True)
    return json.loads(out.stdout or "{}").get("chapters", [])


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args], check=True)


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not installed")
class EndToEnd(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        www = os.path.join(cls.tmp, "www", "user_uploads", "باسم الكربلائي")
        os.makedirs(www)
        cover = os.path.join(cls.tmp, "cover.png")
        ffmpeg("-f", "lavfi", "-i", "color=c=gold:s=600x600", "-frames:v", "1", cover)
        # Chapter marks, as some of the library's MP3s carry (an MP4 would get a second, text track)
        chapters = os.path.join(cls.tmp, "chapters.txt")
        with open(chapters, "w", encoding="utf-8") as f:
            f.write(";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=6000\ntitle=1\n"
                    "[CHAPTER]\nTIMEBASE=1/1000\nSTART=6000\nEND=12000\ntitle=2\n")
        # 1: stereo 192 kbps with its cover and chapters inside; 2: mono 192 kbps; 3: already 128 kbps
        ffmpeg("-f", "lavfi", "-i", "sine=f=440:d=12", "-i", cover, "-i", chapters, "-ac", "2", "-map", "0:a", "-map", "1:v",
               "-map_chapters", "2", "-c:a", "libmp3lame", "-b:a", "192k", "-c:v", "png", "-disposition:v", "attached_pic",
               "-id3v2_version", "3", "-metadata", "title=مقطع", os.path.join(www, "قصيدة 1.mp3"))
        ffmpeg("-f", "lavfi", "-i", "sine=f=330:d=8", "-ac", "1", "-c:a", "libmp3lame", "-b:a", "192k", os.path.join(www, "two.mp3"))
        ffmpeg("-f", "lavfi", "-i", "sine=f=220:d=6", "-ac", "2", "-c:a", "libmp3lame", "-b:a", "128k", os.path.join(www, "three.mp3"))
        root = os.path.join(cls.tmp, "www")
        handler = lambda *a, **k: RangeHandler(*a, directory=root, **k)  # noqa: E731
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{cls.server.server_port}/user_uploads/باسم الكربلائي/"
        cls.entries = [
            aac96.plan_entry(track(1, base + "قصيدة 1.mp3", duration="0:12")),
            aac96.plan_entry(track(2, base + "two.mp3", duration="0:08")),
            aac96.plan_entry(track(3, base + "three.mp3", duration="0:06")),
            aac96.plan_entry(track(4, base + "missing.mp3")),
        ]
        cls.www = www

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_pilot_converts_checks_resumes_and_reports(self):
        out = os.path.join(self.tmp, "out")
        os.makedirs(os.path.join(out, "originals"))
        # A download stopped halfway: carried on with a Range request
        with open(os.path.join(self.www, "قصيدة 1.mp3"), "rb") as f:
            whole = f.read()
        with open(os.path.join(out, "originals", "1.mp3.part"), "wb") as f:
            f.write(whole[: len(whole) // 2])
        RangeHandler.requests.clear()
        state = aac96.run(out, self.entries, jobs=2, keep_originals=False, min_kbps=160, log=lambda *_: None)
        r = state.records
        self.assertEqual(r["1"]["status"], "done", r["1"])
        self.assertEqual(r["2"]["status"], "done", r["2"])
        self.assertEqual(r["3"]["status"], "kept")
        self.assertEqual(r["4"]["status"], "failed")
        self.assertIn("404", r["4"]["error"])
        self.assertIn(f"bytes={len(whole) // 2}-", [h for _, h in RangeHandler.requests])
        self.assertEqual(r["1"]["src_bytes"], len(whole))
        self.assertEqual(r["1"]["src_pictures"], 1)
        self.assertEqual(len(chapters_of(os.path.join(self.www, "قصيدة 1.mp3"))), 2)

        one = os.path.join(out, "aac", "1.m4a")
        info = aac96.probe(one)
        self.assertEqual((info["codec"], info["video"], info["channels"]), ("aac", 0, 2))
        self.assertEqual((info["streams"], chapters_of(one)), (1, []))  # the chapters go with the cover
        self.assertTrue(aac96.moov_first(one))
        self.assertLess(abs(info["duration"] - 12), 0.5)
        self.assertLess(r["1"]["out_bytes"], r["1"]["src_bytes"] * 0.6)
        mono = aac96.probe(os.path.join(out, "aac", "2.m4a"))
        self.assertEqual(mono["channels"], 1)
        self.assertLessEqual(mono["kbps"], 72)  # 64 kbps for a single channel
        self.assertFalse(os.path.exists(os.path.join(out, "aac", "3.m4a")))
        # The downloads go once converted; the website's files are never touched
        self.assertEqual(os.listdir(os.path.join(out, "originals")), [])

        # Again: the finished stay finished, the failed one is tried again
        RangeHandler.requests.clear()
        state = aac96.run(out, self.entries, jobs=2, keep_originals=False, min_kbps=160, log=lambda *_: None)
        asked = [p for p, _ in RangeHandler.requests]
        self.assertEqual(len(asked), 1)
        self.assertTrue(asked[0].endswith("missing.mp3"))

        summary = aac96.report(out, self.entries, state, None)
        self.assertEqual((summary["done"], summary["kept_low_bitrate"], summary["failed"]), (2, 1, 1))
        self.assertGreater(summary["saved_share"], 0.4)
        with open(os.path.join(out, "report", "compare.html"), encoding="utf-8") as f:
            page = f.read()
        self.assertIn('src="../aac/1.m4a"', page)
        self.assertIn("%D9%82%D8%B5%D9%8A%D8%AF%D8%A9%201.mp3", page)  # the original, fetchable
        self.assertTrue(os.path.exists(os.path.join(out, "report", "results.csv")))

    def test_moov_first_false_without_faststart(self):
        path = os.path.join(self.tmp, "slow.m4a")
        ffmpeg("-f", "lavfi", "-i", "sine=d=3", "-c:a", "aac", "-b:a", "96k", path)
        self.assertFalse(aac96.moov_first(path))


if __name__ == "__main__":
    unittest.main()
