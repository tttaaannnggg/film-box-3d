"""tools/check_batch.py on small fixture repos: python3 -m unittest discover -s tests"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools"))
import check_batch  # noqa: E402

TODAY = "2026-12-17"
SEALED = '<!doctype html><title>Thu 24 Dec drop</title><meta name="description" content="Sealed until midnight Pacific.">'


def box(bid, **kw):
    return {"id": bid, "brand": "Kodak", "product": "Gold 200", "texture": f"assets/{bid}.webp",
            "thumb": f"assets/{bid}_thumb.webp", **kw}


class GateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.email", "t@example.com")
        self.git("config", "user.name", "t")
        self.boxes = [box("a", drop="2026-12-16"), box("b", brand="Ilford", product="HP5 Plus")]  # b: undated
        self.releases = [{"id": "2026-12-16", "date": "2026-12-16", "boxes": ["a"], "skin": "te"}]
        self.write_data()
        for p in ("assets/a.webp", "assets/a_thumb.webp", "assets/b.webp", "assets/b_thumb.webp"):
            self.write(p, "img")
        self.write("app.js", "// app\n")
        self.write("drops/d/2026-12-16/index.html", "<title>Kodak Gold 200</title>")
        self.base = self.commit("base")

    def tearDown(self):
        self.tmp.cleanup()

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.dir, check=True, capture_output=True, text=True).stdout.strip()

    def write(self, path, text):
        full = os.path.join(self.dir, path)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w") as f:
            f.write(text)

    def write_data(self):
        self.write("boxes.json", json.dumps({"boxes": self.boxes}, indent=1))
        self.write("releases.json", json.dumps({"releases": self.releases}, indent=1))

    def commit(self, msg):
        self.git("add", "-A")
        self.git("commit", "-qm", msg)
        return self.git("rev-parse", "HEAD")

    def add_batch(self, bid="c", date="2026-12-24", page=SEALED):
        """A well-formed batch: new box `bid` in a new release on `date` with its assets and sealed page."""
        self.boxes.append(box(bid, brand="Fujifilm", product="Superia", drop=date))
        self.releases.insert(0, {"id": date, "date": date, "boxes": [bid], "skin": "marathon"})
        self.write_data()
        self.write(f"assets/{bid}.webp", "img")
        self.write(f"assets/{bid}_thumb.webp", "img")
        self.write(f"drops/d/{date}/index.html", page)

    def errors(self, head="HEAD", base=None):
        errors, _ = check_batch.check(base or self.base, head, TODAY, check_batch.Repo(self.dir))
        return errors

    def assertFailsWith(self, needle):
        errors = self.errors()
        self.assertTrue(any(needle in e for e in errors), f"expected {needle!r} in {errors}")

    def test_clean_batch_passes(self):
        self.add_batch()
        self.write("drops/d/2026-12-17/index.html", "re-rendered today's page")  # today's page may change
        self.write("queue.txt", "x\n")
        self.commit("batch")
        self.assertEqual(self.errors(), [])

    def test_undated_box_gaining_drop_passes(self):
        self.boxes[1]["drop"] = "2026-12-25"
        self.releases.insert(0, {"id": "2026-12-25", "date": "2026-12-25", "boxes": ["b"], "skin": "te"})
        self.write_data()
        self.commit("schedule b")
        self.assertEqual(self.errors(), [])

    def test_edited_existing_box_fails(self):
        self.add_batch()
        self.boxes[1]["product"] = "HP5"
        self.write_data()
        self.commit("batch")
        self.assertFailsWith("existing box b changed (product)")

    def test_rescheduling_dated_box_fails(self):
        self.boxes[0]["drop"] = "2026-12-30"
        self.write_data()
        self.commit("move a")
        self.assertFailsWith("existing box a changed (drop)")

    def test_code_change_fails(self):
        self.add_batch()
        self.write("app.js", "// changed\n")
        self.commit("batch")
        self.assertFailsWith("app.js: not a batch path")

    def test_release_dated_today_fails(self):
        self.add_batch(date=TODAY)
        self.commit("batch")
        self.assertFailsWith("not after today")

    def test_box_without_release_fails(self):
        self.add_batch()
        self.releases.pop(0)
        self.write_data()
        self.commit("batch")
        self.assertFailsWith("c is in 0 releases")

    def test_past_page_change_fails(self):
        self.add_batch()
        self.write("drops/d/2026-12-16/index.html", "changed")
        self.commit("batch")
        self.assertFailsWith("past drop (2026-12-16)")

    def test_sealed_page_leak_fails(self):
        self.add_batch(page="<title>Fujifilm drop</title>")
        self.commit("batch")
        self.assertFailsWith("sealed page names Fujifilm")

    def test_missing_and_modified_assets_fail(self):
        self.add_batch()
        os.remove(os.path.join(self.dir, "assets/c_thumb.webp"))
        self.write("assets/a.webp", "other")
        self.commit("batch")
        self.assertFailsWith("references missing assets/c_thumb.webp")
        self.assertFailsWith("assets/a.webp: existing asset modified")

    def test_oversized_file_fails(self):
        self.add_batch()
        self.write("assets/c.webp", "x" * (check_batch.MAX_FILE + 1))
        self.commit("batch")
        self.assertFailsWith("assets/c.webp: 10.0 MB > 10 MB")

    def test_head_not_on_base_fails(self):
        self.git("checkout", "-q", "-b", "batch", self.base)
        self.add_batch()
        batch = self.commit("batch")
        self.git("checkout", "-q", "main")
        self.write("queue.txt", "main moved\n")
        main = self.commit("main moved")
        errors = self.errors(head=batch, base=main)
        self.assertTrue(any("rebase" in e for e in errors), errors)

    def test_duplicate_ids_and_bad_json_fail(self):
        self.boxes.append(box("a"))
        self.write_data()
        self.write("releases.json", "{")
        self.commit("bad")
        self.assertFailsWith("boxes.json on head: duplicate id a")
        self.assertFailsWith("releases.json on head does not parse")


if __name__ == "__main__":
    unittest.main()
