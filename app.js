const DEFAULT_INSTRUMENTS = [
  { id: "spx", name: "S&P 500", cash: "FOREXCOM:SPXUSD", cashTag: "SPX", futures: "OANDA:SPX500USD", futuresTag: "ES1!" },
  { id: "ndx", name: "Nasdaq 100", cash: "FOREXCOM:NSXUSD", cashTag: "NDX", futures: "OANDA:NAS100USD", futuresTag: "NQ1!" },
  { id: "dji", name: "Dow 30", cash: "FOREXCOM:DJI", cashTag: "DJI", futures: "OANDA:US30USD", futuresTag: "YM1!" },
  { id: "rut", name: "Russell 2000", cash: "OANDA:US2000USD", cashTag: "RUT", futures: "OANDA:US2000USD", futuresTag: "RTY1!" },
  { id: "us10y", name: "US 10Y Bond", cash: "NASDAQ:IEF", cashTag: "IEF", futures: "NASDAQ:IEF", futuresTag: "IEF" },
  { id: "eu10y", name: "EU 10Y Bond", cash: "TRADEGATE:EUNH", cashTag: "EUNH", futures: "TRADEGATE:EUNH", futuresTag: "EUNH" },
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

function renderCards() {
  const grid = document.getElementById("grid");
  grid.innerHTML = "";
  const isFutures = resolveIsFutures();
  const list = getOrderedInstruments();

  list.forEach(item => {
    const symbol = isFutures ? item.futures : item.cash;
    const tag = isFutures ? item.futuresTag : item.cashTag;

    const card = document.createElement("section");
    card.className = "card";
    card.dataset.id = item.id;
    card.draggable = true;

    card.innerHTML = `
      <div class="card-header" title="Σύρε για να αλλάξεις σειρά">
        <div class="card-title-wrap">
          <span class="card-title">${item.name}</span>
          <span class="card-tag">${tag}</span>
        </div>
        <span class="drag-handle">⋮⋮</span>
      </div>
      <div class="widget-slot"></div>
    `;

    const slot = card.querySelector(".widget-slot");
    slot.appendChild(createMiniChartWidget(symbol));
    attachDragEvents(card);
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

  document.body.className = `size-${currentSize}`;
  document.querySelectorAll("[data-size]").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.size === currentSize);
    btn.addEventListener("click", () => {
      currentSize = btn.dataset.size;
      localStorage.setItem(STORAGE_SIZE, currentSize);
      document.body.className = `size-${currentSize}`;
      document.querySelectorAll("[data-size]").forEach(b => b.classList.toggle("active", b === btn));
    });
  });

  document.getElementById("reset-order-btn").addEventListener("click", () => {
    localStorage.removeItem(STORAGE_ORDER);
    renderCards();
  });
}

initControls();
updateHeaderClockAndBadge();
renderCards();
setInterval(updateHeaderClockAndBadge, 15000);
