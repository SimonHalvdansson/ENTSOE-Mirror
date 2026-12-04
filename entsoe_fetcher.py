from __future__ import annotations

import json
import os
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone, tzinfo
from math import isfinite
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo


ENTSOE_API_URL = "https://web-api.tp.entsoe.eu/api"
ECB_RATES_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"
RSD_RATES_URL = "https://api.frankfurter.dev/v2/providers/nbs/rate/EUR/RSD"
RSD_RATE_SOURCE = "National Bank of Serbia (via Frankfurter)"
RSD_MAX_RATE_AGE = timedelta(days=7)
ENTSOE_PERIOD_FORMAT = "%Y%m%d%H%M"
OUTPUT_DIR = Path("data")
USER_AGENT = "spotprice-fetcher/1.0 (+github-actions)"
QUARTER_HOUR = timedelta(minutes=15)
RETAINED_PAST_DAYS = 1
RETAINED_FUTURE_DAYS = 1


@dataclass(frozen=True)
class AreaConfig:
    code: str
    eic_code: str


@dataclass(frozen=True)
class CountryConfig:
    slug: str
    country_code: str
    display_name: str
    timezone_name: str
    currency: str
    areas: tuple[AreaConfig, ...]


# Mirrored from Spotprice-Android RegionConfig country/area EIC mappings.
COUNTRIES: tuple[CountryConfig, ...] = (
    CountryConfig(
        slug="latvia",
        country_code="LV",
        display_name="Latvia",
        timezone_name="Europe/Riga",
        currency="EUR",
        areas=(AreaConfig(code="LV", eic_code="10YLV-1001A00074"),),
    ),
    CountryConfig(
        slug="lithuania",
        country_code="LT",
        display_name="Lithuania",
        timezone_name="Europe/Vilnius",
        currency="EUR",
        areas=(AreaConfig(code="LT", eic_code="10YLT-1001A0008Q"),),
    ),
    CountryConfig(
        slug="germany",
        country_code="DE",
        display_name="Germany",
        timezone_name="Europe/Berlin",
        currency="EUR",
        areas=(AreaConfig(code="DE-LU", eic_code="10Y1001A1001A82H"),),
    ),
    CountryConfig(
        slug="luxembourg",
        country_code="LU",
        display_name="Luxembourg",
        timezone_name="Europe/Luxembourg",
        currency="EUR",
        areas=(AreaConfig(code="LU", eic_code="10Y1001A1001A82H"),),
    ),
    CountryConfig(
        slug="estonia",
        country_code="EE",
        display_name="Estonia",
        timezone_name="Europe/Tallinn",
        currency="EUR",
        areas=(AreaConfig(code="EE", eic_code="10Y1001A1001A39I"),),
    ),
    CountryConfig(
        slug="poland",
        country_code="PL",
        display_name="Poland",
        timezone_name="Europe/Warsaw",
        currency="PLN",
        areas=(AreaConfig(code="PL", eic_code="10YPL-AREA-----S"),),
    ),
    CountryConfig(
        slug="serbia",
        country_code="RS",
        display_name="Serbia",
        timezone_name="Europe/Belgrade",
        currency="RSD",
        areas=(AreaConfig(code="RS", eic_code="10YCS-SERBIATSOV"),),
    ),
    CountryConfig(
        slug="bulgaria",
        country_code="BG",
        display_name="Bulgaria",
        timezone_name="Europe/Sofia",
        currency="EUR",
        areas=(AreaConfig(code="BG", eic_code="10YCA-BULGARIA-R"),),
    ),
    CountryConfig(
        slug="romania",
        country_code="RO",
        display_name="Romania",
        timezone_name="Europe/Bucharest",
        currency="RON",
        areas=(AreaConfig(code="RO", eic_code="10YRO-TEL------P"),),
    ),
    CountryConfig(
        slug="slovakia",
        country_code="SK",
        display_name="Slovakia",
        timezone_name="Europe/Bratislava",
        currency="EUR",
        areas=(AreaConfig(code="SK", eic_code="10YSK-SEPS-----K"),),
    ),
    CountryConfig(
        slug="hungary",
        country_code="HU",
        display_name="Hungary",
        timezone_name="Europe/Budapest",
        currency="HUF",
        areas=(AreaConfig(code="HU", eic_code="10YHU-MAVIR----U"),),
    ),
    CountryConfig(
        slug="croatia",
        country_code="HR",
        display_name="Croatia",
        timezone_name="Europe/Zagreb",
        currency="EUR",
        areas=(AreaConfig(code="HR", eic_code="10YHR-HEP------M"),),
    ),
    CountryConfig(
        slug="slovenia",
        country_code="SI",
        display_name="Slovenia",
        timezone_name="Europe/Ljubljana",
        currency="EUR",
        areas=(AreaConfig(code="SI", eic_code="10YSI-ELES-----O"),),
    ),
    CountryConfig(
        slug="greece",
        country_code="GR",
        display_name="Greece",
        timezone_name="Europe/Athens",
        currency="EUR",
        areas=(AreaConfig(code="GR", eic_code="10YGR-HTSO-----Y"),),
    ),
    CountryConfig(
        slug="austria",
        country_code="AT",
        display_name="Austria",
        timezone_name="Europe/Vienna",
        currency="EUR",
        areas=(AreaConfig(code="AT", eic_code="10YAT-APG------L"),),
    ),
    CountryConfig(
        slug="czech-republic",
        country_code="CZ",
        display_name="Czech Republic",
        timezone_name="Europe/Prague",
        currency="CZK",
        areas=(AreaConfig(code="CZ", eic_code="10YCZ-CEPS-----N"),),
    ),
    CountryConfig(
        slug="switzerland",
        country_code="CH",
        display_name="Switzerland",
        timezone_name="Europe/Zurich",
        currency="CHF",
        areas=(AreaConfig(code="CH", eic_code="10YCH-SWISSGRIDZ"),),
    ),
    CountryConfig(
        slug="italy",
        country_code="IT",
        display_name="Italy",
        timezone_name="Europe/Rome",
        currency="EUR",
        areas=(
            AreaConfig(code="IT-CNOR", eic_code="10Y1001A1001A70O"),
            AreaConfig(code="IT-CSUD", eic_code="10Y1001A1001A71M"),
            AreaConfig(code="IT-NORD", eic_code="10Y1001A1001A73I"),
            AreaConfig(code="IT-SARD", eic_code="10Y1001A1001A74G"),
            AreaConfig(code="IT-CAL", eic_code="10Y1001C--00096J"),
            AreaConfig(code="IT-SICI", eic_code="10Y1001A1001A75E"),
            AreaConfig(code="IT-SUD", eic_code="10Y1001A1001A788"),
        ),
    ),
    CountryConfig(
        slug="denmark",
        country_code="DK",
        display_name="Denmark",
        timezone_name="Europe/Copenhagen",
        currency="DKK",
        areas=(
            AreaConfig(code="DK1", eic_code="10YDK-1--------W"),
            AreaConfig(code="DK2", eic_code="10YDK-2--------M"),
        ),
    ),
    CountryConfig(
        slug="sweden",
        country_code="SE",
        display_name="Sweden",
        timezone_name="Europe/Stockholm",
        currency="SEK",
        areas=(
            AreaConfig(code="SE1", eic_code="10Y1001A1001A44P"),
            AreaConfig(code="SE2", eic_code="10Y1001A1001A45N"),
            AreaConfig(code="SE3", eic_code="10Y1001A1001A46L"),
            AreaConfig(code="SE4", eic_code="10Y1001A1001A47J"),
        ),
    ),
    CountryConfig(
        slug="netherlands",
        country_code="NL",
        display_name="Netherlands",
        timezone_name="Europe/Amsterdam",
        currency="EUR",
        areas=(AreaConfig(code="NL", eic_code="10YNL----------L"),),
    ),
    CountryConfig(
        slug="belgium",
        country_code="BE",
        display_name="Belgium",
        timezone_name="Europe/Brussels",
        currency="EUR",
        areas=(AreaConfig(code="BE", eic_code="10YBE----------2"),),
    ),
    CountryConfig(
        slug="portugal",
        country_code="PT",
        display_name="Portugal",
        timezone_name="Europe/Lisbon",
        currency="EUR",
        areas=(AreaConfig(code="PT", eic_code="10YPT-REN------W"),),
    ),
    CountryConfig(
        slug="spain",
        country_code="ES",
        display_name="Spain",
        timezone_name="Europe/Madrid",
        currency="EUR",
        areas=(AreaConfig(code="ES", eic_code="10YES-REE------0"),),
    ),
    CountryConfig(
        slug="finland",
        country_code="FI",
        display_name="Finland",
        timezone_name="Europe/Helsinki",
        currency="EUR",
        areas=(AreaConfig(code="FI", eic_code="10YFI-1--------U"),),
    ),
    CountryConfig(
        slug="norway",
        country_code="NO",
        display_name="Norway",
        timezone_name="Europe/Oslo",
        currency="NOK",
        areas=(
            AreaConfig(code="NO1", eic_code="10YNO-1--------2"),
            AreaConfig(code="NO2", eic_code="10YNO-2--------T"),
            AreaConfig(code="NO3", eic_code="10YNO-3--------J"),
            AreaConfig(code="NO4", eic_code="10YNO-4--------9"),
            AreaConfig(code="NO5", eic_code="10Y1001A1001A48H"),
        ),
    ),
    CountryConfig(
        slug="france",
        country_code="FR",
        display_name="France",
        timezone_name="Europe/Paris",
        currency="EUR",
        areas=(AreaConfig(code="FR", eic_code="10YFR-RTE------C"),),
    ),
)


def iso_z(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def xml_local_name(tag: str) -> str:
    return tag.split("}", 1)[-1]


def find_first_text(parent: ET.Element, local_name: str) -> str | None:
    for node in parent.iter():
        if xml_local_name(node.tag) == local_name and node.text:
            return node.text.strip()
    return None


def parse_duration(value: str) -> timedelta:
    match = re.fullmatch(r"PT(?:(\d+)H)?(?:(\d+)M)?", value or "")
    if not match:
        raise ValueError(f"Unsupported ENTSOE resolution: {value}")
    return timedelta(hours=int(match.group(1) or 0), minutes=int(match.group(2) or 0))


def fetch_text(url: str, timeout: int) -> str:
    request = Request(url, headers={"User-Agent": USER_AGENT})
    with urlopen(request, timeout=timeout) as response:
        return response.read().decode("utf-8")


def fetch_exchange_rates() -> dict[str, float]:
    xml_text = fetch_text(url=ECB_RATES_URL, timeout=20)
    root = ET.fromstring(xml_text)

    rates: dict[str, float] = {"EUR": 1.0}
    for node in root.iter():
        currency = node.attrib.get("currency")
        rate = node.attrib.get("rate")
        if not currency or not rate:
            continue
        try:
            rates[currency.upper()] = float(rate)
        except ValueError:
            continue
    return rates


def fetch_rsd_rate(today: date) -> tuple[float, date]:
    # Pin the provider rather than using Frankfurter's blended EUR/RSD rate.
    payload = json.loads(fetch_text(url=RSD_RATES_URL, timeout=10))
    if not isinstance(payload, dict) or (payload.get("base"), payload.get("quote")) != ("EUR", "RSD"):
        raise ValueError("Unexpected EUR/RSD quote from Frankfurter.")

    rate = payload.get("rate")
    if type(rate) not in (int, float) or not isfinite(rate) or rate <= 0 or rate == 1:
        raise ValueError("Invalid EUR/RSD conversion rate.")
    rate_date = payload.get("date")
    if not isinstance(rate_date, str):
        raise ValueError("Missing EUR/RSD observation date.")
    observed = date.fromisoformat(rate_date)
    if not timedelta(0) <= today - observed <= RSD_MAX_RATE_AGE:
        raise ValueError("EUR/RSD observation date is stale or in the future.")
    return rate, observed


def currency_rate(target_currency: str, rates: dict[str, float]) -> float:
    normalized = target_currency.upper()
    if normalized == "EUR":
        return 1.0
    rate = rates.get(normalized)
    if rate is None or not isfinite(rate) or rate <= 0:
        raise ValueError(f"No valid EUR/{normalized} conversion rate.")
    return rate


def convert_from_eur(amount_eur: float, target_currency: str, rates: dict[str, float]) -> float:
    return amount_eur * currency_rate(target_currency, rates)


def build_entsoe_url(api_key: str, eic_code: str, start_utc: datetime, end_utc: datetime) -> str:
    params = {
        "securityToken": api_key,
        "documentType": "A44",
        "in_Domain": eic_code,
        "out_Domain": eic_code,
        "periodStart": start_utc.strftime(ENTSOE_PERIOD_FORMAT),
        "periodEnd": end_utc.strftime(ENTSOE_PERIOD_FORMAT),
    }
    return f"{ENTSOE_API_URL}?{urlencode(params)}"


def retained_delivery_dates(now_local: datetime) -> set[date]:
    today = now_local.date()
    return {
        today + timedelta(days=offset)
        for offset in range(-RETAINED_PAST_DAYS, RETAINED_FUTURE_DAYS + 1)
    }


def delivery_window_local(now_local: datetime, zone: tzinfo) -> tuple[datetime, datetime]:
    today = now_local.date()
    start_local = datetime.combine(today - timedelta(days=RETAINED_PAST_DAYS), time.min, zone)
    end_local = datetime.combine(today + timedelta(days=RETAINED_FUTURE_DAYS + 1), time.min, zone)
    return start_local, end_local


def filter_prices_by_delivery_date(prices: list[dict], delivery_dates: set[date]) -> list[dict]:
    return [
        entry
        for entry in prices
        if datetime.fromisoformat(entry["start_local"]).date() in delivery_dates
    ]


def parse_optional_int(value: str | None) -> int | None:
    if value is None:
        return None
    stripped = value.strip()
    if not stripped:
        return None
    try:
        return int(stripped)
    except ValueError:
        return None


def price_entry_priority(entry: dict) -> tuple[int, int, int]:
    series_point_count = int(entry.get("_series_point_count", 0))
    classification_sequence = entry.get("_classification_sequence")
    classification_rank = (
        classification_sequence if isinstance(classification_sequence, int) and classification_sequence >= 0 else 0
    )
    series_mrid = entry.get("_series_mrid")
    series_mrid_rank = series_mrid if isinstance(series_mrid, int) and series_mrid >= 0 else 0
    return (series_point_count, -classification_rank, -series_mrid_rank)


def dedupe_entsoe_prices(prices: list[dict]) -> list[dict]:
    deduped: dict[tuple[str, str], dict] = {}
    for entry in prices:
        key = (entry["start_utc"], entry["end_utc"])
        current = deduped.get(key)
        if current is None or price_entry_priority(entry) > price_entry_priority(current):
            deduped[key] = entry

    cleaned: list[dict] = []
    for entry in deduped.values():
        cleaned.append({key: value for key, value in entry.items() if not key.startswith("_")})

    cleaned.sort(key=lambda item: item["start_utc"])
    return cleaned


def parse_entsoe_prices(xml_text: str, zone: ZoneInfo) -> list[dict]:
    root = ET.fromstring(xml_text)
    prices: list[dict] = []

    for time_series in root.iter():
        if xml_local_name(time_series.tag) != "TimeSeries":
            continue

        classification_sequence = parse_optional_int(
            find_first_text(time_series, "classificationSequence_AttributeInstanceComponent.position")
        )
        series_mrid = parse_optional_int(find_first_text(time_series, "mRID"))

        for period in time_series:
            if xml_local_name(period.tag) != "Period":
                continue

            start_str = find_first_text(period, "start")
            resolution_str = find_first_text(period, "resolution")
            if not start_str or not resolution_str:
                continue

            base_start = datetime.fromisoformat(start_str.replace("Z", "+00:00"))
            resolution = parse_duration(resolution_str)
            points = [node for node in period if xml_local_name(node.tag) == "Point"]
            series_point_count = len(points)

            for point in points:
                position_str = find_first_text(point, "position")
                price_str = find_first_text(point, "price.amount")
                if not position_str or not price_str:
                    continue

                try:
                    position = int(position_str)
                    price_per_mwh_eur = float(price_str)
                except ValueError:
                    continue

                period_start_utc = base_start + (max(position - 1, 0) * resolution)
                period_end_utc = period_start_utc + resolution
                period_start_local = period_start_utc.astimezone(zone)
                period_end_local = period_end_utc.astimezone(zone)

                prices.append(
                    {
                        "start_utc": iso_z(period_start_utc),
                        "end_utc": iso_z(period_end_utc),
                        "start_local": period_start_local.isoformat(),
                        "end_local": period_end_local.isoformat(),
                        "price_per_mwh_eur": price_per_mwh_eur,
                        "price_per_kwh_eur": price_per_mwh_eur / 1000.0,
                        "_classification_sequence": classification_sequence,
                        "_series_mrid": series_mrid,
                        "_series_point_count": series_point_count,
                    }
                )

    return dedupe_entsoe_prices(prices)


def parse_entsoe_error(xml_text: str) -> str | None:
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return None
    if xml_local_name(root.tag) != "Acknowledgement_MarketDocument":
        return None
    reason = find_first_text(root, "text") or "Unknown ENTSOE acknowledgement error."
    code = find_first_text(root, "code")
    return f"{code}: {reason}" if code else reason


def fill_missing_quarter_hour_prices(prices: list[dict], zone: ZoneInfo) -> list[dict]:
    if len(prices) < 2:
        return prices

    filled_prices = [prices[0]]
    for entry in prices[1:]:
        previous = filled_prices[-1]
        previous_start_utc = datetime.fromisoformat(previous["start_utc"].replace("Z", "+00:00"))
        previous_end_utc = datetime.fromisoformat(previous["end_utc"].replace("Z", "+00:00"))
        entry_start_utc = datetime.fromisoformat(entry["start_utc"].replace("Z", "+00:00"))
        previous_duration = previous_end_utc - previous_start_utc

        if previous_duration == QUARTER_HOUR and entry_start_utc > previous_end_utc:
            fill_start_utc = previous_end_utc
            while fill_start_utc < entry_start_utc:
                fill_end_utc = fill_start_utc + QUARTER_HOUR
                fill_start_local = fill_start_utc.astimezone(zone)
                fill_end_local = fill_end_utc.astimezone(zone)
                filled_prices.append(
                    {
                        **previous,
                        "start_utc": iso_z(fill_start_utc),
                        "end_utc": iso_z(fill_end_utc),
                        "start_local": fill_start_local.isoformat(),
                        "end_local": fill_end_local.isoformat(),
                    }
                )
                fill_start_utc = fill_end_utc
                previous = filled_prices[-1]

        filled_prices.append(entry)

    return filled_prices


def fetch_area_prices(
    api_key: str,
    area: AreaConfig,
    zone: ZoneInfo,
    now_local: datetime,
    start_utc: datetime,
    end_utc: datetime,
    currency: str,
    rates: dict[str, float],
) -> dict:
    url = build_entsoe_url(api_key=api_key, eic_code=area.eic_code, start_utc=start_utc, end_utc=end_utc)
    xml_text = fetch_text(url=url, timeout=30)

    prices_all = parse_entsoe_prices(xml_text=xml_text, zone=zone)
    if not prices_all:
        error = parse_entsoe_error(xml_text)
        if error:
            raise RuntimeError(error)
        raise RuntimeError("No ENTSOE price entries parsed.")

    prices_eur = filter_prices_by_delivery_date(
        prices=prices_all,
        delivery_dates=retained_delivery_dates(now_local),
    )

    if not prices_eur:
        # If no data exists in the expected delivery window yet, keep the
        # freshest complete delivery day instead of failing the area.
        day_buckets: dict = {}
        for entry in prices_all:
            day = datetime.fromisoformat(entry["start_local"]).date()
            day_buckets.setdefault(day, []).append(entry)
        selected_day = max(day_buckets.keys(), key=lambda day: (len(day_buckets[day]), day))
        prices_eur = day_buckets[selected_day]

    prices_eur = fill_missing_quarter_hour_prices(prices=prices_eur, zone=zone)

    prices_local = []
    for entry in prices_eur:
        prices_local.append(
            {
                **entry,
                "price_per_kwh": convert_from_eur(entry["price_per_kwh_eur"], target_currency=currency, rates=rates),
                "currency": currency,
            }
        )

    return {
        "area_code": area.code,
        "eic_code": area.eic_code,
        "prices": prices_local,
    }


def fetch_country_payload(country: CountryConfig, api_key: str, rates: dict[str, float]) -> dict:
    zone = ZoneInfo(country.timezone_name)
    now_local = datetime.now(zone)
    # Some bidding zones return 999 for A44 unless the requested interval
    # starts before the current local day boundary. We request from yesterday
    # and keep whole local delivery days after parsing.
    window_start_local, window_end_local = delivery_window_local(now_local=now_local, zone=zone)
    target_date = now_local.date()
    start_local = window_start_local
    end_local = window_end_local
    start_utc = start_local.astimezone(timezone.utc)
    end_utc = end_local.astimezone(timezone.utc)

    exchange_rate = None
    rate_error = None
    try:
        if country.currency == "RSD":
            rate, observed = fetch_rsd_rate(target_date)
            rates = {**rates, "RSD": rate}
            exchange_rate = {
                "base": "EUR", "quote": "RSD", "rate": rate,
                "source": RSD_RATE_SOURCE, "date": observed.isoformat(),
            }
        else:
            exchange_rate = {
                "base": "EUR", "quote": country.currency,
                "rate": currency_rate(country.currency, rates), "source": "ECB eurofxref-daily",
            }
    except (URLError, TimeoutError, ValueError) as exc:
        rate_error = str(exc)

    area_results: list[dict] = []
    for area in country.areas:
        try:
            if rate_error is not None:
                raise ValueError(rate_error)
            area_results.append(
                fetch_area_prices(
                    api_key=api_key,
                    area=area,
                    zone=zone,
                    now_local=now_local,
                    start_utc=start_utc,
                    end_utc=end_utc,
                    currency=country.currency,
                    rates=rates,
                )
            )
        except (HTTPError, URLError, RuntimeError, TimeoutError, ET.ParseError, ValueError) as exc:
            print(f"Warning: {country.country_code}/{area.code} failed: {exc}")
            area_results.append(
                {
                    "area_code": area.code,
                    "eic_code": area.eic_code,
                    "prices": [],
                    "error": str(exc),
                }
            )

    successful_areas = [item for item in area_results if item.get("prices")]
    default_area_code = country.areas[0].code
    default_area = next((item for item in area_results if item["area_code"] == default_area_code), None)
    if default_area is None:
        default_area = successful_areas[0] if successful_areas else area_results[0]

    country_error = None
    if not successful_areas:
        country_error = f"No areas fetched successfully for {country.country_code}."

    return {
        "country": country.slug,
        "country_code": country.country_code,
        "display_name": country.display_name,
        "timezone": country.timezone_name,
        "target_date_local": target_date.isoformat(),
        "window_start_local": start_local.isoformat(),
        "window_end_local": end_local.isoformat(),
        "currency": country.currency,
        "exchange_rate": exchange_rate,
        "default_area_code": default_area_code,
        # Backward-compatible top-level area/prices for single-area consumers.
        "area_code": default_area["area_code"],
        "eic_code": default_area["eic_code"],
        "prices": default_area.get("prices", []),
        "areas": area_results,
        "errors": [item["error"] for item in area_results if item.get("error")],
        "error": country_error,
    }


def write_payload(country_slug: str, payload: dict) -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    destination = OUTPUT_DIR / f"{country_slug}.json"
    destination.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {destination}")


def discover_country_index() -> list[dict[str, str]]:
    countries: list[dict[str, str]] = []
    if not OUTPUT_DIR.exists():
        return countries

    for path in OUTPUT_DIR.glob("*.json"):
        if path.name == "countries.json":
            continue
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue

        slug = path.stem
        countries.append(
            {
                "slug": slug,
                "display_name": payload.get("display_name") or slug.replace("-", " ").title(),
                "country_code": payload.get("country_code") or "",
                "timezone": payload.get("timezone") or "UTC",
            }
        )

    countries.sort(key=lambda item: item["display_name"].casefold())
    return countries


def write_country_index() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    destination = OUTPUT_DIR / "countries.json"
    payload = {"countries": discover_country_index()}
    destination.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {destination}")


def can_keep_previous_payload(destination: Path, country: CountryConfig) -> bool:
    if not destination.exists():
        return False
    if country.currency != "RSD":
        return True

    # Older Serbia snapshots labelled unconverted euro prices as dinars.
    # Only retain a previously converted Serbia snapshot when a refresh fails.
    try:
        previous = json.loads(destination.read_text(encoding="utf-8"))
        rate = previous["exchange_rate"]
        return bool(previous["prices"]) and (
            rate["source"] == RSD_RATE_SOURCE
            and rate["base"] == "EUR"
            and rate["quote"] == "RSD"
            and type(rate["rate"]) in (int, float)
            and isfinite(rate["rate"])
            and rate["rate"] > 0
            and rate["rate"] != 1
        )
    except (OSError, KeyError, TypeError, ValueError):
        return False


def main() -> None:
    api_key = os.environ.get("ENTSOE_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("ENTSOE_API_KEY is not set.")

    rates = fetch_exchange_rates()
    failures: list[str] = []
    strict_failures = os.environ.get("FAIL_ON_COUNTRY_ERRORS", "").strip().lower() in {"1", "true", "yes"}

    for country in COUNTRIES:
        try:
            payload = fetch_country_payload(country=country, api_key=api_key, rates=rates)

            # Avoid overwriting a previously good country file with an all-error payload.
            destination = OUTPUT_DIR / f"{country.slug}.json"
            if payload.get("error") and can_keep_previous_payload(destination, country):
                failures.append(f"{country.country_code}: {payload['error']} (kept previous file)")
                continue

            write_payload(country_slug=country.slug, payload=payload)
            if payload.get("error"):
                failures.append(f"{country.country_code}: {payload['error']}")
        except Exception as exc:  # noqa: BLE001
            failures.append(f"{country.country_code}: {exc}")

    write_country_index()

    if failures:
        print("Country warnings: " + "; ".join(failures))
    if failures and strict_failures:
        raise RuntimeError("Failed countries: " + "; ".join(failures))


if __name__ == "__main__":
    main()
