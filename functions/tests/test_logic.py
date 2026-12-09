"""Unit tests for distances, embeddings and notification text. Run from functions/ with the venv
activated (see README.md):

    python -m unittest discover -s tests -v
"""

import io
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import embedding  # noqa: E402
import notify  # noqa: E402
import scoring  # noqa: E402

NOW = datetime(2026, 11, 26, 12, tzinfo=timezone.utc)


def report(**overrides):
    data = {
        "category": "road",
        "map": {"x": 0.44, "y": 0.53},
        "createdAt": NOW,
        "reportCount": 1,
        "status": "received",
    }
    data.update(overrides)
    return data


class ScoringTest(unittest.TestCase):
    def test_settings_fall_back_to_defaults(self):
        s = scoring.parse_settings({"duplicates": {"radiusMeters": 50, "windowDays": "x"}})
        self.assertEqual(s.radius_meters, 50)
        self.assertEqual(s.window_days, 30)
        self.assertEqual(scoring.parse_settings(None), scoring.DuplicateSettings())

    def test_map_distance_in_metres(self):
        self.assertAlmostEqual(scoring.map_distance({"x": 0, "y": 0}, {"x": 0.01, "y": 0}), 30)

    def test_gps_distance_is_used_when_both_reports_have_it(self):
        # 0.0002 degrees of latitude is about 22 m, wherever the map positions say they are.
        a = report(location={"latitude": 10.3330, "longitude": 123.896}, map={"x": 0, "y": 0})
        b = report(location={"latitude": 10.3332, "longitude": 123.896}, map={"x": 1, "y": 1})
        self.assertAlmostEqual(scoring.report_distance(a, b), 22.24, places=1)
        # One without GPS (an old report): fall back to the map drawing.
        self.assertAlmostEqual(
            scoring.report_distance(a, report(map={"x": 0.01, "y": 0})), 30, places=5
        )


def jpeg(image: Image.Image) -> bytes:
    out = io.BytesIO()
    image.save(out, format="JPEG", quality=85)
    return out.getvalue()


def pothole(shift: int = 0) -> Image.Image:
    """A grey road with a dark oval, the kind of photo residents send."""
    image = Image.new("RGB", (640, 480), (120, 120, 118))
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 380, 640, 480), fill=(90, 140, 70))
    draw.line((0, 200 + shift, 640, 220 + shift), fill=(235, 235, 225), width=12)
    draw.ellipse((220 + shift, 240, 430 + shift, 340), fill=(40, 35, 30))
    return image


def streetlight() -> Image.Image:
    image = Image.new("RGB", (640, 480), (25, 30, 60))
    draw = ImageDraw.Draw(image)
    draw.rectangle((300, 80, 330, 480), fill=(160, 160, 170))
    draw.ellipse((260, 40, 370, 120), fill=(255, 230, 120))
    for i in range(0, 640, 40):
        draw.rectangle((i, 440, i + 20, 480), fill=(200, 40, 40))
    return image


@unittest.skipUnless(embedding.MODEL_PATH.exists(), "run scripts/fetch_model.py first")
class EmbeddingTest(unittest.TestCase):
    def test_embedding_is_unit_length(self):
        vector = embedding.embed(jpeg(pothole()))
        self.assertEqual(vector.shape, (1280,))
        self.assertAlmostEqual(float(np.linalg.norm(vector)), 1.0, places=4)

    def test_same_scene_scores_higher_than_a_different_one(self):
        original = embedding.embed(jpeg(pothole()))
        retaken = embedding.embed(
            jpeg(ImageEnhance.Brightness(pothole(shift=15)).enhance(1.15).rotate(3))
        )
        other = embedding.embed(jpeg(streetlight()))
        same = embedding.similarity(original, retaken)
        different = embedding.similarity(original, other)
        self.assertGreater(same, 0.8)
        self.assertGreater(same, different + 0.15)

    def test_reads_the_apps_data_uri_format(self):
        import base64

        uri = "data:image/jpeg;base64," + base64.b64encode(jpeg(pothole())).decode()
        self.assertEqual(embedding.decode_data_uri(uri)[:2], b"\xff\xd8")


class NotifyTest(unittest.TestCase):
    def test_status_change(self):
        notice = notify.describe_change(
            {"status": "received", "title": "Pothole"}, {"status": "verified", "title": "Pothole"}
        )
        self.assertEqual(notice.title, "Pothole: Verified")

    def test_status_change_carries_the_staff_note(self):
        notice = notify.describe_change(
            {"status": "verified"}, {"status": "in_progress", "statusNote": "Crew on Monday"}
        )
        self.assertEqual(notice.body, "Crew on Monday")

    def test_resolved_asks_for_confirmation(self):
        notice = notify.describe_change({"status": "in_progress"}, {"status": "resolved"})
        self.assertIn("Is it?", notice.body)

    def test_new_update_without_status_change(self):
        notice = notify.describe_change(
            {"status": "verified", "statusNote": "Old"}, {"status": "verified", "statusNote": "New"}
        )
        self.assertEqual(notice.body, "New")

    def test_merge(self):
        notice = notify.describe_change({"status": "received"}, {"status": "verified", "mergedInto": "AY-G"})
        self.assertIn("combined with AY-G", notice.title)

    def test_resident_reopen_note_is_not_an_lgu_update(self):
        notice = notify.describe_change(
            {"status": "resolved"}, {"status": "in_progress", "statusNote": notify.REOPEN_NOTE}
        )
        self.assertEqual(notice.body, "Status changed to In progress.")

    def test_unrelated_changes_send_nothing(self):
        self.assertIsNone(
            notify.describe_change({"status": "verified", "reportCount": 1}, {"status": "verified", "reportCount": 2})
        )

    def test_recipients_skip_the_actor_and_duplicates(self):
        self.assertEqual(notify.recipients("alice", ["alice", "bob", "carol"], "carol"), ["alice", "bob"])

    def test_device_tokens_skip_profiles_without_a_token(self):
        # Real snapshots: their get() raises KeyError on a missing field, unlike a dict.
        from google.cloud.firestore_v1.document import DocumentSnapshot

        def profile(uid, data, exists=True):
            return type("Snap", (DocumentSnapshot,), {"id": property(lambda _: uid)})(
                None, data, exists, None, None, None
            )

        users = [
            profile("ios", {"role": "resident"}),  # never saved a token
            profile("signed-out", {"fcmTokens": []}),
            profile("gone", None, exists=False),
            profile("android", {"fcmTokens": ["t1"]}),
        ]
        self.assertEqual(notify.device_tokens(users), {"android": ["t1"]})


if __name__ == "__main__":
    unittest.main()
