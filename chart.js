const HOUR = 60 * 60 * 1000;
let chartCount = 0;

export function createPriceChart(container) {
  const gradientId = `flux-curve-ink-${++chartCount}`;
  const tooltip = document.createElement("div");
  tooltip.className = "curve-tooltip";
  tooltip.setAttribute("aria-hidden", "true");
  const tooltipTime = document.createElement("span");
  const tooltipPrice = document.createElement("strong");
  const tooltipDetail = document.createElement("span");
  tooltip.append(tooltipTime, tooltipPrice, tooltipDetail);

  const announcement = document.createElement("span");
  announcement.className = "curve-announcement";
  announcement.setAttribute("role", "status");

  let series;
  let plot;
  let selection;

  function hideSelection() {
    selection = undefined;
    tooltip.hidden = true;
    announcement.textContent = "";
    plot?.cursor.setAttribute("visibility", "hidden");
  }

  function showSelection(index, announce = false) {
    const interval = plot?.intervals[index];
    if (!interval || (selection === index && !announce)) {
      return;
    }

    selection = index;
    const { point, x, y } = interval;
    const time = series.formatInterval(point);
    const { unit, best } = series.options;
    const price = `${point.value.toFixed(5)} ${unit}`;
    let detail = series.isBar ? (point.end - point.start === HOUR ? "Hourly average" : "Partial-hour average") : "";
    if (best && point.start < best.end && point.end > best.start) {
      detail += `${detail ? "\n" : ""}Cheapest window\n${series.formatInterval(best)}`;
    }
    showTooltip(time, price, detail, x, y, announce);
    plot.cursor.setAttribute("visibility", "visible");
    plot.cursor.setAttribute("transform", `translate(${x} 0)`);
    plot.cursor.lastElementChild.setAttribute("cy", y);
  }

  function showTooltip(time, price, detail, x, y, announce) {
    tooltipTime.textContent = time;
    tooltipPrice.textContent = price;
    tooltipDetail.textContent = detail;
    tooltipDetail.hidden = !detail;
    tooltip.hidden = false;
    const left = Math.max(0, Math.min(x - tooltip.offsetWidth / 2, plot.width - tooltip.offsetWidth));
    const above = y - tooltip.offsetHeight - 10;
    tooltip.style.left = `${left}px`;
    const below = Math.min(y + 10, plot.height - tooltip.offsetHeight);
    tooltip.style.top = `${Math.max(0, above < 0 ? below : above)}px`;

    if (announce) {
      announcement.textContent = detail ? `${time}, ${price}, ${detail}` : `${time}, ${price}`;
    }
  }

  function scrub(event) {
    if (!plot) {
      return;
    }
    const rect = container.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const index = plot.intervals.findIndex((interval) => x >= interval.left && x < interval.right);
    if (index === -1 || y < plot.top || y > plot.bottom) {
      hideSelection();
      return;
    }
    showSelection(index);
  }

  container.addEventListener("pointermove", scrub);
  container.addEventListener("pointerdown", scrub);
  container.addEventListener("pointercancel", hideSelection);
  container.addEventListener("pointerleave", hideSelection);
  container.addEventListener("blur", hideSelection);
  container.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      hideSelection();
      return;
    }
    if (!plot || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      return;
    }

    event.preventDefault();
    const last = plot.intervals.length - 1;
    const step = event.key === "ArrowLeft" ? -1 : 1;
    const activeIndex = plot.intervals.findIndex((interval) => interval.kind === "current");
    const initial = activeIndex >= 0 ? activeIndex : step < 0 ? last : 0;
    const next = selection === undefined ? initial : selection + step;
    const index = event.key === "Home" ? 0 : event.key === "End" ? last : next;
    showSelection(Math.max(0, Math.min(last, index)), true);
  });

  function redraw() {
    if (!series) {
      return;
    }

    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width < 100 || height < 85 || (plot?.width === width && plot.height === height)) {
      return;
    }

    hideSelection();
    plot = buildPlot(series, width, height, gradientId);
    const wrapper = document.createElement("template");
    wrapper.innerHTML = plot.markup;
    container.replaceChildren(wrapper.content, tooltip, announcement);
    plot.cursor = container.querySelector(".curve-cursor");
  }

  const resizeObserver = new ResizeObserver(redraw);
  resizeObserver.observe(container);

  function clear(message) {
    hideSelection();
    series = undefined;
    plot = undefined;
    container.removeAttribute("tabindex");
    container.removeAttribute("role");
    container.removeAttribute("aria-label");
    const empty = document.createElement("p");
    empty.className = "curve-empty";
    empty.textContent = message;
    container.replaceChildren(empty);
  }

  return {
    render(points, options) {
      if (!points.length) {
        clear("No prices are available for this day.");
        return;
      }

      const start = +(options.dayStart ?? points[0].start);
      const end = +(options.dayEnd ?? points.at(-1).end);
      const visible = points.filter((point) => +point.start < end && +point.end > start && point.end > point.start);
      if (!visible.length || end <= start) {
        clear("No prices are available for this day.");
        return;
      }

      const { mode, timezone } = options;
      const isBar = mode !== "smooth" && mode !== "exact";
      series = {
        points: isBar ? hourlyBars(visible, start, end, timezone) : visible,
        options, start, end, isBar, formatInterval: intervalFormatter(timezone),
      };
      hideSelection();
      plot = undefined;
      container.tabIndex = 0;
      container.setAttribute("role", "group");
      const display = isBar ? " with hourly averages" : "";
      container.setAttribute("aria-label", `Spot price chart${display} in ${options.unit}. Use the arrow keys to inspect intervals.`);
      redraw();
    },
    showWindow() {
      const best = series?.options.best;
      if (!best || !plot) return;
      const range = plot.intervals.filter(({ point }) => point.start < best.end && point.end > best.start);
      if (!range.length) return;
      hideSelection();
      const price = `${best.average.toFixed(5)} ${series.options.unit} avg`;
      const x = (range[0].left + range.at(-1).right) / 2;
      const y = Math.min(...range.map((interval) => interval.y));
      showTooltip("Cheapest window", price, series.formatInterval(best), x, y, true);
      const space = tooltip.offsetWidth + 8;
      if (range[0].left > space) tooltip.style.left = `${range[0].left - space}px`;
      else if (range.at(-1).right + space < plot.width) tooltip.style.left = `${range.at(-1).right + 8}px`;
    },
    clear,
  };
}

function hourlyBars(points, start, end, timezone) {
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, minute: "2-digit", second: "2-digit" });
  const [minute, second] = clock.format(start).split(":").map(Number);
  const anchor = Math.floor(start / 1000) * 1000 - (minute * 60 + second) * 1000;
  const bars = [];

  for (const point of points) {
    const until = Math.min(+point.end, end);
    let from = Math.max(+point.start, start, bars.at(-1)?.end ?? start);
    while (from < until) {
      const hour = Math.floor((from - anchor) / HOUR);
      const to = Math.min(until, anchor + (hour + 1) * HOUR);
      const weighted = point.value * (to - from);
      const last = bars.at(-1);
      if (last?.hour === hour && last.end === from) {
        last.end = to;
        last.weighted += weighted;
      } else {
        bars.push({ hour, start: from, end: to, weighted });
      }
      from = to;
    }
  }

  return bars.map((bar) => ({
    start: new Date(bar.start),
    end: new Date(bar.end),
    value: bar.weighted / (bar.end - bar.start),
  }));
}

function buildPlot({ points, options, start, end, isBar }, width, height, gradientId) {
  const { timezone, mode, activePoint, best, average } = options;
  const cut = activePoint ? +activePoint.start : Date.now();
  const { ticks, decimals } = priceTicks(points);
  const labels = ticks.map((value) => value.toFixed(decimals));
  const left = Math.max(35, Math.max(...labels.map((label) => label.length)) * 7 + 11);
  const right = width - 20;
  const top = 10;
  const bottom = height - 29;
  const min = ticks[0];
  const max = ticks.at(-1);
  const xAt = (time) => left + ((time - start) / (end - start)) * (right - left);
  const yAt = (value) => top + ((max - value) / (max - min)) * (bottom - top);
  const zero = yAt(0);

  const intervals = points.map((point) => {
    const from = Math.max(+point.start, start);
    const to = Math.min(+point.end, end);
    const intervalLeft = xAt(from);
    const intervalRight = xAt(to);
    return {
      point, from, to,
      left: intervalLeft,
      right: intervalRight,
      x: (intervalLeft + intervalRight) / 2,
      y: yAt(point.value),
      kind: activePoint && from <= cut && cut < to ? "current" : to <= cut ? "past" : "future",
    };
  });

  const grid = ticks.map((tick, index) => {
    const y = round(yAt(tick));
    const baseline = tick === 0 ? " curve-baseline" : "";
    return `<line class="curve-grid${baseline}" x1="${left}" x2="${right}" y1="${y}" y2="${y}" />
      <text class="curve-tick curve-y-tick" text-anchor="end" x="${left - 9}" y="${y + 4}">${labels[index]}</text>`;
  }).join("");
  const axis = timeTicks(start, end, timezone, right - left).map(({ time, label }) => {
    const x = round(xAt(time));
    return `<text class="curve-tick curve-x-tick" text-anchor="middle" x="${x}" y="${height - 7}">${label}</text>`;
  }).join("");

  const active = intervals.find((interval) => interval.kind === "current");
  const marks = isBar
    ? intervals.map((interval) => barMark(interval, zero)).join("")
    : lineMarks(intervals, mode, zero, {
        left, right, gradientId, split: Math.max(0, Math.min(1, (cut - start) / (end - start))),
      });
  const marker = active && !isBar
    ? `<line class="curve-guide" x1="${round(active.x)}" x2="${round(active.x)}" y1="${top}" y2="${bottom}" />
      <circle class="curve-marker" cx="${round(active.x)}" cy="${round(active.y)}" r="4" />`
    : "";
  const guide = Number.isFinite(average)
    ? `<line class="curve-mean" x1="${left}" x2="${right}" y1="${round(yAt(average))}" y2="${round(yAt(average))}" />`
    : "";
  const now = active ? nowLabel(active, left, right) : "";
  // Clip a second pass of the same marks to the exact window. A quarter-hour
  // boundary can split an hourly bar, and a window can cross midnight.
  let highlight = "";
  if (best && best.start < end && best.end > start) {
    const x = xAt(Math.max(start, best.start));
    const until = xAt(Math.min(end, best.end));
    highlight = `<clipPath id="${gradientId}-window">
        <rect x="${round(x)}" y="0" width="${round(until - x)}" height="${height}" />
      </clipPath>
      <use class="curve-window" href="#${gradientId}-marks" clip-path="url(#${gradientId}-window)" />`;
  }

  return {
    width, height, intervals, top, bottom,
    markup: `<svg class="curve-svg" viewBox="0 0 ${width} ${height}" aria-hidden="true">
      ${grid}<g id="${gradientId}-marks">${marks}</g>${highlight}${guide}${marker}${now}${axis}
      <g class="curve-cursor" visibility="hidden">
        <line class="curve-scrub-guide" x1="0" x2="0" y1="${top}" y2="${bottom}" />
        <circle class="curve-scrub-dot" cx="0" cy="0" r="4" />
      </g>
    </svg>`,
  };
}

function nowLabel(active, left, right) {
  const x = Math.min(right - 23, Math.max(left + 23, active.x));
  const below = active.y < 39;
  const y = below ? active.y + 11 : active.y - 34;
  const tip = round(active.x - x);
  return `<g class="curve-now" transform="translate(${round(x)} ${round(y)})">
    <rect x="-23" width="46" height="22" rx="6" />
    <path d="M${tip - 5} ${below ? 0 : 22}h10l-5 ${below ? -6 : 6}Z" />
    <text text-anchor="middle" y="15.5">Now</text>
  </g>`;
}

function priceTicks(points) {
  const values = points.map((point) => point.value);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const target = (max - min || 0.04) / 4;
  const power = 10 ** Math.floor(Math.log10(target));
  const factor = [1, 2, 2.5, 5, 10].find((candidate) => candidate * power >= target) || 10;
  const step = factor * power;
  const first = Math.floor(min / step + 1e-9);
  const last = Math.max(first + 1, Math.ceil(max / step - 1e-9));
  const decimals = Math.min(8, Math.max(2, -Math.floor(Math.log10(power)) + (factor === 2.5 ? 1 : 0)));
  return {
    ticks: Array.from({ length: last - first + 1 }, (_, index) => (first + index) * step),
    decimals,
  };
}

function timeTicks(start, end, timezone, plotWidth) {
  const format = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const tickCount = Math.max(2, Math.floor(plotWidth / 51));
  const hours = (end - start) / HOUR;
  const stride = [1, 2, 3, 4, 6, 8, 12, 24].find((step) => hours / step <= tickCount) || 24;
  const startLabel = format.format(start);
  const endLabel = format.format(end);
  const ticks = [{ time: start, label: startLabel }];

  for (let time = start + HOUR; time < end; time += HOUR) {
    const label = format.format(time);
    if (Number(label.slice(0, 2)) % stride !== 0) {
      continue;
    }
    const nextDistance = (end - time) * plotWidth / (end - start);
    const previousDistance = (time - ticks.at(-1).time) * plotWidth / (end - start);
    if (nextDistance >= 40 && previousDistance >= 40) {
      ticks.push({ time, label });
    }
  }

  ticks.push({ time: end, label: startLabel === "00:00" && endLabel === "00:00" ? "24:00" : endLabel });
  return ticks;
}

function barMark(interval, zero) {
  const width = interval.right - interval.left;
  const gutter = Math.min(3, width * 0.23);
  const left = round(interval.left + gutter / 2);
  const right = round(interval.right - gutter / 2);
  const base = round(zero);
  const target = round(interval.y === zero ? zero - 0.8 : interval.y);
  const radius = Math.min(6, (right - left) / 2, Math.abs(target - base) / 2);
  const rootRadius = Math.min(3, radius);
  const direction = Math.sign(base - target);
  const shoulder = round(target + direction * radius);
  const foot = round(base - direction * rootRadius);
  const negative = interval.point.value < 0;
  const standardColor = `var(--curve-${interval.kind})`;
  const color = negative ? `var(--curve-negative-${interval.kind}, ${standardColor})` : standardColor;
  return `<path class="curve-bar curve-${interval.kind}${negative ? " curve-negative" : ""}" fill="var(--highlight, ${color})"
    d="M${round(left + rootRadius)},${base}Q${left},${base} ${left},${foot}V${shoulder}Q${left},${target} ${round(left + radius)},${target}H${round(right - radius)}Q${right},${target} ${right},${shoulder}V${foot}Q${right},${base} ${round(right - rootRadius)},${base}Z" />`;
}

function lineMarks(intervals, mode, zero, { left, right, gradientId, split }) {
  const fullPast = split === 1;
  const fullFuture = split === 0;
  const ink = fullPast ? "var(--curve-past)" : fullFuture ? "var(--curve-future)" : `url(#${gradientId})`;
  const stroke = `var(--highlight, ${ink})`;
  const definition = !fullPast && !fullFuture ? `<defs>
    <linearGradient id="${gradientId}" gradientUnits="userSpaceOnUse" x1="${left}" x2="${right}" y1="0" y2="0">
      <stop offset="${split}" stop-color="var(--curve-past)" />
      <stop offset="${split}" stop-color="var(--curve-future)" />
    </linearGradient>
  </defs>` : "";

  const runs = [];
  for (const interval of intervals) {
    if (runs.at(-1)?.at(-1)?.to === interval.from) {
      runs.at(-1).push(interval);
    } else {
      runs.push([interval]);
    }
  }

  return definition + runs.map((run) => {
    const first = run[0];
    const last = run.at(-1);
    const startPath = `M${round(first.left)},${round(first.y)}`;
    let path = startPath + `H${round(mode === "exact" ? first.right : first.x)}`;
    for (let index = 1; index < run.length; index += 1) {
      const current = run[index];
      if (mode === "exact") {
        path += `V${round(current.y)}H${round(current.right)}`;
      } else {
        const previous = run[index - 1];
        const control = (current.x - previous.x) * 0.42;
        path += `C${round(previous.x + control)},${round(previous.y)} ${round(current.x - control)},${round(current.y)} ${round(current.x)},${round(current.y)}`;
      }
    }
    if (mode === "smooth") {
      path += `H${round(last.right)}`;
    }

    const area = `${path}V${round(zero)}H${round(first.left)}Z`;
    return `<path class="curve-area" fill="${stroke}" opacity=".14" d="${area}" />
      <path class="curve-line" fill="none" stroke="${stroke}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" d="${path}" />`;
  }).join("");
}

function intervalFormatter(timezone) {
  const format = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const offset = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, timeZoneName: "shortOffset" });
  const zoneAt = (date) => offset.formatToParts(date).find((part) => part.type === "timeZoneName").value;
  return (point) => {
    const zone = zoneAt(point.start);
    const endZone = zoneAt(point.end);
    return zone === endZone
      ? `${format.format(point.start)}–${format.format(point.end)} ${zone}`
      : `${format.format(point.start)} ${zone}–${format.format(point.end)} ${endZone}`;
  };
}

function round(value) {
  return Math.round(value * 100) / 100;
}
