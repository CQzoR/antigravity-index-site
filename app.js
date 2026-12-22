const DEFAULT_INSTRUMENTS = [
  { id: "spx", name: "S&P 500", cash: "FOREXCOM:SPXUSD", cashTag: "SPX", futures: "OANDA:SPX500USD", futuresTag: "ES1!" },
  { id: "ndx", name: "Nasdaq 100", cash: "FOREXCOM:NSXUSD", cashTag: "NDX", futures: "OANDA:NAS100USD", futuresTag: "NQ1!" },
  { id: "dji", name: "Dow 30", cash: "FOREXCOM:DJI", cashTag: "DJI", futures: "OANDA:US30USD", futuresTag: "YM1!" },
  { id: "rut", name: "Russell 2000", cash: "OANDA:US2000USD", cashTag: "RUT", futures: "OANDA:US2000USD", futuresTag: "RTY1!" },
  { id: "us10y", name: "US 10Y Yield", type: "bond-json", bondKey: "us10y", cashTag: "US10Y%", futuresTag: "US10Y%" },
  { id: "eu10y", name: "EU 10Y Yield", type: "bond-json", bondKey: "eu10y", cashTag: "DE/EU10Y%", futuresTag: "DE/EU10Y%" },
  { id: "credit", name: "Credit", type: "tv-ratio", ratioSymbol: "AMEX:HYG/AMEX:IEI", bondKey: "credit_spread", cashTag: "HYG/IEI", futuresTag: "HYG/IEI" },
  { id: "vix", name: "VIX", cash: "CAPITALCOM:VIX", cashTag: "VIX", futures: "CAPITALCOM:VIX", futuresTag: "VIX" },
  { id: "dxy", name: "DXY", cash: "CAPITALCOM:DXY", cashTag: "DXY", futures: "CAPITALCOM:DXY", futuresTag: "DXY" },
  { id: "btc", name: "Bitcoin USD", cash: "BINANCE:BTCUSDT", cashTag: "BTC", futures: "BINANCE:BTCUSDT", futuresTag: "BTC" },
  { id: "gold", name: "Gold", cash: "OANDA:XAUUSD", cashTag: "XAU", futures: "OANDA:XAUUSD", futuresTag: "GC1!" },
  { id: "oil", name: "Crude Oil", cash: "TVC:USOIL", cashTag: "WTI", futures: "TVC:USOIL", futuresTag: "CL1!" }
];

const STORAGE_MODE = "mp_mode";
const STORAGE_SIZE = "mp_size";
const STORAGE_ORDER = "mp_order";
const STORAGE_EDIT = "mp_edit";

let currentMode = localStorage.getItem(STORAGE_MODE) || "auto";
let currentSize = localStorage.getItem(STORAGE_SIZE) || "fit";
let isEditMode = localStorage.getItem(STORAGE_EDIT) === "1";
let isPseudoFullscreen = false;
let lastResolvedIsFutures = null;
let bondsCache = null;

let draggedId = null;
let pointerDragState = null;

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
  let subLabel = data && data.ticker ? data.ticker : "yfinance";
  if (bondKey === "eu10y" && data && data.as_of) {
    subLabel = `${subLabel} · ${data.as_of}`;
  }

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

function refreshBondSlotsOnly() {
  document.querySelectorAll('.widget-slot[data-bond-key]').forEach(slot => {
    if (slot.dataset.fallbackActive === "1" || slot.dataset.bondKey !== "credit_spread") {
      const key = slot.dataset.bondKey;
      slot.innerHTML = "";
      slot.appendChild(createBondCardWidget(key));
    }
  });
}

function saveCurrentDomOrder() {
  const grid = document.getElementById("grid");
  if (!grid) return;
  const newOrder = [...grid.querySelectorAll(".card")].map(c => c.dataset.id);
  localStorage.setItem(STORAGE_ORDER, JSON.stringify(newOrder));
}

function swapDomCards(cardA, cardB) {
  const grid = document.getElementById("grid");
  if (!grid || !cardA || !cardB || cardA === cardB) return;

  const placeholder = document.createElement("div");
  placeholder.style.display = "none";

  grid.insertBefore(placeholder, cardA);
  grid.insertBefore(cardA, cardB);
  grid.insertBefore(cardB, placeholder);
  grid.removeChild(placeholder);

  saveCurrentDomOrder();
}

function reorderDomCards(fromId, toId) {
  const grid = document.getElementById("grid");
  if (!grid || !fromId || !toId || fromId === toId) return;

  const fromCard = grid.querySelector(`.card[data-id="${fromId}"]`);
  const toCard = grid.querySelector(`.card[data-id="${toId}"]`);
  if (!fromCard || !toCard) return;

  swapDomCards(fromCard, toCard);
}

function shiftCard(cardId, delta) {
  const grid = document.getElementById("grid");
  if (!grid) return;
  const cards = [...grid.children];
  const idx = cards.findIndex(c => c.dataset.id === cardId);
  if (idx === -1) return;
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= cards.length) return;

  swapDomCards(cards[idx], cards[nextIdx]);
}

function syncCardDragState() {
  const touch = isTouchDevice();
  document.querySelectorAll(".card").forEach(card => {
    const header = card.querySelector(".card-header");
    card.draggable = isEditMode && !touch;
    if (header) {
      header.title = isEditMode
        ? "Σύρε την κεφαλίδα ή χρησιμοποίησε τα βέλη για swap"
        : "";
    }
  });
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
    card.draggable = isEditMode && !touch;

    card.innerHTML = `
      <div class="card-header">
        <div class="card-title-wrap">
          <span class="card-title">${item.name}</span>
          <span class="card-tag">${tag}</span>
        </div>
        <div class="edit-move-btns">
          <button type="button" class="move-btn move-prev" title="Ανταλλαγή με προηγούμενη">←</button>
          <button type="button" class="move-btn move-next" title="Ανταλλαγή με επόμενη">→</button>
          <span class="drag-handle" aria-hidden="true">⋮⋮</span>
        </div>
      </div>
      <div class="widget-slot"></div>
    `;

    card.querySelector(".move-prev").addEventListener("click", (e) => {
      e.stopPropagation();
      shiftCard(item.id, -1);
    });

    card.querySelector(".move-next").addEventListener("click", (e) => {
      e.stopPropagation();
      shiftCard(item.id, 1);
    });

    const slot = card.querySelector(".widget-slot");
    if (item.type === "tv-ratio") {
      slot.dataset.bondKey = item.bondKey;
      const tvWrap = createMiniChartWidget(item.ratioSymbol);
      slot.appendChild(tvWrap);

      setTimeout(() => {
        const iframe = tvWrap.querySelector("iframe");
        const hasHeight = iframe && iframe.getBoundingClientRect().height > 40;
        if (!iframe || !hasHeight) {
          slot.dataset.fallbackActive = "1";
          slot.innerHTML = "";
          slot.appendChild(createBondCardWidget(item.bondKey));
        }
      }, 3500);
    } else if (item.type === "bond-json") {
      slot.dataset.bondKey = item.bondKey;
      slot.appendChild(createBondCardWidget(item.bondKey));
    } else {
      slot.appendChild(createMiniChartWidget(symbol));
    }

    attachDesktopDragEvents(card);
    attachHeaderPointerDrag(card);
    grid.appendChild(card);
  });

  syncCardDragState();
}

function attachDesktopDragEvents(card) {
  card.addEventListener("dragstart", (e) => {
    if (!isEditMode || isTouchDevice()) {
      e.preventDefault();
      return;
    }
    draggedId = card.dataset.id;
    card.classList.add("dragging");
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
    }
  });

  card.addEventListener("dragend", () => {
    card.classList.remove("dragging");
    document.querySelectorAll(".card").forEach(c => c.classList.remove("drag-over"));
    draggedId = null;
  });

  card.addEventListener("dragover", (e) => {
    if (!isEditMode || !draggedId) return;
    e.preventDefault();
    if (draggedId !== card.dataset.id) {
      card.classList.add("drag-over");
    }
  });

  card.addEventListener("dragleave", () => {
    card.classList.remove("drag-over");
  });

  card.addEventListener("drop", (e) => {
    if (!isEditMode) return;
    e.preventDefault();
    card.classList.remove("drag-over");
    const targetId = card.dataset.id;
    const sourceId = draggedId;
    draggedId = null;
    reorderDomCards(sourceId, targetId);
  });
}

function findCardAtPoint(x, y, excludeId) {
  const stack = document.elementsFromPoint(x, y);
  for (const el of stack) {
    const card = el.closest ? el.closest(".card") : null;
    if (card && card.dataset.id !== excludeId) {
      return card;
    }
  }
  return null;
}

function attachHeaderPointerDrag(card) {
  const header = card.querySelector(".card-header");
  if (!header) return;

  header.addEventListener("pointerdown", (e) => {
    if (!isEditMode) return;
    if (e.target.closest(".move-btn")) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;

    e.preventDefault();
    pointerDragState = {
      pointerId: e.pointerId,
      sourceId: card.dataset.id,
      targetId: null
    };
    card.classList.add("dragging");
  });

  window.addEventListener("pointermove", (e) => {
    if (!isEditMode || !pointerDragState || pointerDragState.pointerId !== e.pointerId) return;
    e.preventDefault();

    const targetCard = findCardAtPoint(e.clientX, e.clientY, pointerDragState.sourceId);
    document.querySelectorAll(".card").forEach(c => c.classList.remove("drag-over"));

    if (targetCard) {
      targetCard.classList.add("drag-over");
      pointerDragState.targetId = targetCard.dataset.id;
    } else {
      pointerDragState.targetId = null;
    }
  }, { passive: false });

  const finishPointerDrag = (e) => {
    if (!pointerDragState || pointerDragState.pointerId !== e.pointerId) return;
    const { sourceId, targetId } = pointerDragState;
    pointerDragState = null;

    document.querySelectorAll(".card").forEach(c => c.classList.remove("dragging", "drag-over"));
    if (isEditMode && targetId) {
      reorderDomCards(sourceId, targetId);
    }
  };

  window.addEventListener("pointerup", finishPointerDrag);
  window.addEventListener("pointercancel", finishPointerDrag);
}

function isNativeFullscreen() {
  return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
}

function syncFullscreenUi() {
  const active = isNativeFullscreen() || isPseudoFullscreen;
  document.documentElement.classList.toggle("is-fullscreen", active);
  document.body.classList.toggle("is-fullscreen", active);
  const btn = document.getElementById("fullscreen-btn");
  if (btn) {
    btn.setAttribute("aria-pressed", String(active));
    btn.textContent = active ? "✕" : "⛶";
  }
}

async function toggleFullscreen() {
  if (isNativeFullscreen()) {
    try {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    } catch {}
    isPseudoFullscreen = false;
    syncFullscreenUi();
    return;
  }

  if (isPseudoFullscreen) {
    isPseudoFullscreen = false;
    syncFullscreenUi();
    return;
  }

  const target = document.documentElement;
  const req = target.requestFullscreen || target.webkitRequestFullscreen;
  if (req) {
    try {
      await req.call(target);
      isPseudoFullscreen = false;
      syncFullscreenUi();
      return;
    } catch {}
  }

  isPseudoFullscreen = true;
  syncFullscreenUi();
}

function applyEditModeClass() {
  document.body.classList.toggle("edit-mode", isEditMode);
  const btn = document.getElementById("edit-mode-btn");
  if (btn) {
    btn.setAttribute("aria-pressed", String(isEditMode));
    btn.textContent = isEditMode ? "Done" : "Edit";
  }
  syncCardDragState();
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

  const editBtn = document.getElementById("edit-mode-btn");
  if (editBtn) {
    editBtn.addEventListener("click", () => {
      isEditMode = !isEditMode;
      localStorage.setItem(STORAGE_EDIT, isEditMode ? "1" : "0");
      applyEditModeClass();
    });
  }

  const fsBtn = document.getElementById("fullscreen-btn");
  if (fsBtn) {
    fsBtn.addEventListener("click", toggleFullscreen);
  }
  document.addEventListener("fullscreenchange", syncFullscreenUi);
  document.addEventListener("webkitfullscreenchange", syncFullscreenUi);

  applyEditModeClass();
  syncFullscreenUi();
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
  loadBondsData().then(() => refreshBondSlotsOnly());
}, 300000);
