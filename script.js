import { createPriceChart } from "./chart.js?v=3";
import { createFeedClient } from "./feed.js";
import { dayBounds, findCheapestWindow, localDateKey, shiftDateKey, summarizeDay } from "./prices.js";

const elements = {
  dashboard: document.getElementById("dashboard"),
  regionButton: document.getElementById("detect-country-button"),
  regionButtonLabel: document.getElementById("location-button-label"),
  countrySelect: document.getElementById("country-select"),
  areaSelect: document.getElementById("area-select"),
  areaField: document.getElementById("area-field"),
  selectionHint: document.getElementById("selection-hint"),
  priceLabel: document.getElementById("price-label"),
  priceValue: document.getElementById("price-value"),
  priceUnit: document.getElementById("price-unit"),
  priceSubtitle: document.getElementById("price-subtitle"),
  priceFeedStatus: document.getElementById("price-feed-status"),
  priceRange: document.getElementById("price-range"),
  priceComparison: document.getElementById("price-comparison"),
  curveDays: document.getElementById("curve-days"),
  curveAverage: document.getElementById("curve-average"),
  curveDate: document.getElementById("curve-date"),
  curveUnit: document.getElementById("curve-unit"),
  curveModes: document.getElementById("curve-modes"),
  plannerDay: document.getElementById("planner-day"),
  plannerTime: document.getElementById("planner-time"),
  plannerAverage: document.getElementById("planner-average"),
  plannerTimeline: document.getElementById("planner-timeline"),
  plannerBars: document.getElementById("planner-bars"),
  plannerStart: document.getElementById("planner-start"),
  plannerEnd: document.getElementById("planner-end"),
  plannerDurations: document.getElementById("planner-durations"),
  showWindow: document.getElementById("show-window"),
  dailyAverages: document.getElementById("daily-averages"),
  upcomingTime: document.getElementById("upcoming-time"),
  changeHeading: document.getElementById("change-heading"),
  futureList: document.getElementById("future-list"),
  showIntervals: document.getElementById("show-intervals"),
};

const chart = createPriceChart(document.getElementById("chart"));
const STORAGE_KEY = "entsoe-selection";
// Read refreshed data independently of the GitHub Pages deployment.
const feed = createFeedClient("https://raw.githubusercontent.com/SimonHalvdansson/ENTSOE-Mirror/refs/heads/main/");
const IP_LOOKUP_URL = "https://ipapi.co/json/";
const IP_LOOKUP_TIMEOUT_MS = 5000;
const DEVICE_LOCATION_TIMEOUT_MS = 8000;
const INTERVAL_PREVIEW_COUNT = 3;
const ZONE_NAMES = {
  DK1: "West", DK2: "East",
  NO1: "Oslo", NO2: "Kristiansand", NO3: "Trondheim", NO4: "Tromsø", NO5: "Bergen",
  SE1: "Luleå", SE2: "Sundsvall", SE3: "Stockholm", SE4: "Malmö",
  "IT-CNOR": "Centre North", "IT-CSUD": "Centre South", "IT-NORD": "North",
  "IT-SARD": "Sardinia", "IT-CAL": "Calabria", "IT-SICI": "Sicily", "IT-SUD": "South",
};

const state = {
  countries: [],
  selectedSlug: "",
  selectedAreaCode: "",
  data: null,
  view: null,
  request: 0,
  selectionRevision: 0,
  chartDay: "",
  chartMode: "bar",
  duration: 2,
  showAllIntervals: false,
};

document.addEventListener("DOMContentLoaded", init);

async function init() {
  elements.countrySelect.addEventListener("change", async (event) => {
    state.selectionRevision += 1;
    setSelectionHint("");
    await loadCountryData(event.target.value);
  });
  elements.areaSelect.addEventListener("change", () => {
    state.selectionRevision += 1;
    state.selectedAreaCode = elements.areaSelect.value;
    state.showAllIntervals = false;
    setSelectionHint("");
    persistSelection();
    renderDashboard();
  });
  elements.regionButton.addEventListener("click", detectRegionFromLocation);
  elements.curveModes.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-mode]");
    if (!button || !state.view) return;
    state.chartMode = button.dataset.mode;
    setPressedOption(elements.curveModes, button);
    renderCurve();
  });
  elements.plannerDurations.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-hours]");
    if (!button || !state.view) return;
    state.duration = Number(button.dataset.hours);
    setPressedOption(elements.plannerDurations, button);
    renderPlanner();
    renderCurve();
  });
  elements.showWindow.addEventListener("click", () => {
    const view = state.view;
    if (!view?.best) return;
    selectDay(localDateKey(view.best.start, view.timezone));
    const panel = elements.curveDate.closest("section");
    panel.scrollIntoView({ block: "nearest" });
    document.getElementById("chart").focus({ preventScroll: true });
    chart.showWindow();
  });
  elements.curveDays.addEventListener("click", handleDayClick);
  elements.dailyAverages.addEventListener("click", handleDayClick);
  function handleDayClick(event) {
    const button = event.target.closest("button[data-day]");
    if (!button || !state.view) return;
    selectDay(button.dataset.day);
    const curvePanel = elements.curveDate.closest("section");
    if (curvePanel.getBoundingClientRect().top < 0) {
      curvePanel.scrollIntoView({ block: "start" });
      if (event.detail === 0) document.getElementById("chart").focus({ preventScroll: true });
    }
  }
  elements.showIntervals.addEventListener("click", () => {
    state.showAllIntervals = !state.showAllIntervals;
    renderFutureList();
  });

  try {
    state.countries = await fetchCountryList();
    renderCountryOptions(state.countries);

    if (!state.countries.length) {
      renderUnavailable("No markets are available.");
      return;
    }

    const initialSelection = resolveInitialSelection(state.countries);
    elements.countrySelect.value = initialSelection.slug;
    elements.countrySelect.disabled = false;
    elements.regionButton.disabled = false;
    await loadCountryData(initialSelection.slug, {
      preferredAreaCode: initialSelection.areaCode,
      useStoredArea: false,
    });
    if (!initialSelection.saved && state.selectionRevision === 0) {
      void refineSelectionFromIp(state.selectionRevision);
    }
  } catch (error) {
    console.error(error);
    renderUnavailable("Could not load the market list. Reload to try again.");
  }
}

function fetchCountryList() {
  return feed.getCatalog();
}

function renderCountryOptions(countries) {
  elements.countrySelect.innerHTML = "";
  for (const country of countries) {
    const option = document.createElement("option");
    option.value = country.slug;
    option.textContent = country.display_name || slugToTitle(country.slug);
    elements.countrySelect.appendChild(option);
  }
}

async function loadCountryData(slug, options = {}) {
  if (!slug) {
    return;
  }

  const request = ++state.request;
  const preferredAreaCode =
    typeof options.preferredAreaCode === "string" ? options.preferredAreaCode : "";
  const useStoredArea = options.useStoredArea !== false;
  state.selectedSlug = slug;
  state.selectedAreaCode =
    preferredAreaCode || (useStoredArea ? getStoredAreaCode(slug) : "");
  state.data = null;
  state.chartDay = "";
  state.showAllIntervals = false;
  elements.areaSelect.disabled = true;
  const market = state.countries.find((country) => country.slug === slug);
  renderUnavailable(`Loading ${market?.display_name || slugToTitle(slug)} prices…`, { loading: true });

  try {
    const data = await feed.getCountry(slug);
    if (request !== state.request) return false;
    state.data = data;
    syncAreaOptions();
    persistSelection();
    renderDashboard();
    return true;
  } catch (error) {
    if (request !== state.request) return false;
    console.error(error);
    elements.areaField.hidden = true;
    renderUnavailable(`Could not load prices for ${market?.display_name || slugToTitle(slug)}.`);
    return false;
  }
}

function resolveInitialSelection(countries) {
  const storedSelection = readStoredSelection();
  const storedCountry = countries.find(
    (country) => country.slug === storedSelection.slug
  );
  if (storedCountry) {
    const areaCode = getStoredAreaCode(storedCountry.slug);
    return { slug: storedCountry.slug, areaCode, saved: true };
  }

  const browserCountry = detectCountryFromBrowser(countries);
  return { slug: browserCountry?.slug || countries[0].slug, areaCode: "" };
}

function detectCountryFromBrowser(countries) {
  const regionCodes = getBrowserRegionCodes();
  for (const code of regionCodes) {
    const match = findCountryByCode(countries, code);
    if (match) {
      return match;
    }
  }

  const timezone = getBrowserTimezone();
  if (timezone) {
    return findCountryByTimezone(countries, timezone);
  }

  return null;
}

function getBrowserRegionCodes() {
  const locales = Array.isArray(navigator.languages)
    ? navigator.languages
    : [navigator.language];
  const codes = [];

  for (const locale of locales) {
    const match = String(locale || "")
      .trim()
      .match(/[-_]([A-Za-z]{2})(?:$|[-_])/);
    if (!match) {
      continue;
    }

    const code = match[1].toUpperCase();
    if (!codes.includes(code)) {
      codes.push(code);
    }
  }

  return codes;
}

function getBrowserTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch (error) {
    console.error(error);
    return "";
  }
}

async function refineSelectionFromIp(revision) {
  try {
    const payload = await fetchIpLookup();
    const selection = matchSelectionFromLocationPayload(payload, state.countries);

    if (
      !selection.country ||
      revision !== state.selectionRevision ||
      selectionMatchesCurrent(selection)
    ) {
      return;
    }

    await applyDetectedSelection(selection, revision);
  } catch {
    // Automatic location is optional when the browser's default market is usable.
  }
}

async function detectRegionFromLocation() {
  const revision = ++state.selectionRevision;
  setRegionButtonState(true);

  try {
    setSelectionHint("Checking your location…");
    const deviceCoords = await getDeviceCoordinates();
    if (revision !== state.selectionRevision) return;
    const selection = matchSelectionFromCoordinates(deviceCoords, state.countries);

    if (!selection.country) {
      setSelectionHint("Location couldn’t match a price zone. Choose your market above.");
      return;
    }

    await applyDetectedSelection(selection, revision, "Location matched");
  } catch {
    if (revision === state.selectionRevision) {
      setSelectionHint("Couldn’t access your location. Choose your market above.");
    }
  } finally {
    setRegionButtonState(false);
  }
}

function selectionMatchesCurrent(selection) {
  if (!selection?.country) {
    return false;
  }

  return selectionMatchesLoosely(
    { slug: selection.country.slug, areaCode: selection.areaCode },
    getCurrentSelection()
  );
}

function selectionMatchesLoosely(left, right) {
  if (!left || !right || left.slug !== right.slug) {
    return false;
  }

  if (!left.areaCode || !right.areaCode) {
    return true;
  }

  return left.areaCode === right.areaCode;
}

function getCurrentSelection() {
  return {
    slug: state.selectedSlug,
    areaCode: state.selectedAreaCode,
  };
}

function getDeviceCoordinates() {
  if (!("geolocation" in navigator)) {
    return Promise.reject(new Error("Geolocation is not available."));
  }

  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        resolve({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
        });
      },
      reject,
      {
        enableHighAccuracy: true,
        timeout: DEVICE_LOCATION_TIMEOUT_MS,
        maximumAge: 300000,
      }
    );
  });
}

async function fetchIpLookup() {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), IP_LOOKUP_TIMEOUT_MS);

  try {
    const response = await fetch(IP_LOOKUP_URL, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`IP lookup failed (${response.status}).`);
    }

    return await response.json();
  } finally {
    window.clearTimeout(timeoutId);
  }
}

function matchSelectionFromLocationPayload(payload, countries) {
  const countryCode = String(
    payload?.country_code || payload?.country || payload?.countryCode || ""
  ).toUpperCase();
  const timezone = String(payload?.timezone || "");
  const coordinates = extractCoordinates(payload);
  const country =
    findCountryByCode(countries, countryCode) ||
    findCountryByTimezone(countries, timezone) ||
    null;

  if (!country) {
    return { country: null, areaCode: "" };
  }

  const areaCode = coordinates
    ? inferAreaCodeFromCoordinates(
        country.slug,
        coordinates.latitude,
        coordinates.longitude
      )
    : "";

  return {
    country,
    areaCode,
  };
}

function extractCoordinates(payload) {
  const latitude = Number(
    payload?.latitude ?? payload?.lat ?? payload?.location?.latitude ?? NaN
  );
  const longitude = Number(
    payload?.longitude ?? payload?.lon ?? payload?.lng ?? payload?.location?.longitude ?? NaN
  );

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return null;
  }

  return { latitude, longitude };
}

function matchSelectionFromCoordinates(coordinates, countries) {
  if (!coordinates) {
    return { country: null, areaCode: "" };
  }

  const countrySlug = inferCountrySlugFromCoordinates(
    coordinates.latitude,
    coordinates.longitude
  );
  if (!countrySlug) {
    return { country: null, areaCode: "" };
  }

  const country = countries.find((entry) => entry.slug === countrySlug) || null;
  if (!country) {
    return { country: null, areaCode: "" };
  }

  return {
    country,
    areaCode: inferAreaCodeFromCoordinates(
      country.slug,
      coordinates.latitude,
      coordinates.longitude
    ),
  };
}

function inferCountrySlugFromCoordinates(latitude, longitude) {
  if (isInsideNorwayBounds(latitude, longitude)) {
    return "norway";
  }

  if (isInsideSwedenBounds(latitude, longitude)) {
    return "sweden";
  }

  return "";
}

function inferAreaCodeFromCoordinates(slug, latitude, longitude) {
  switch (slug) {
    case "norway":
      return inferNorwayAreaCode(latitude, longitude);
    case "sweden":
      return inferSwedenAreaCode(latitude, longitude);
    default:
      return "";
  }
}

function isInsideNorwayBounds(latitude, longitude) {
  return latitude >= 57.5 && latitude <= 71.5 && longitude >= 4 && longitude <= 32;
}

function isInsideSwedenBounds(latitude, longitude) {
  return latitude >= 55 && latitude <= 69.5 && longitude >= 10.5 && longitude <= 24.5;
}

// Approximate bidding-zone inference for static hosting without GIS boundary data.
function inferNorwayAreaCode(latitude, longitude) {
  if (!isInsideNorwayBounds(latitude, longitude)) {
    return "";
  }

  if (latitude >= 65) {
    return "NO4";
  }

  if (latitude >= 62.8) {
    return "NO3";
  }

  if (longitude <= 6.8 && latitude >= 59.3) {
    return "NO5";
  }

  if (longitude <= 8.8 && latitude >= 60.9) {
    return "NO5";
  }

  if (latitude < 59.1) {
    return "NO2";
  }

  if (longitude < 8.2 && latitude < 60.9) {
    return "NO2";
  }

  return "NO1";
}

function inferSwedenAreaCode(latitude, longitude) {
  if (!isInsideSwedenBounds(latitude, longitude)) {
    return "";
  }

  if (latitude >= 65) {
    return "SE1";
  }

  if (latitude >= 62.2) {
    return "SE2";
  }

  if (latitude < 56.2) {
    return "SE4";
  }

  if (latitude < 58.2 && longitude > 12) {
    return "SE4";
  }

  return "SE3";
}

async function applyDetectedSelection({ country, areaCode }, revision, label) {
  elements.countrySelect.value = country.slug;
  const loaded = await loadCountryData(country.slug, { preferredAreaCode: areaCode });
  if (loaded && label && revision === state.selectionRevision) {
    const zone = areaCode ? ` · ${areaCode}` : "";
    setSelectionHint(`${label} ${country.display_name}${zone}.`);
  }
}

function findCountryByCode(countries, code) {
  if (!code) {
    return null;
  }

  return (
    countries.find(
      (country) => String(country.country_code || "").toUpperCase() === code
    ) || null
  );
}

function findCountryByTimezone(countries, timezone) {
  if (!timezone) {
    return null;
  }

  return (
    countries.find(
      (country) => String(country.timezone || "") === timezone
    ) || null
  );
}

function setRegionButtonState(isLoading) {
  elements.regionButton.disabled = isLoading;
  elements.regionButtonLabel.textContent = isLoading ? "Locating…" : "Use my location";
}

function readStoredSelection() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { slug: "", areas: {} };
    }

    const parsed = JSON.parse(raw);
    return {
      slug: typeof parsed?.slug === "string" ? parsed.slug : "",
      areas:
        parsed?.areas && typeof parsed.areas === "object" ? parsed.areas : {},
    };
  } catch (error) {
    console.error(error);
    return { slug: "", areas: {} };
  }
}

function getStoredAreaCode(slug) {
  const { areas } = readStoredSelection();
  return typeof areas?.[slug] === "string" ? areas[slug] : "";
}

function persistSelection() {
  if (!state.selectedSlug) {
    return;
  }

  const existing = readStoredSelection();
  const next = {
    slug: state.selectedSlug,
    areas: {
      ...existing.areas,
    },
  };

  if (state.selectedAreaCode) {
    next.areas[state.selectedSlug] = state.selectedAreaCode;
  }

  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch (error) {
    console.error(error);
  }
}

function setSelectionHint(message) {
  elements.selectionHint.textContent = message;
}

function normalizePoints(entries) {
  const grouped = new Map();

  for (const entry of entries) {
    const start = new Date(entry.start_local || entry.start_utc);
    const end = new Date(entry.end_local || entry.end_utc);
    const value = Number(
      entry.price_per_kwh ?? entry.price_per_kwh_eur ?? NaN
    );

    if (
      Number.isNaN(start.getTime()) ||
      !(end > start) ||
      !Number.isFinite(value)
    ) {
      continue;
    }

    const key = start.toISOString();
    if (!grouped.has(key)) {
      grouped.set(key, {
        start,
        end,
        values: [],
        currency: entry.currency || null,
      });
    }

    const bucket = grouped.get(key);
    bucket.values.push(value);
    if (end > bucket.end) {
      bucket.end = end;
    }
    if (!bucket.currency && entry.currency) {
      bucket.currency = entry.currency;
    }
  }

  return [...grouped.values()]
    .map((bucket) => ({
      start: bucket.start,
      end: bucket.end,
      value: avg(bucket.values),
      currency: bucket.currency || "EUR",
    }))
    .sort((a, b) => a.start - b.start);
}

function renderDashboard() {
  const area = getSelectedAreaData();
  const points = normalizePoints(area.prices);
  if (!points.length) {
    renderUnavailable(area.error ? "The latest refresh could not load prices for this zone."
      : "No prices have been published for this price zone.");
    return;
  }
  if (area.retainedDates.length) {
    elements.priceFeedStatus.textContent =
      `Showing previously fetched prices for ${area.retainedDates.join(", ")}.`;
  } else {
    elements.priceFeedStatus.textContent = area.error ? "The latest refresh for this zone failed." : "";
  }

  const now = new Date();
  const timezone = state.data?.timezone || "UTC";
  const unit = formatCurrencyPerKwh(state.data?.currency || points[0].currency);
  const today = localDateKey(now, timezone);
  const dayFormatter = new Intl.DateTimeFormat("en-GB", {
    weekday: "short", day: "numeric", month: "short", timeZone: timezone,
  });
  const timeFormatter = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone,
  });
  const zoneFormatter = new Intl.DateTimeFormat("en-GB", { timeZoneName: "short", timeZone: timezone });
  const activePoint = points.find((point) => point.start <= now && now < point.end);
  const nextPoint = points.find((point) => point.start > now);
  const featured = activePoint || nextPoint || points.at(-1);
  const days = [-1, 0, 1].map((offset) => {
    const key = shiftDateKey(today, offset);
    const { start, end } = dayBounds(key, timezone);
    return {
      key,
      label: ["Yesterday", "Today", "Tomorrow"][offset + 1],
      hasPrices: points.some((point) => point.start < end && point.end > start),
      summary: summarizeDay(points, key, timezone),
    };
  });

  state.view = {
    points, now, timezone, unit, today, days, dayFormatter, timeFormatter, zoneFormatter, activePoint,
    upcoming: points.filter((point) => point.start >= now && point !== activePoint),
  };
  if (!state.chartDay || !days.some((day) => day.key === state.chartDay && day.hasPrices)) {
    state.chartDay = days[1].hasPrices ? today : localDateKey(featured.start, timezone);
  }

  elements.priceLabel.textContent = activePoint ? "Electricity now" : nextPoint ? "Next interval" : "Latest price";
  elements.priceValue.textContent = formatPrice(featured.value);
  elements.priceUnit.textContent = unit;
  const featuredDay = localDateKey(featured.start, timezone);
  const date = featuredDay === today ? "" : dayFormatter.format(featured.start) + " · ";
  elements.priceSubtitle.textContent = date + formatInterval(featured, state.view, true);

  setDashboardEnabled(true);
  renderPriceContext();
  renderPlanner();
  renderDailyAverages();
  renderCurve();
  renderFutureList();
  elements.dashboard.setAttribute("aria-busy", "false");
}

function renderPriceContext() {
  const { activePoint, days, unit } = state.view;
  const summary = days[1].summary;
  const visible = activePoint && summary;
  elements.priceRange.hidden = !visible;
  elements.priceComparison.hidden = !visible;
  if (!visible) return;

  document.getElementById("price-low").textContent = formatPrice(summary.min);
  document.getElementById("price-high").textContent = formatPrice(summary.max);
  const delta = activePoint.value - summary.average;
  const direction = Math.abs(delta) < 0.000005 ? "equal" : delta < 0 ? "below" : "above";
  // A percentage is misleading when the comparison price is zero or negative.
  const percent = Math.round(Math.abs(delta) * 100 / summary.average);
  const amount = summary.average > 0 && percent < 1000
    ? (percent ? `${percent}%` : "<1%")
    : `${formatPrice(Math.abs(delta))} ${unit}`;
  elements.priceComparison.dataset.direction = direction;
  document.getElementById("comparison-text").textContent = direction === "equal"
    ? "At today's average" : `${amount} ${direction} today's average`;
}

function selectDay(key) {
  state.chartDay = key;
  for (const button of elements.dailyAverages.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.day === key));
  }
  renderCurve();
}

function renderCurve() {
  const { points, timezone, unit, activePoint, dayFormatter, days, best } = state.view;
  const average = days.find((day) => day.key === state.chartDay)?.summary?.average;
  elements.curveDays.hidden = false;
  for (const button of elements.curveDays.children) {
    button.setAttribute("aria-pressed", String(button.dataset.day === state.chartDay));
  }
  elements.curveAverage.hidden = average == null;
  elements.curveAverage.textContent = average == null ? "" : `Avg ${formatPrice(average)} `;
  const { start, end } = dayBounds(state.chartDay, timezone);
  const date = dayFormatter.format(start);
  elements.curveDate.textContent = state.chartMode === "bar" ? `${date} · Hourly averages` : date;
  elements.curveUnit.textContent = unit;
  chart.render(points, {
    timezone, unit, activePoint, mode: state.chartMode, dayStart: start, dayEnd: end,
    average, best,
  });
}

function renderPlanner() {
  const view = state.view;
  const best = findCheapestWindow(view.points, view.now, state.duration);
  view.best = best;
  elements.showWindow.hidden = !best;
  const timeline = view.upcoming;
  elements.plannerTimeline.hidden = !timeline.length;
  elements.plannerDay.textContent = best ? plannerDayLabel(best, view) : "";
  elements.plannerTime.textContent = best ? formatInterval(best, view) : "—";
  elements.plannerAverage.textContent = best
    ? `${formatPrice(best.average)} ${view.unit} average`
    : "No continuous prices for this duration.";
  if (!timeline.length) return;

  const first = timeline[0].start;
  const last = timeline.at(-1).end;
  const count = Math.min(30, timeline.length);
  const span = (last - first) / count;
  const min = Math.min(...timeline.map((point) => point.value));
  const max = Math.max(...timeline.map((point) => point.value));
  const bars = document.createDocumentFragment();

  for (let index = 0; index < count; index += 1) {
    const start = +first + index * span;
    const end = start + span;
    let weighted = 0;
    let covered = 0;
    for (const point of timeline) {
      const duration = Math.min(end, +point.end) - Math.max(start, +point.start);
      if (duration <= 0) continue;
      weighted += point.value * duration;
      covered += duration;
    }
    const bar = document.createElement("span");
    const scale = max > min ? (weighted / covered - min) / (max - min) : 0.5;
    bar.style.setProperty("--bar-height", covered ? `${32 + scale * 68}%` : "0%");
    bar.classList.toggle("is-window", Boolean(best && best.start < end && best.end > start));
    bars.append(bar);
  }

  elements.plannerBars.replaceChildren(bars);
  elements.plannerStart.textContent = view.timeFormatter.format(first);
  elements.plannerEnd.textContent = (localDateKey(last, view.timezone) === view.today
    ? ""
    : view.dayFormatter.format(last) + " · ") + view.timeFormatter.format(last);
}

function plannerDayLabel(window, view) {
  const startKey = localDateKey(window.start, view.timezone);
  const endKey = localDateKey(window.end, view.timezone);
  const day = (key, date) => view.days.find((item) => item.key === key)?.label || view.dayFormatter.format(date);
  const from = day(startKey, window.start);
  const through = startKey === endKey ? "" : ` → ${day(endKey, window.end)}`;
  const zone = zoneName(window.start, view);
  const endZone = zoneName(window.end, view);
  return `${from}${through} · ${zone}${zone !== endZone ? ` / ${endZone}` : ""}`;
}

function renderDailyAverages() {
  const { days, unit, today } = state.view;
  elements.curveDays.replaceChildren(...days.map(({ key, label, hasPrices }) => {
    const button = makeText("button", "", label);
    button.type = "button";
    button.disabled = !hasPrices;
    button.dataset.day = key;
    button.setAttribute("aria-controls", "chart");
    return button;
  }));
  const items = days.map(({ key, label, hasPrices, summary }) => {
    const item = document.createElement("li");
    const row = document.createElement(hasPrices ? "button" : "div");
    row.className = "day-row";
    if (hasPrices) {
      row.type = "button";
      row.dataset.day = key;
      row.setAttribute("aria-pressed", String(key === state.chartDay));
      row.setAttribute("aria-controls", "chart");
    } else {
      row.dataset.empty = "";
    }
    const details = document.createElement("span");
    details.append(makeText("span", "day-name", label));
    if (summary) {
      details.append(makeText("span", "day-range", `${formatPrice(summary.min)}–${formatPrice(summary.max)} ${unit}`));
    }
    row.append(makeText("span", "day-token", String(Number(key.slice(-2)))), details);

    if (summary) {
      row.append(makeText("span", "day-price", `${formatPrice(summary.average)} ${unit}`));
    } else {
      const status = hasPrices ? "Partial data" : key < today ? "No prices" : "Awaiting prices";
      row.append(makeText("span", "day-status", status));
    }
    if (hasPrices) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      svg.setAttribute("class", "icon");
      svg.setAttribute("aria-hidden", "true");
      use.setAttribute("href", "#icon-chevron");
      svg.append(use);
      row.append(svg);
    }
    item.append(row);
    return item;
  });
  elements.dailyAverages.replaceChildren(...items);
}

function renderFutureList() {
  const view = state.view;
  const { upcoming, timezone, today, dayFormatter, unit } = view;
  const limit = state.showAllIntervals ? upcoming.length : INTERVAL_PREVIEW_COUNT;
  const showDate = upcoming.length && localDateKey(upcoming.at(-1).start, timezone) !== today;
  const zone = upcoming.length ? zoneName(upcoming[0].start, view) : zoneName(view.now, view);
  const endZone = upcoming.length ? zoneName(upcoming.at(-1).end, view) : zone;
  elements.upcomingTime.textContent = `Time (${zone}${zone !== endZone ? ` / ${endZone}` : ""})`;
  elements.showIntervals.hidden = upcoming.length <= INTERVAL_PREVIEW_COUNT;
  elements.showIntervals.setAttribute("aria-expanded", String(state.showAllIntervals));
  elements.showIntervals.textContent = state.showAllIntervals ? "Show fewer" : "Show all";
  const compare = view.activePoint && upcoming.length > 0;
  elements.changeHeading.hidden = !compare;

  if (!upcoming.length) {
    renderEmptyIntervals("No upcoming prices are available.");
    return;
  }

  const visible = upcoming.slice(0, limit);
  const changes = compare ? visible.map((point) => Number((point.value - view.activePoint.value).toFixed(5))) : [];
  const scale = Math.max(0, ...changes.map(Math.abs));
  const rows = visible.map((point, index) => {
    const row = document.createElement("tr");
    const time = document.createElement("td");
    if (showDate && localDateKey(point.start, timezone) !== today) {
      time.append(makeText("span", "interval-date", dayFormatter.format(point.start) + " · "));
    }
    time.append(formatInterval(point, view, zone !== endZone));
    row.append(time, makeText("td", "", `${formatPrice(point.value, true)} ${unit}`));
    if (compare) {
      const delta = changes[index];
      const cell = document.createElement("td");
      const change = document.createElement("div");
      change.className = "price-change";
      change.dataset.direction = delta > 0 ? "above" : delta < 0 ? "below" : "equal";
      const bar = document.createElement("span");
      bar.setAttribute("aria-hidden", "true");
      bar.style.setProperty("--extent", scale ? `${Math.abs(delta) / scale * 50}%` : "0%");
      change.append(bar, `${delta > 0 ? "+" : ""}${formatPrice(delta, true)}`);
      cell.append(change);
      row.append(cell);
    }
    return row;
  });
  elements.futureList.replaceChildren(...rows);
}

function renderEmptyIntervals(message) {
  const row = document.createElement("tr");
  const cell = makeText("td", "", message);
  cell.colSpan = 2;
  row.append(cell);
  elements.futureList.replaceChildren(row);
}

function renderUnavailable(message, { loading = false } = {}) {
  elements.priceFeedStatus.textContent = "";
  elements.priceRange.hidden = true;
  elements.priceComparison.hidden = true;
  elements.curveDays.hidden = true;
  elements.curveAverage.hidden = true;
  elements.showWindow.hidden = true;
  elements.changeHeading.hidden = true;
  state.view = null;
  setDashboardEnabled(false);
  elements.dashboard.setAttribute("aria-busy", String(loading));
  elements.priceLabel.textContent = loading ? "Electricity now" : "Price unavailable";
  elements.priceValue.textContent = "—";
  elements.priceUnit.textContent = "";
  elements.priceSubtitle.textContent = message;
  elements.curveDate.textContent = "";
  elements.curveUnit.textContent = "";
  elements.plannerDay.textContent = "";
  elements.plannerTime.textContent = "—";
  elements.plannerAverage.textContent = loading ? "Loading prices…" : "No prices available.";
  elements.plannerTimeline.hidden = true;
  elements.showIntervals.hidden = true;
  elements.upcomingTime.textContent = "Time";
  chart.clear(loading ? "Loading prices…" : "No prices available to chart.");
  elements.dailyAverages.replaceChildren(makeText("li", "empty-row", loading ? "Loading prices…" : "No daily prices available."));
  renderEmptyIntervals(loading ? "Loading prices…" : "No upcoming prices are available.");
}

function setDashboardEnabled(enabled) {
  for (const group of [elements.curveModes, elements.plannerDurations]) {
    for (const button of group.querySelectorAll("button")) button.disabled = !enabled;
  }
}

function setPressedOption(group, selected) {
  for (const button of group.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button === selected));
  }
}

function makeText(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = value;
  return element;
}

function zoneName(date, view) {
  return view.zoneFormatter.formatToParts(date).find((part) => part.type === "timeZoneName")?.value || view.timezone;
}

function formatInterval({ start, end }, view, includeZone = false) {
  const from = view.timeFormatter.format(start);
  const to = view.timeFormatter.format(end);
  const startZone = zoneName(start, view);
  const endZone = zoneName(end, view);
  if (startZone !== endZone) return `${from} ${startZone}–${to} ${endZone}`;
  return `${from}–${to}${includeZone ? ` · ${startZone}` : ""}`;
}

function formatPrice(value, detailed = false) {
  const digits = detailed || (value !== 0 && Math.abs(value) < 0.01) ? 5 : 2;
  const formatted = value.toFixed(digits);
  return Number(formatted) === 0 ? (0).toFixed(digits) : formatted;
}

function formatCurrencyPerKwh(currencyCode) {
  const code = String(currencyCode || "").toUpperCase();
  const symbols = {
    EUR: "€", NOK: "kr", SEK: "kr", DKK: "kr", CHF: "CHF",
    CZK: "Kč", PLN: "zł", HUF: "Ft", RON: "lei", BGN: "лв", RSD: "din",
  };
  return `${symbols[code] || code || "EUR"}/kWh`;
}

function syncAreaOptions() {
  const areas = getAreaEntries(state.data);
  elements.areaSelect.innerHTML = "";

  if (!areas.length) {
    elements.areaField.hidden = true;
    elements.areaSelect.disabled = true;
    state.selectedAreaCode = "";
    return;
  }

  const preferred = state.selectedAreaCode;
  const fallback =
    state.data?.default_area_code || state.data?.area_code || areas[0].area_code;
  const selectedAreaCode = areas.some((area) => area.area_code === preferred)
    ? preferred
    : areas.some((area) => area.area_code === fallback)
      ? fallback
      : areas[0].area_code;

  for (const area of areas) {
    const option = document.createElement("option");
    option.value = area.area_code;
    const name = ZONE_NAMES[area.area_code];
    option.textContent = name ? `${area.area_code} · ${name}` : area.area_code;
    elements.areaSelect.appendChild(option);
  }

  elements.areaField.hidden = areas.length <= 1;
  elements.areaSelect.value = selectedAreaCode;
  elements.areaSelect.disabled = areas.length <= 1;
  state.selectedAreaCode = selectedAreaCode;
}

function getAreaEntries(data) {
  if (Array.isArray(data?.areas) && data.areas.length) {
    return data.areas.filter(
      (area) => typeof area.area_code === "string" && Array.isArray(area.prices)
    );
  }

  if (Array.isArray(data?.prices)) {
    return [
      {
        area_code: data.area_code || data.default_area_code || "DEFAULT",
        prices: data.prices,
      },
    ];
  }

  return [];
}

function getSelectedAreaData() {
  const areas = getAreaEntries(state.data);
  if (!areas.length) {
    return { areaCode: "", prices: [], retainedDates: [], error: null };
  }

  const selected =
    areas.find((area) => area.area_code === state.selectedAreaCode) || areas[0];

  return {
    areaCode: selected.area_code,
    prices: selected.prices,
    retainedDates: Array.isArray(selected.retained_dates) ? selected.retained_dates : [],
    error: selected.error,
  };
}

function slugToTitle(slug) {
  return slug
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function avg(values) {
  if (!values.length) {
    return 0;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
