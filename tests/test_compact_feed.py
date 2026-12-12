from datetime import datetime, timedelta, timezone
from pathlib import Path
import tempfile
import unittest

from compact_feed import encode_country, publish

UTC = timezone.utc
T = datetime(2026, 10, 25, 0, 30, tzinfo=UTC)


def row(offset: int, step: int, cost: float, currency="NOK", fx=10.5) -> dict:
    start = T + timedelta(seconds=offset)
    return {
        "start_utc": start.isoformat(),
        "end_utc": (start + timedelta(seconds=step)).isoformat(),
        "price_per_mwh_eur": cost,
        "price_per_kwh_eur": cost / 1000,
        "price_per_kwh": cost / 1000 * fx,
        "currency": currency,
    }


class CompactFeedTest(unittest.TestCase):
    def test_contiguous_intervals_gaps_negative_prices_and_duration_changes(self):
        prices = [row(0, 900, -503.25), row(900, 900, 0), row(2700, 900, 57.23), row(3600, 3600, 100)]
        legacy = {
            "currency": "NOK", "timezone": "Europe/Oslo", "exchange_rate": {"rate": 10.5},
            "default_area_code": "NO3", "prices": prices,
            "areas": [{"area_code": "NO3", "prices": prices, "retained_dates": ["2026-10-25"]},
                      {"area_code": "NO5", "prices": []}],
        }
        packed = encode_country(legacy)
        start = int(T.timestamp())
        self.assertEqual(packed["version"], 2)
        self.assertNotIn("prices", packed)
        self.assertEqual(packed["areas"][0]["runs"],
                         [[start, 900, [-503.25, 0]], [start + 2700, 900, [57.23]], [start + 3600, 3600, [100]]])
        self.assertEqual(packed["areas"][0]["retained_dates"], ["2026-10-25"])
        self.assertEqual(packed["areas"][1]["runs"], [])

    def test_local_price_override_and_sanitized_error(self):
        legacy = {"currency": "NOK", "areas": [
            {"area_code": "NO3", "prices": [row(0, 900, 45, fx=10)], "error": "upstream details"},
        ]}
        area = encode_country(legacy)["areas"][0]
        self.assertEqual(area["runs"], [[int(T.timestamp()), 900, [45], [45 / 1000 * 10]]])
        self.assertEqual(area["error"], "Price refresh failed.")

    def test_reject_overlapping_intervals(self):
        legacy = {"currency": "NOK", "areas": [
            {"area_code": "NO3", "prices": [row(0, 900, 45), row(899, 900, 46)]},
        ]}
        with self.assertRaisesRegex(ValueError, "overlapping"):
            encode_country(legacy)

    def test_generate_check_and_detect_stale_files(self):
        legacy = Path(__file__).resolve().parent.parent / "data"
        with tempfile.TemporaryDirectory() as tmp:
            compact = Path(tmp)
            sizes = publish(legacy, compact)
            self.assertLess(sum(entry[1] for entry in sizes.values()), sum(entry[0] for entry in sizes.values()))
            self.assertEqual(sizes, publish(legacy, compact, check=True))
            (compact / "norway.json").write_text("{}")
            with self.assertRaisesRegex(ValueError, "norway.json"):
                publish(legacy, compact, check=True)
