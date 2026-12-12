#!/usr/bin/env python3
"""Publish the compact Flux feed from the compatible legacy snapshots."""

from __future__ import annotations

import argparse
import gzip
import json
from datetime import datetime
from math import isfinite
from pathlib import Path

VERSION = 2
BASE = Path(__file__).resolve().parent
COUNTRY_FIELDS = (
    "country", "country_code", "display_name", "timezone", "target_date_local",
    "window_start_local", "window_end_local", "currency", "exchange_rate", "default_area_code",
)


def finite(value: object) -> bool:
    return type(value) in (int, float) and isfinite(value)


def epoch_seconds(value: str) -> int:
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None or dt.microsecond:
        raise ValueError(f"Expected an offset and whole seconds: {value!r}")
    return int(dt.timestamp())


def encode_area(area: dict, currency: str, rate: float | None) -> dict:
    runs: list[list] = []
    local_prices: list[list[float]] = []
    exceptions: list[bool] = []
    previous_end = None
    for row in sorted(area["prices"], key=lambda row: epoch_seconds(row["start_utc"])):
        start = epoch_seconds(row["start_utc"])
        end = epoch_seconds(row["end_utc"])
        step = end - start
        eur_mwh = row["price_per_mwh_eur"]
        local_kwh = row["price_per_kwh"]
        if step <= 0 or (previous_end is not None and start < previous_end):
            raise ValueError(f"Invalid or overlapping intervals in {area['area_code']}")
        if not finite(eur_mwh) or not finite(local_kwh) or row["currency"] != currency:
            raise ValueError(f"Invalid prices or currency in {area['area_code']}")
        eur_kwh = eur_mwh / 1000
        if row.get("price_per_kwh_eur", eur_kwh) != eur_kwh:
            raise ValueError(f"Inconsistent EUR units in {area['area_code']}")
        if not runs or start != previous_end or step != runs[-1][1]:
            runs.append([start, step, []])
            local_prices.append([])
            exceptions.append(False)
        runs[-1][2].append(eur_mwh)
        local_prices[-1].append(local_kwh)
        exceptions[-1] |= rate is None or eur_kwh * rate != local_kwh
        previous_end = end
    for run, prices, needs_override in zip(runs, local_prices, exceptions):
        if needs_override:
            run.append(prices)
    result = {key: area[key] for key in ("area_code", "eic_code") if key in area}
    result["runs"] = runs
    for key in ("retained_dates", "incomplete_dates"):
        if area.get(key):
            result[key] = area[key]
    if area.get("error"):
        # Raw upstream diagnostics are for job logs, not the public feed.
        result["error"] = "Price refresh failed."
    return result


def encode_country(legacy: dict) -> dict:
    result = {"version": VERSION, **{key: legacy[key] for key in COUNTRY_FIELDS if key in legacy}}
    currency = legacy["currency"]
    rate = 1 if currency == "EUR" else (legacy.get("exchange_rate") or {}).get("rate")
    if not finite(rate) or rate <= 0:
        rate = None
    areas = legacy.get("areas")
    if areas is None:
        areas = [legacy]
    result["areas"] = [encode_area(area, currency, rate) for area in areas]
    return result


def as_bytes(payload: dict) -> bytes:
    return (json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode()


def publish(legacy_dir: Path, compact_dir: Path, *, check: bool = False) -> dict[str, tuple[int, int, int, int]]:
    """Generate (or check) both clients' stable files and report raw and gzip bytes."""
    legacy_index = (legacy_dir / "countries.json").read_bytes()
    catalog = json.loads(legacy_index)
    files = {"countries.json": (legacy_index, as_bytes({"version": VERSION, "countries": catalog["countries"]}))}
    for entry in catalog["countries"]:
        name = entry["slug"] + ".json"
        raw = (legacy_dir / name).read_bytes()
        files[name] = raw, as_bytes(encode_country(json.loads(raw)))

    if check:
        mismatches = [
            name for name, (_, expected) in files.items()
            if not (compact_dir / name).is_file() or (compact_dir / name).read_bytes() != expected
        ]
        if mismatches:
            raise ValueError("Compact feed needs regenerating: " + ", ".join(mismatches))
    else:
        compact_dir.mkdir(parents=True, exist_ok=True)
        for name, (_, compact) in files.items():
            (compact_dir / name).write_bytes(compact)

    return {
        name: (len(raw), len(compact), len(gzip.compress(raw, mtime=0)), len(gzip.compress(compact, mtime=0)))
        for name, (raw, compact) in files.items()
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--legacy-dir", type=Path, default=BASE / "data")
    parser.add_argument("--output-dir", type=Path, default=BASE / "data-v2")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    sizes = publish(args.legacy_dir, args.output_dir, check=args.check)
    print("Snapshot              Legacy B      v2 B    Saved    Legacy gzip B   v2 gzip B    Saved")
    sizes["TOTAL"] = tuple(map(sum, zip(*sizes.values())))
    for name, (raw, compact, gz, compact_gz) in sizes.items():
        print(f"{name:19} {raw:10,} {compact:9,} {1-compact/raw:8.1%} {gz:16,} {compact_gz:11,} {1-compact_gz/gz:8.1%}")


if __name__ == "__main__":
    main()
