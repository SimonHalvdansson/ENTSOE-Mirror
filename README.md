# ENTSOE-Mirror
Hourly updated ENTSOE electricity spotprice data.

## Static hosting
This site is GitHub Pages friendly and does not require a runtime API.

- Country list comes from [`data/countries.json`](data/countries.json).
- Country data comes from `data/<slug>.json`.
## Price feeds

The refresh publishes **both** formats in the same Git commit. Existing clients
can keep using `data/` (no migration required). The dashboard reads current
prices directly from the repository's raw `main` assets, so refreshes do not
depend on a separate Pages deployment.

- `data-v2/countries.json`: `{"version":2,"countries":[...]}`, with the same
  country entries as the legacy catalog.
- `data-v2/<country>.json`: country metadata, one currency and exchange-rate
  record for the country, and one `areas` entry per bidding zone. The
  `default_area_code` refers to a zone; its prices are not duplicated.
- An area's `runs` are arrays of
  `[startEpochSeconds, stepSeconds, pricesPerMWhEUR, optionalLocalPricesPerKWh]`.
  Each price at index `i` covers the half-open UTC interval
  `[start + i*step, start + (i+1)*step)`. A break in coverage or change of
  interval length starts a new run; missing prices are not represented as zero.
  Use the IANA `timezone` for delivery dates and display, including DST.
- Divide EUR/MWh by 1,000 for EUR/kWh, then multiply by the published
  `exchange_rate.rate` for local currency (1 for EUR). When present, the last
  array gives exact local prices instead. Negative prices are valid.
- An area can have zero runs. `retained_dates` identifies local delivery dates
  carried forward after an unsuccessful or incomplete refresh;
  `incomplete_dates` identifies days where the published coverage is partial.
  The metadata never shifts an older delivery price to a new date.

Run `python compact_feed.py` to regenerate and report raw and per-file gzip
sizes on the same snapshots. `python compact_feed.py --check` checks the
committed output without rewriting it. The live website also falls back to the
legacy feed if v2 is unavailable or invalid, not when a valid area is empty.

## Reported generation

`generation.json` contains `{"version":1,"areas":{"NO1":{"start":...,"mw":{"B12":...}}}}`.
Keys are bidding-zone codes. Each area reports mean MW by ENTSO-E production type for
a completed UTC hour beginning at `start` (Unix seconds). The hourly job queries
[actual generation by type](https://transparencyplatform.zendesk.com/hc/en-us/articles/16648290299284)
(A75/A16), excluding storage consumption. It uses the newest full hour shared by the
reported types. Unreported types are unknown. This describes local generation and
does not account for imports, exports or individual supply contracts.

Updates can lag prices. A failed zone keeps its last timestamp. Clients should hide
data older than eight hours after the reported hour ends. Missing zones have no recent
report. Run `python -m unittest test_energy_mix` to test the parser offline.
