import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { createFeedClient, decodeCompactCatalog, decodeCompactCountry } from "../feed.js";

const readJSON = async (dir, file) => JSON.parse(await readFile(new URL(`../${dir}/${file}`, import.meta.url)));
const country = (runs, extra = {}) => ({
  version: 2, currency: "NOK", timezone: "Europe/Oslo", exchange_rate: {rate: 10.5},
  areas: [{area_code: "NO3", runs}], ...extra,
});

test("all committed v2 documents reproduce every canonical interval and price", async () => {
  const compactCatalog = decodeCompactCatalog(await readJSON("data-v2", "countries.json"));
  assert.deepEqual(compactCatalog, (await readJSON("data", "countries.json")).countries);
  for (const { slug } of compactCatalog) {
    const legacy = await readJSON("data", `${slug}.json`);
    const compact = decodeCompactCountry(await readJSON("data-v2", `${slug}.json`));
    assert.equal(compact.default_area_code, legacy.default_area_code, slug);
    assert.equal(compact.timezone, legacy.timezone, slug);
    assert.equal(compact.currency, legacy.currency, slug);
    assert.equal(compact.areas.length, legacy.areas.length, slug);
    for (const [index, legacyArea] of legacy.areas.entries()) {
      const actual = compact.areas[index];
      assert.equal(actual.area_code, legacyArea.area_code, slug);
      assert.equal(actual.prices.length, legacyArea.prices.length, slug);
      const canonical = (p) => [Date.parse(p.start_utc), Date.parse(p.end_utc),
        p.price_per_mwh_eur, p.price_per_kwh_eur, p.price_per_kwh, p.currency];
      assert.deepEqual(actual.prices.map(canonical), legacyArea.prices.map(canonical), slug);
      assert.deepEqual(actual.retained_dates, legacyArea.retained_dates?.length ? legacyArea.retained_dates : undefined);
    }
  }
});

test("UTC arithmetic preserves fall DST overlap, omitted intervals, non-quarter runs and overrides", () => {
  const t = Date.parse("2026-10-25T00:30:00Z") / 1000;
  const result = decodeCompactCountry(country([[t,900,[-5,0]], [t+3600,3600,[30],[0.123]]]));
  const [a,b,c] = result.areas[0].prices;
  assert.equal(a.price_per_kwh, -0.0525);
  assert.equal(b.end_utc, "2026-10-25T01:00:00.000Z");
  assert.equal(c.start_utc, "2026-10-25T01:30:00.000Z");
  assert.equal(c.end_utc, "2026-10-25T02:30:00.000Z");
  assert.equal(c.price_per_kwh, 0.123);
  const wall = new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Oslo",hour:"2-digit",minute:"2-digit"});
  assert.equal(wall.format(new Date(a.start_utc)), wall.format(new Date(c.start_utc)));
});

test("falls back on a network error, 404, or invalid v2, but not on a valid empty area", async () => {
  const legacy = {area_code:"NO3", prices:[]};
  for (const status of ["network", 404, 200]) {
    const paths = [];
    const client = createFeedClient("https://example.invalid/root/", async (url) => {
      paths.push(url.pathname);
      if (paths.length === 2) return { ok: true, json: async () => legacy };
      if (status === "network") throw new Error("network");
      return { ok: status === 200, status, json: async () => country([[0,900,[null]]]) };
    });
    assert.equal(await client.getCountry("norway"), legacy);
    assert.deepEqual(paths, ["/root/data-v2/norway.json","/root/data/norway.json"]);
  }
  let calls = 0;
  const client = createFeedClient("https://example.invalid/", async () => {
    calls++;
    return { ok: true, json: async () => country([]) };
  });
  assert.deepEqual((await client.getCountry("norway")).areas[0].prices, []);
  assert.equal(calls, 1);
});

test("rejects malformed/overlapping runs and misaligned local overrides", () => {
  assert.throws(() => decodeCompactCountry(country([[0,0,[1]]])));
  assert.throws(() => decodeCompactCountry(country([[0,900,[1]], [899,900,[1]]])));
  assert.throws(() => decodeCompactCountry(country([[0,900,[1],[0,1]]])));
  assert.throws(() => decodeCompactCountry(country([[0,900,[1]]],{exchange_rate:null})));
});
