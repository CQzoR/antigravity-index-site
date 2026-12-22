const DEFAULT_INSTRUMENTS = [
  { id: "spx", name: "S&P 500", cash: "FOREXCOM:SPXUSD", cashTag: "SPX", futures: "OANDA:SPX500USD", futuresTag: "ES1!" },
  { id: "ndx", name: "Nasdaq 100", cash: "FOREXCOM:NSXUSD", cashTag: "NDX", futures: "OANDA:NAS100USD", futuresTag: "NQ1!" },
  { id: "dji", name: "Dow 30", cash: "FOREXCOM:DJI", cashTag: "DJI", futures: "OANDA:US30USD", futuresTag: "YM1!" },
  { id: "rut", name: "Russell 2000", cash: "OANDA:US2000USD", cashTag: "RUT", futures: "OANDA:US2000USD", futuresTag: "RTY1!" },
  { id: "us10y", name: "US 10Y Yield", type: "bond-json", bondKey: "us10y", cashTag: "US10Y%", futuresTag: "US10Y%" },
  { id: "eu10y", name: "EU 10Y Yield", type: "bond-json", bondKey: "eu10y", cashTag: "DE/EU10Y%", futuresTag: "DE/EU10Y%" },
  { id: "credit", name: "Credit", type: "bond-json", bondKey: "credit_spread", cashTag: "HYG/IEI", futuresTag: "HYG/IEI" },
  { id: "vix", name: "VIX", cash: "CAPITALCOM:VIX", cashTag: "VIX", futures: "CAPITALCOM:VIX", futuresTag: "VIX" },
  { id: "dxy", name: "DXY", cash: "CAPITALCOM:DXY", cashTag: "DXY", futures: "CAPITALCOM:DXY", futuresTag: "DXY" },
  { id: "btc", name: "Bitcoin USD", cash: "BINANCE:BTCUSDT", cashTag: "BTC", futures: "BINANCE:BTCUSDT", futuresTag: "BTC" },
  { id: "gold", name: "Gold", cash: "OANDA:XAUUSD", cashTag: "XAU", futures: "OANDA:XAUUSD", futuresTag: "GC1!" },
  { id: "oil", name: "Crude Oil", cash: "TVC:USOIL", cashTag: "WTI", futures: "TVC:USOIL", futuresTag: "CL1!" }
];

const STORAGE_MODE = "mp_mode";
const STORAGE_SIZE = "mp_size";
const STORAGE_ORDER = "mp_order";

let currentMode = localStorage.getItem(STORAGE_MODE) || "auto";
let currentSize = localStorage.getItem(STORAGE_SIZE) || "fit";
let lastResolvedIsFutures = null;
let bondsCache = null;

function isTouchDevice() {
  return window.matchMedia("(hover: none) and (pointer: coarse)").matches;
}

function getOrderedInstruments() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_ORDER) || "[]");
    if (Array.isArray(saved) && saved.length) {
      const map = new Map(DEFAULT_INSTRUMENTS.map(i => [i.id, i]));
      const ordered = saved.map(id => map.get(id)).filter(Boolean);
      const remaining = DEFAULT_INSTRUMENTS.filter(i => !saved.includes(i.id));
      return [...ordered, ...remaining];
    }
  } catch {}
  return [...DEFAULT_INSTRUMENTS];
}

function getNYTimeParts() {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map(p => [p.type, p.value]));
  const weekday = parts.weekday;
  const hour = Number(parts.hour === "24" ? 0 : parts.hour);
  const minute = Number(parts.minute);
  const totalMinutes = hour * 60 + minute;
  return { weekday, hour, minute, totalMinutes };
}

function isUSCashMarketOpen() {
  const { weekday, totalMinutes } = getNYTimeParts();
  const isWeekday = ["Mon", "Tue", "Wed", "Thu", "Fri"].includes(weekday);
  return isWeekday && totalMinutes >= 9 * 60 + 30 && totalMinutes < 16 * 60;
}

function resolveIsFutures() {
  if (currentMode === "cash") return false;
  if (currentMode === "futures") return true;
  return !isUSCashMarketOpen();
}

function updateHeaderClockAndBadge() {
  const { weekday, hour, minute } = getNYTimeParts();
  const clockEl = document.getElementById("ny-clock");
  const badgeEl = document.getElementById("market-badge");
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  clockEl.textContent = `${weekday} ${hh}:${mm} ET`;

  const isFutures = resolveIsFutures();
  if (isFutures) {
    badgeEl.textContent = currentMode === "futures" ? "Futures Mode (Manual)" : "Futures Mode (Auto)";
    badgeEl.className = "badge futures";
  } else {
    badgeEl.textContent = currentMode === "cash" ? "US Market Cash (Manual)" : "US Market Open (Cash)";
    badgeEl.className = "badge open";
  }

  if (lastResolvedIsFutures !== null && lastResolvedIsFutures !== isFutures) {
    renderCards();
  }
  lastResolvedIsFutures = isFutures;
}

function createMiniChartWidget(symbol) {
  const container = document.createElement("div");
  container.className = "tradingview-widget-container";

  const widget = document.createElement("div");
  widget.className = "tradingview-widget-container__widget";
  container.appendChild(widget);

  const script = document.createElement("script");
  script.type = "text/javascript";
  script.src = "https://s3.tradingview.com/external-embedding/embed-widget-mini-symbol-overview.js";
  script.async = true;
  script.innerHTML = JSON.stringify({
    symbol,
    width: "100%",
    height: "100%",
    locale: "en",
    dateRange: "1D",
    colorTheme: "dark",
    isTransparent: true,
    autosize: true,
    largeChartUrl: "",
    noTimeScale: false
  });
  container.appendChild(script);
  return container;
}

async function loadBondsData() {
  try {
    const res = await fetch(`./bonds.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return null;
    bondsCache = await res.json();
    return bondsCache;
  } catch {
    return bondsCache;
  }
}

function buildSparklineSvg(points, isPositive) {
  if (!Array.isArray(points) || points.length < 2) {
    return `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:#94a3b8;font-size:12px;">Αναμονή δεδομένων feed</div>`;
  }
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const w = 300;
  const h = 90;

  const coords = points.map((v, idx) => {
    const x = (idx / (points.length - 1)) * w;
    const y = h - ((v - min) / span) * (h - 14) - 7;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const stroke = isPositive ? "#10b981" : "#ef4444";
  return `
    <svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="width:100%;height:100%;display:block;">
      <polyline fill="none" stroke="${stroke}" stroke-width="2.5" points="${coords.join(" ")}" />
    </svg>
  `;
}

function createBondCardWidget(bondKey) {
  const wrap = document.createElement("div");
  wrap.style.cssText = "display:flex;flex-direction:column;justify-content:space-between;height:100%;padding:10px 12px;gap:8px;";

  const data = bondsCache && bondsCache[bondKey] ? bondsCache[bondKey] : null;
  const isRatio = bondKey === "credit_spread";
  const val = data && typeof data.value === "number"
    ? (isRatio ? data.value.toFixed(4) : `${data.value.toFixed(2)}%`)
    : "—";
  const pct = data && typeof data.change_pct === "number" ? data.change_pct : 0;
  const isPos = pct >= 0;
  const pctText = data && typeof data.value === "number" ? `${isPos ? "+" : ""}${pct.toFixed(2)}%` : "Pending";
  const color = isPos ? "#10b981" : "#ef4444";
  const subLabel = data && data.ticker ? data.ticker : "yfinance";

  wrap.innerHTML = `
    <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;">
      <div>
        <div style="font-size:20px;font-weight:700;color:#e2e8f0;">${val}</div>
        <div style="font-size:11px;color:#94a3b8;">${subLabel}</div>
      </div>
      <div style="font-size:13px;font-weight:600;color:${color};">${pctText}</div>
    </div>
    <div style="flex:1;min-height:0;">
      ${buildSparklineSvg(data ? data.points : [], isPos)}
    </div>
  `;
  return wrap;
}

function renderCards() {
  const grid = document.getElementById("grid");
  grid.innerHTML = "";
  const isFutures = resolveIsFutures();
  const list = getOrderedInstruments();
  const touch = isTouchDevice();

  list.forEach(item => {
    const symbol = isFutures ? item.futures : item.cash;
    const tag = isFutures ? item.futuresTag : item.cashTag;

    const card = document.createElement("section");
    card.className = "card";
    card.dataset.id = item.id;
    card.draggable = !touch;

    card.innerHTML = `
      <div class="card-header" title="${touch ? "" : "Σύρε για να αλλάξεις σειρά"}">
        <div class="card-title-wrap">
          <span class="card-title">${item.name}</span>
          <span class="card-tag">${tag}</span>
        </div>
        <span class="drag-handle">⋮⋮</span>
      </div>
      <div class="widget-slot"></div>
    `;

    const slot = card.querySelector(".widget-slot");
    if (item.type === "bond-json") {
      slot.appendChild(createBondCardWidget(item.bondKey));
    } else {
      slot.appendChild(createMiniChartWidget(symbol));
    }

    if (!touch) {
      attachDragEvents(card);
    }
    grid.appendChild(card);
  });
}

let draggedId = null;

function attachDragEvents(card) {
  card.addEventListener("dragstart", (e) => {
    draggedId = card.dataset.id;
    card.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
  });

  card.addEventListener("dragend", () => {
    card.classList.remove("dragging");
    document.querySelectorAll(".card").forEach(c => c.classList.remove("drag-over"));
    draggedId = null;
  });

  card.addEventListener("dragover", (e) => {
    e.preventDefault();
    if (draggedId && draggedId !== card.dataset.id) {
      card.classList.add("drag-over");
    }
  });

  card.addEventListener("dragleave", () => {
    card.classList.remove("drag-over");
  });

  card.addEventListener("drop", (e) => {
    e.preventDefault();
    card.classList.remove("drag-over");
    const targetId = card.dataset.id;
    if (!draggedId || draggedId === targetId) return;

    const list = getOrderedInstruments().map(i => i.id);
    const fromIdx = list.indexOf(draggedId);
    const toIdx = list.indexOf(targetId);
    if (fromIdx === -1 || toIdx === -1) return;

    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    localStorage.setItem(STORAGE_ORDER, JSON.stringify(list));
    renderCards();
  });
}

function initControls() {
  document.querySelectorAll("[data-mode]").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.mode === currentMode);
    btn.addEventListener("click", () => {
      currentMode = btn.dataset.mode;
      localStorage.setItem(STORAGE_MODE, currentMode);
      document.querySelectorAll("[data-mode]").forEach(b => b.classList.toggle("active", b === btn));
      updateHeaderClockAndBadge();
      renderCards();
    });
  });

  applySizeClass();
  document.querySelectorAll("[data-size]").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.size === currentSize);
    btn.addEventListener("click", () => {
      currentSize = btn.dataset.size;
      localStorage.setItem(STORAGE_SIZE, currentSize);
      applySizeClass();
      document.querySelectorAll("[data-size]").forEach(b => b.classList.toggle("active", b === btn));
    });
  });

  document.getElementById("reset-order-btn").addEventListener("click", () => {
    localStorage.removeItem(STORAGE_ORDER);
    renderCards();
  });
}

function applySizeClass() {
  document.body.classList.remove("size-fit", "size-m", "size-l");
  document.body.classList.add(`size-${currentSize}`);
}

initControls();
updateHeaderClockAndBadge();
loadBondsData().finally(() => renderCards());
setInterval(updateHeaderClockAndBadge, 15000);
setInterval(() => {
  loadBondsData().then(() => renderCards());
}, 300000);
