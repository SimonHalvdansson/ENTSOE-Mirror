import json
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from email.message import Message
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo

import entsoe_fetcher as fetcher


SWEDEN = next(c for c in fetcher.COUNTRIES if c.country_code == "SE")
ZONE = ZoneInfo(SWEDEN.timezone_name)
DAY = date(2026, 12, 11)
API_KEY = "secret+entsoe/token"


def publication(*series):
    return "<Publication_MarketDocument>" + "".join(series) + "</Publication_MarketDocument>"


def series(start, end, points, curve="A03", resolution="PT15M"):
    end_node = f"<end>{end}</end>" if end else ""
    point_nodes = "".join(
        f"<Point><position>{position}</position><price.amount>{price}</price.amount></Point>"
        for position, price in points
    )
    return (
        f"<TimeSeries><curveType>{curve}</curveType><Period><timeInterval><start>{start}</start>"
        f"{end_node}</timeInterval><resolution>{resolution}</resolution>{point_nodes}</Period></TimeSeries>"
    )


def day_series(day, euro_mwh, curve="A03", points=None):
    lo, hi = fetcher.day_bounds(day, ZONE)
    return series(fetcher.iso_z(lo), fetcher.iso_z(hi), points or [(1, euro_mwh)], curve)


class CurveTests(unittest.TestCase):
    def test_a03_is_bounded_by_period_and_a01_does_not_fill_gaps(self):
        xml = publication(
            series("2026-12-10T23:00Z", "2026-12-11T00:00Z", [(1, -15), (3, 400)]),
            series("2026-12-11T02:00Z", "2026-12-11T03:00Z", [(1, 0), (4, 700)], "A01"),
        )
        points = fetcher.parse_entsoe_prices(xml, ZONE)
        self.assertEqual([row["price_per_mwh_eur"] for row in points], [-15, -15, 400, 400, 0, 700])
        self.assertEqual(points[3]["end_utc"], "2026-12-11T00:00:00Z")
        self.assertEqual(points[4]["start_utc"], "2026-12-11T02:00:00Z")

    def test_invalid_or_unbounded_a03_does_not_extrapolate(self):
        xml = publication(
            series("2026-12-10T23:00Z", "2026-12-11T00:00Z", [(1, -15), (3, "NaN")]),
            series("2026-12-11T02:00Z", None, [(1, 0)]),
        )
        points = fetcher.parse_entsoe_prices(xml, ZONE)
        self.assertEqual(len(points), 2)
        self.assertEqual(points[-1]["end_utc"], "2026-12-10T23:30:00Z")

    def test_dst_uses_utc_elapsed_time_not_96_assumed_quarters(self):
        for day, n in ((date(2026, 3, 29), 92), (date(2026, 10, 25), 100)):
            with self.subTest(day=day):
                rows = fetcher.parse_entsoe_prices(publication(day_series(day, 100)), ZONE)
                self.assertEqual(len(rows), n)
                result = fetcher.merge_area_days({"prices": rows}, {}, {day}, ZONE, "SEK", None)
                self.assertNotIn("incomplete_dates", result)

    def test_overlap_is_not_double_counted_or_blended(self):
        xml = publication(day_series(DAY, 100), series("2026-12-11T10:00Z", "2026-12-11T11:00Z", [(1, 250)], resolution="PT60M"))
        rows = fetcher.parse_entsoe_prices(xml, ZONE)
        self.assertEqual(fetcher.source_days(rows, ZONE, {DAY}), {})


class RetryTests(unittest.TestCase):
    def test_connection_and_wrapped_read_timeouts_retry_once(self):
        for failure in (TimeoutError("timed out"), URLError(TimeoutError("timed out")), ConnectionResetError("reset")):
            with (self.subTest(failure=failure),
                patch.object(fetcher, "fetch_text", side_effect=[failure, "ok"]) as fetch,
                patch.object(fetcher.wall_time, "sleep") as sleep,
            ):
                self.assertEqual(fetcher.fetch_entsoe_text("fixture"), "ok")
                self.assertEqual(fetch.call_count, 2)
                self.assertTrue(all(call.kwargs == {"url": "fixture", "timeout": 30} for call in fetch.call_args_list))
                sleep.assert_called_once_with(1)

    def test_http_retry_after_is_honored_within_budget(self):
        for status, hint, count in ((503, "3", 2), (429, "120", 1), (401, "", 1)):
            headers = Message()
            if hint:
                headers["Retry-After"] = hint
            failure = HTTPError("fixture", status, "test", headers, None)
            with (self.subTest(status=status),
                patch.object(fetcher, "fetch_text", side_effect=[failure, "ok"]) as fetch,
                patch.object(fetcher.wall_time, "sleep") as sleep,
            ):
                if count == 1:
                    with self.assertRaises(HTTPError):
                        fetcher.fetch_entsoe_text("fixture")
                    sleep.assert_not_called()
                else:
                    self.assertEqual(fetcher.fetch_entsoe_text("fixture"), "ok")
                    sleep.assert_called_once_with(3)
                self.assertEqual(fetch.call_count, count)


class CountryRecoveryTests(unittest.TestCase):
    def test_retention_is_area_day_specific_and_priced_with_current_fx(self):
        clock = self.enterContext(patch.object(fetcher, "datetime", wraps=datetime))
        clock.now.side_effect = lambda zone: datetime(2026, 12, 11, 12, tzinfo=zone)
        self.enterContext(patch.object(fetcher.wall_time, "sleep"))
        self.enterContext(patch.dict(fetcher.os.environ, {"ENTSOE_API_KEY": API_KEY}))
        self.enterContext(patch.object(fetcher, "COUNTRIES", (SWEDEN,)))

        eic = {area.eic_code: area.code for area in SWEDEN.areas}
        fail = False
        yesterday, expired, tomorrow = DAY - timedelta(days=1), DAY - timedelta(days=2), DAY + timedelta(days=1)

        def mock_source(url, timeout):
            area = eic[parse_qs(urlparse(url).query)["in_Domain"][0]]
            if not fail:
                return publication(day_series(expired, 77), day_series(yesterday, 90), day_series(DAY, 100))
            if area == "SE3":
                raise TimeoutError(f"Timed out at {url}")
            if area == "SE2":
                return publication(day_series(DAY, 850, "A01", [(1, 850), (5, 851)]), day_series(tomorrow, 200))
            if area == "SE4":
                return publication(day_series(tomorrow, 400, "A01", [(1, 400), (6, 300)]))
            return publication(day_series(DAY, 320), day_series(tomorrow, 310))

        with (tempfile.TemporaryDirectory() as directory,
            patch.object(fetcher, "OUTPUT_DIR", Path(directory)),
            patch.object(fetcher, "fetch_text", side_effect=mock_source) as source,
            patch.object(fetcher, "fetch_exchange_rates", side_effect=[{"SEK": 11}, {"SEK": 11}, {"SEK": 12}]),
        ):
            path = Path(directory) / "sweden.json"
            clock.now.side_effect = lambda zone: datetime(2026, 12, 10, 12, tzinfo=zone)
            fetcher.main()
            clock.now.side_effect = lambda zone: datetime(2026, 12, 11, 12, tzinfo=zone)
            fail = True
            source.reset_mock()
            fetcher.main()
            payload = json.loads(path.read_text())
            self.assertIsNone(payload["error"])
            self.assertEqual(source.call_count, 5)
            areas = {item["area_code"]: item for item in payload["areas"]}
            self.assertEqual(areas["SE3"]["retained_dates"], [yesterday.isoformat(), DAY.isoformat()])
            self.assertNotIn(API_KEY, json.dumps(payload))
            self.assertNotIn("secret%2Bentsoe%2Ftoken", json.dumps(payload))
            self.assertEqual(len(areas["SE3"]["prices"]), 192)
            self.assertEqual(areas["SE3"]["prices"][-1]["price_per_kwh_eur"], .1)
            self.assertAlmostEqual(areas["SE3"]["prices"][-1]["price_per_kwh"], 1.1)
            self.assertEqual(areas["SE1"]["retained_dates"], [yesterday.isoformat()])
            self.assertEqual(areas["SE2"]["retained_dates"], [yesterday.isoformat(), DAY.isoformat()])
            self.assertEqual({row["price_per_mwh_eur"] for row in areas["SE2"]["prices"]}, {90, 100, 200})
            self.assertEqual(areas["SE4"]["incomplete_dates"], [tomorrow.isoformat()])
            self.assertEqual(len([r for r in areas["SE4"]["prices"] if r["start_local"][:10] == tomorrow.isoformat()]), 2)
            self.assertEqual(payload["prices"], areas["SE1"]["prices"])

            fail = False
            fetcher.main()
            recovery = json.loads(path.read_text())
            self.assertTrue(all(a.get("retained_dates") == [tomorrow.isoformat()] or "retained_dates" not in a
                                for a in recovery["areas"]))
            self.assertTrue(all("error" not in a for a in recovery["areas"]))
            self.assertAlmostEqual(recovery["areas"][2]["prices"][-1]["price_per_kwh"], 1.2)
