"""Hourly ENTSO-E A75 generation snapshots. The price feeds are independent."""
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
from urllib.parse import urlencode
import xml.etree.ElementTree as ET

from entsoe_fetcher import COUNTRIES, ENTSOE_API_URL, ENTSOE_PERIOD_FORMAT, fetch_entsoe_text

FEED = Path("generation.json")
STEP = {"PT15M": 900, "PT30M": 1800, "PT60M": 3600, "PT1H": 3600}


def instant(value):
    return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp())


def snapshot(xml, eic, now):
    """Use a common, completed hour. Never combine different delivery periods."""
    root = ET.fromstring(xml)
    for elem in root.iter():
        elem.tag = elem.tag.split("}")[-1]
    series = defaultdict(dict)
    for ts in root.iter("TimeSeries"):
        # An out-domain records consumption (e.g. pumping), not generation.
        if ts.find("outBiddingZone_Domain.mRID") is not None:
            continue
        if ts.findtext("inBiddingZone_Domain.mRID") != eic:
            continue
        psr = ts.findtext(".//psrType")
        if not psr or ts.findtext("quantity_Measure_Unit.name", "MAW") not in ("MAW", "MW"):
            continue
        for period in ts.findall("Period"):
            step = STEP.get(period.findtext("resolution"))
            if not step:
                return None
            start = instant(period.findtext("timeInterval/start"))
            end = instant(period.findtext("timeInterval/end"))
            points = sorted((int(p.findtext("position"))-1, float(p.findtext("quantity")))
                            for p in period.findall("Point"))
            for i, (pos, mw) in enumerate(points):
                if not math.isfinite(mw) or mw < 0 or pos < 0:
                    return None
                stop = start + (pos+1)*step
                if ts.findtext("curveType") == "A03":
                    stop = start + points[i+1][0]*step if i+1 < len(points) else end
                for stamp in range(start+pos*step, min(end, stop, now), 900):
                    # Overlapping periods with different measurements cannot be summed safely.
                    if series[psr].setdefault(stamp, mw) != mw:
                        return None
    if not series:
        return None
    for hour in range(now//3600*3600-3600, now-9*3600, -3600):
        stamps = range(hour, hour+3600, 900)
        if not all(all(t in values for t in stamps) for values in series.values()):
            continue
        output = {k: round(sum(v[t] for t in stamps)/4, 3) for k, v in sorted(series.items())}
        if sum(output.values()) > 0:
            return {"start": hour, "mw": output}
    return None


def main():
    key = os.environ["ENTSOE_API_KEY"].strip()
    now = int(datetime.now(timezone.utc).timestamp())
    def utc(t):
        return datetime.fromtimestamp(t, timezone.utc).strftime(ENTSOE_PERIOD_FORMAT)
    prior = json.loads(FEED.read_text())["areas"] if FEED.exists() else {}
    current = {}
    def fetch(area):
        eic = area.eic_code
        hour = now // 3600 * 3600
        params = dict(securityToken=key, documentType="A75", processType="A16",
                      in_Domain=eic, periodStart=utc(hour - 8 * 3600), periodEnd=utc(hour))
        try:
            xml = fetch_entsoe_text(ENTSOE_API_URL + "?" + urlencode(params))
            row = snapshot(xml, eic, now)
            if not row:
                root = ET.fromstring(xml)
                print(f"{area.code}: no snapshot in {root.tag.split('}')[-1]}, "
                      f"{len(root.findall('.//{*}TimeSeries'))} series", flush=True)
            return row
        except Exception as error:
            # Do not log the request URL or the API key.
            print(f"{area.code}: {type(error).__name__} {getattr(error, 'code', '')}", flush=True)
            return None

    # Query each physical zone once. A few slow responses must not serialize the whole feed.
    areas = {a.eic_code: a for country in COUNTRIES for a in country.areas}
    with ThreadPoolExecutor(max_workers=5) as pool:
        results = dict(zip(areas, pool.map(fetch, areas.values())))
    for country in COUNTRIES:
        for area in country.areas:
            row = results[area.eic_code]
            previous = prior.get(area.code)
            if previous and (not row or previous["start"] > row["start"]):
                row = previous
            if row and now-9*3600 <= row["start"] <= now-3600:
                current[area.code] = row
            else:
                print(f"{area.code}: no recent common hour")
    print(f"Generation available for {len(current)} bidding zones")
    if not any(results.values()):
        raise RuntimeError("No recent generation response. Keeping previous file.")
    text = json.dumps({"version": 1, "areas": current}, sort_keys=True, separators=(",", ":"))
    FEED.write_text(text+"\n", encoding="utf-8")


if __name__ == "__main__":
    main()
