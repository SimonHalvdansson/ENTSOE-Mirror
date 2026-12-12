import json
import tempfile
import unittest
from datetime import date, datetime
from pathlib import Path
from unittest.mock import patch
from urllib.error import URLError

import entsoe_fetcher as fetcher


SERBIA = next(country for country in fetcher.COUNTRIES if country.country_code == "RS")
GERMANY = next(country for country in fetcher.COUNTRIES if country.country_code == "DE")
DAY = date(2026, 12, 4)
RSD_QUOTE = {"base": "EUR", "quote": "RSD", "rate": 117.6479, "date": DAY.isoformat()}
PRICE_XML = """\
<Publication_MarketDocument>
  <TimeSeries><Period>
    <timeInterval><start>2026-12-04T11:00Z</start><end>2026-12-04T11:15Z</end></timeInterval>
    <resolution>PT15M</resolution>
    <Point><position>1</position><price.amount>492</price.amount></Point>
  </Period></TimeSeries>
</Publication_MarketDocument>
"""


class ExchangeRateTests(unittest.TestCase):
    def setUp(self) -> None:
        clock = self.enterContext(patch.object(fetcher, "datetime", wraps=datetime))
        clock.now.side_effect = lambda zone: datetime(2026, 12, 4, 12, tzinfo=zone)

    def fetch_fixture(self, url: str, timeout: int) -> str:
        if url == fetcher.RSD_RATES_URL:
            return json.dumps(RSD_QUOTE)
        return PRICE_XML

    def test_serbia_publishes_converted_prices_and_source(self) -> None:
        with patch.object(fetcher, "fetch_text", side_effect=self.fetch_fixture):
            payload = fetcher.fetch_country_payload(SERBIA, "test-key", rates={"EUR": 1.0})

        self.assertIsNone(payload["error"])
        self.assertEqual(payload["currency"], "RSD")
        self.assertEqual(payload["exchange_rate"], {**RSD_QUOTE, "source": fetcher.RSD_RATE_SOURCE})
        self.assertEqual(payload["prices"], payload["areas"][0]["prices"])
        price, = payload["prices"]
        self.assertEqual(price["currency"], "RSD")
        self.assertEqual(price["price_per_kwh_eur"], 0.492)
        self.assertAlmostEqual(price["price_per_kwh"], 57.8827668)

    def test_invalid_and_stale_rsd_quotes_are_rejected(self) -> None:
        for invalid in (
            {"base": "RSD", "quote": "EUR"},
            {"rate": 1.0},
            {"rate": 0.0},
            {"rate": float("inf")},
            {"rate": True},
            {"date": "2026-11-26"},
            {"date": "2026-12-05"},
        ):
            with self.subTest(invalid=invalid):
                with patch.object(fetcher, "fetch_text", return_value=json.dumps({**RSD_QUOTE, **invalid})):
                    with self.assertRaises(ValueError):
                        fetcher.fetch_rsd_rate(DAY)

    def test_previous_working_day_rate_is_accepted(self) -> None:
        with patch.object(fetcher, "fetch_text", return_value=json.dumps(RSD_QUOTE)):
            self.assertEqual(fetcher.fetch_rsd_rate(date(2026, 12, 6)), (117.6479, DAY))

    def test_source_outage_replaces_bad_snapshot_and_retains_only_corrected_one(self) -> None:
        def offline_rsd(url: str, timeout: int) -> str:
            if url == fetcher.RSD_RATES_URL:
                raise URLError("provider unavailable")
            return PRICE_XML

        for source, rate, keep in (("ECB eurofxref-daily", 1.0, False), (fetcher.RSD_RATE_SOURCE, 117.6479, True)):
            with self.subTest(source=source), tempfile.TemporaryDirectory() as temporary:
                directory = Path(temporary)
                area = SERBIA.areas[0]
                prices = [{
                    **fetcher.parse_entsoe_prices(PRICE_XML, fetcher.ZoneInfo(SERBIA.timezone_name))[0],
                    "price_per_kwh": 0.492 * rate, "currency": "RSD",
                }]
                previous = {
                    "area_code": area.code, "eic_code": area.eic_code, "currency": "RSD",
                    "exchange_rate": {**RSD_QUOTE, "rate": rate, "source": source},
                    "prices": prices,
                }
                path = directory / "serbia.json"
                path.write_text(json.dumps(previous), encoding="utf-8")
                with (
                    patch.object(fetcher, "COUNTRIES", (SERBIA, GERMANY)),
                    patch.object(fetcher, "OUTPUT_DIR", directory),
                    patch.dict(fetcher.os.environ, {"ENTSOE_API_KEY": "test-key", "FAIL_ON_COUNTRY_ERRORS": ""}),
                    patch.object(fetcher, "fetch_exchange_rates", return_value={"EUR": 1.0}),
                    patch.object(fetcher, "fetch_text", side_effect=offline_rsd),
                    patch("builtins.print"),
                ):
                    fetcher.main()

                serbia = json.loads(path.read_text(encoding="utf-8"))
                if keep:
                    self.assertEqual(serbia["prices"], previous["prices"])
                    self.assertEqual(serbia["exchange_rate"], previous["exchange_rate"])
                    self.assertEqual(serbia["areas"][0]["retained_dates"], [DAY.isoformat()])
                    self.assertIn("provider unavailable", serbia["errors"][0])
                else:
                    self.assertEqual(serbia["prices"], [])
                    self.assertIsNone(serbia["exchange_rate"])
                    self.assertIn("provider unavailable", serbia["errors"][0])

                germany = json.loads((directory / "germany.json").read_text(encoding="utf-8"))
                self.assertEqual(germany["prices"][0]["price_per_kwh"], 0.492)

    def test_missing_non_euro_rate_is_not_treated_as_identity(self) -> None:
        with self.assertRaisesRegex(ValueError, "No valid EUR/NOK"):
            fetcher.convert_from_eur(0.492, "NOK", {"EUR": 1.0})
        self.assertAlmostEqual(fetcher.convert_from_eur(0.492, "NOK", {"NOK": 11.0}), 5.412)
