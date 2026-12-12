// Decode the compact feed into the field names used by the dashboard.
export function decodeCompactCountry(payload) {
  if (payload?.version !== 2 || typeof payload.currency !== "string" || !payload.currency ||
      typeof payload.timezone !== "string" || !payload.timezone ||
      !Array.isArray(payload.areas) || !payload.areas.length) {
    throw new Error("Invalid compact country document.");
  }
  const currency = payload.currency;
  const rate = currency === "EUR" ? 1 : payload.exchange_rate?.rate;
  const areaCodes = new Set();
  const areas = payload.areas.map((area) => {
    if (typeof area?.area_code !== "string" || !area.area_code ||
        areaCodes.has(area.area_code) || !Array.isArray(area.runs)) {
      throw new Error("Invalid compact area.");
    }
    areaCodes.add(area.area_code);
    const prices = [];
    let previousEnd = -Infinity;
    for (const run of area.runs) {
      if (!Array.isArray(run) || run.length < 3 || run.length > 4) {
        throw new Error("Invalid compact price run.");
      }
      const [start, step, eur, local] = run;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(step) || step <= 0 ||
          start < previousEnd || !Array.isArray(eur) || !eur.length ||
          (run.length === 4 && (!Array.isArray(local) || local.length !== eur.length)) ||
          (run.length === 3 && (!Number.isFinite(rate) || rate <= 0))) {
        throw new Error("Invalid compact price run.");
      }
      const end = start + step * eur.length;
      if (!Number.isSafeInteger(end) || Math.max(Math.abs(start), Math.abs(end)) > 8.64e12) {
        throw new Error("Compact price timestamp out of range.");
      }
      for (const [index, mwh] of eur.entries()) {
        const eurKwh = mwh / 1000;
        const localKwh = local ? local[index] : eurKwh * rate;
        if (!Number.isFinite(mwh) || !Number.isFinite(localKwh)) {
          throw new Error("Invalid compact price amount.");
        }
        prices.push({
          start_utc: new Date((start + index * step) * 1000).toISOString(),
          end_utc: new Date((start + (index + 1) * step) * 1000).toISOString(),
          price_per_mwh_eur: mwh,
          price_per_kwh_eur: eurKwh,
          price_per_kwh: localKwh,
          currency,
        });
      }
      previousEnd = end;
    }
    return { ...area, prices };
  });
  return { ...payload, areas };
}

export function decodeCompactCatalog(payload) {
  if (payload?.version !== 2 || !Array.isArray(payload.countries) ||
      !payload.countries.length || !payload.countries.every((country) =>
        typeof country?.slug === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(country.slug))) {
    throw new Error("Invalid compact market list.");
  }
  return payload.countries;
}

export function decodeLegacyCatalog(payload) {
  const countries = Array.isArray(payload) ? payload : payload?.countries;
  if (!Array.isArray(countries)) throw new Error("Invalid legacy market list.");
  return countries;
}

export function decodeLegacyCountry(payload) {
  if (!payload || (!Array.isArray(payload.areas) && !Array.isArray(payload.prices))) {
    throw new Error("Invalid legacy country document.");
  }
  return payload;
}

export function createFeedClient(baseURL, fetchRequest = globalThis.fetch) {
  async function read(folder, file, decode) {
    const url = new URL(`${folder}/${file}`, baseURL);
    const response = await fetchRequest(url, { cache: "no-store" });
    if (!response.ok) throw new Error(`Price feed request failed (${response.status}).`);
    return decode(await response.json());
  }

  async function compactFirst(file, decodeCompact, decodeLegacy) {
    try {
      return await read("data-v2", file, decodeCompact);
    } catch {
      return read("data", file, decodeLegacy);
    }
  }

  return {
    getCatalog: () => compactFirst("countries.json", decodeCompactCatalog, decodeLegacyCatalog),
    getCountry: (slug) => compactFirst(`${encodeURIComponent(slug)}.json`, decodeCompactCountry, decodeLegacyCountry),
  };
}
