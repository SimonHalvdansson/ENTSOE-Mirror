const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const dateFormatters = new Map();

export function localDateKey(date, timezone) {
  if (!dateFormatters.has(timezone)) {
    dateFormatters.set(timezone, new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }));
  }

  const parts = dateFormatters.get(timezone).formatToParts(date);
  const part = (type) => parts.find((entry) => entry.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function shiftDateKey(key, days) {
  const date = new Date(`${key}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function startOfLocalDay(key, timezone) {
  const utcMidnight = Date.parse(`${key}T00:00:00Z`);
  let low = utcMidnight - DAY_MS;
  let high = utcMidnight + DAY_MS;

  // Find the first instant on the local date. The market's offset can change between midnights.
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (localDateKey(mid, timezone) < key) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

export function dayBounds(dayKey, timezone) {
  return {
    start: new Date(startOfLocalDay(dayKey, timezone)),
    end: new Date(startOfLocalDay(shiftDateKey(dayKey, 1), timezone)),
  };
}

export function summarizeDay(points, dayKey, timezone) {
  if (!points.length) return null;

  const bounds = dayBounds(dayKey, timezone);
  const dayStart = +bounds.start;
  const dayEnd = +bounds.end;
  if (dayEnd <= dayStart) return null;

  let coveredUntil = dayStart;
  let weightedTotal = 0;
  let min = Infinity;
  let max = -Infinity;

  for (const point of points) {
    const start = Math.max(dayStart, +point.start);
    const end = Math.min(dayEnd, +point.end);
    if (start >= dayEnd) break;
    if (!(end > start) || !Number.isFinite(point.value)) continue;
    if (start !== coveredUntil) return null;

    weightedTotal += point.value * (end - start);
    min = Math.min(min, point.value);
    max = Math.max(max, point.value);
    coveredUntil = end;
  }

  return coveredUntil === dayEnd ? { min, max, average: weightedTotal / (dayEnd - dayStart) } : null;
}

function averageWindow(points, firstIndex, start, end) {
  let coveredUntil = start;
  let weightedTotal = 0;

  for (let index = firstIndex; index < points.length; index += 1) {
    const point = points[index];
    const next = Math.min(+point.end, end);
    if (+point.start !== coveredUntil || !(next > coveredUntil) || !Number.isFinite(point.value)) {
      break;
    }
    weightedTotal += point.value * (next - coveredUntil);
    if (next === end) return weightedTotal / (end - start);
    coveredUntil = next;
  }
  return null;
}

export function findCheapestWindow(points, now, durationHours) {
  const earliest = +now;
  const duration = durationHours * HOUR_MS;
  if (!Number.isFinite(earliest) || !Number.isFinite(duration) || duration <= 0) return null;

  let best = null;
  for (let index = 0; index < points.length; index += 1) {
    const start = +points[index].start;
    if (start < earliest) continue;

    const end = start + duration;
    const average = averageWindow(points, index, start, end);
    if (average !== null && (!best || average < best.average - 1e-10)) {
      best = { start: new Date(start), end: new Date(end), average };
    }
  }

  return best;
}
