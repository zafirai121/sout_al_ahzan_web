"""Tests for batch_lyrics.py: python -m unittest discover -s scripts -p "test_batch_lyrics.py" -v

The database and Gemini are stood in for here; nothing is sent anywhere. The
database refuses what the real one does (supabase/migrations/add_synced_lyrics.sql):
synced_lyrics is null or a list.
"""
import contextlib
import io
import os
import sys
import types
import unittest
from unittest import mock

import requests


class APIError(Exception):
    def __init__(self, code):
        super().__init__(f"{code} internal words")
        self.code = code


class ClientError(APIError):
    pass


class ServerError(APIError):
    pass


# Gemini's own package need not be installed to run these
genai = types.ModuleType("google.genai")
genai.errors = types.SimpleNamespace(APIError=APIError, ClientError=ClientError, ServerError=ServerError)
genai.types = types.SimpleNamespace()
genai.Client = lambda api_key: object()
google = types.ModuleType("google")
google.genai = genai

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.dont_write_bytecode = True
with mock.patch.dict(sys.modules, {"google": google, "google.genai": genai}):
    import batch_lyrics as batch  # noqa: E402

POEM = "يا حسين\nيا مظلوم"
UNITS = ["يا حسين", "يا مظلوم"]
TIMED = [{"time": 3, "text": "يا حسين"}]
HEARD = [{"time": "00:03", "line": 1}, {"time": "00:09", "line": 2}]


def track(i, **extra):
    return {"id": i, "title": f"t{i}", "file_url": f"https://soutalahzan.com/{i}.mp3", "duration": "4:10", "lyrics": POEM,
            "lyrics_status": "none", "lyrics_sync_source": None, "synced_lyrics": None, **extra}


def refusal():
    res = requests.Response()
    res.status_code = 400
    return requests.HTTPError("400: internal_constraint_name", response=res)


class Database:
    """The table in memory. [refuse]: an error to raise for a change, or None."""

    def __init__(self, rows, refuse=lambda fields: None):
        self.rows = {row["id"]: row for row in rows}
        self.refuse = refuse
        self.changes = []

    def get(self, path):
        return [dict(row) for row in self.rows.values()]

    def patch(self, path, fields):
        row = self.rows[int(path.split("id=eq.")[1].split("&")[0])]
        self.changes.append((row["id"], fields["lyrics_status"]))
        mark = fields.get("synced_lyrics")
        error = refusal() if mark is not None and not isinstance(mark, list) else self.refuse(fields)
        if error:
            raise error
        if row["lyrics_status"] != path.split("lyrics_status=eq.")[1]:
            return []
        row.update(fields)
        return [row]


class Batch(unittest.TestCase):
    def run_batch(self, db, answers, *args):
        """Runs the script on [db]; [answers]: what Gemini gives each time it is asked (an error is raised)."""
        answers = iter(answers)

        def align(*_):
            answer = next(answers)
            if isinstance(answer, Exception):
                raise answer
            return answer

        env = {"SUPABASE_URL": "https://x.supabase.co", "SUPABASE_SERVICE_ROLE_KEY": "s", "GEMINI_API_KEY": "k"}
        said = io.StringIO()
        with mock.patch.dict(os.environ, env), mock.patch.object(batch, "Supabase", lambda *_: db), \
                mock.patch.object(batch, "download", lambda *_: ("audio", "audio/mpeg")), mock.patch.object(batch, "align", align), \
                mock.patch.object(batch.time, "sleep", lambda _: None), mock.patch.object(sys, "argv", ["batch_lyrics.py", *args]), \
                contextlib.redirect_stdout(said):
            batch.main()
        self.assertNotIn("internal", said.getvalue())
        return said.getvalue()

    def test_a_refusal_is_kept_as_the_database_takes_it_and_the_rest_go_on(self):
        db = Database([track(1), track(2), track(3)])
        said = self.run_batch(db, [batch.Refused("stopped: RECITATION"), ClientError(400), HEARD])
        mark = [{"failed": batch.text_key(UNITS)}]
        for i in (1, 2):
            self.assertEqual((db.rows[i]["lyrics_status"], db.rows[i]["synced_lyrics"]), ("failed", mark))
        self.assertEqual(db.rows[3]["lyrics_status"], "done")
        self.assertIn("Done: 1 timed, 2 failed, 0 skipped", said)

    def test_the_accounts_own_fault_is_not_the_tracks_failure(self):
        for code in (401, 402, 403, 404):
            db = Database([track(1)])
            said = self.run_batch(db, [ClientError(code)])
            self.assertEqual((db.rows[1]["lyrics_status"], db.rows[1]["synced_lyrics"]), ("none", None), code)
            self.assertIn("0 failed, 1 skipped", said)

    def test_a_refused_save_leaves_no_track_locked_and_the_rest_go_on(self):
        def once(status, error):
            left = [error]
            return lambda fields: left.pop() if left and fields["lyrics_status"] == status else None

        for error in (refusal(), requests.ConnectionError("internal")):
            # The mark of a failure
            db = Database([track(1), track(2)], once("failed", error))
            self.run_batch(db, [batch.Refused("no line heard"), HEARD])
            self.assertEqual([db.rows[i]["lyrics_status"] for i in (1, 2)], ["none", "done"])
            # The lines timed
            db = Database([track(1), track(2)], once("done", error))
            self.run_batch(db, [HEARD, HEARD])
            self.assertEqual([db.rows[i]["lyrics_status"] for i in (1, 2)], ["none", "done"])
            # Given back after the network failed
            db = Database([track(1), track(2)], once("none", error))
            self.run_batch(db, [OSError("internal"), HEARD])
            self.assertEqual([db.rows[i]["lyrics_status"] for i in (1, 2)], ["none", "done"])
            # Timed again (--force) and failed: the lines timed before stay
            db = Database([track(1, lyrics_status="done", synced_lyrics=TIMED)], once("done", error))
            self.run_batch(db, [batch.Refused("no line heard")], "--force")
            self.assertEqual((db.rows[1]["lyrics_status"], db.rows[1]["synced_lyrics"]), ("done", TIMED))

    def test_a_database_that_takes_nothing_is_tried_twice_only(self):
        db = Database([track(1), track(2)], lambda fields: None if fields["lyrics_status"] == "processing" else refusal())
        self.run_batch(db, [batch.Refused("no line heard"), HEARD])
        self.assertEqual([status for i, status in db.changes if i == 1], ["processing", "failed", "none"])
        self.assertEqual(db.changes[3], (2, "processing"))


if __name__ == "__main__":
    unittest.main()
