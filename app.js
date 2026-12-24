// futures = τι δείχνει η κάρτα όσο είναι κλειστή η Αμερική. Είναι CFD ή spot: το TradingView δεν
// δίνει κανονικά futures (ES1!, GC1!) σε άλλα site, γι' αυτό δεν τα γράφουν ούτε οι ετικέτες.
const DEFAULT_INSTRUMENTS = [
  { id: "spx", name: "S&P 500", cash: "FOREXCOM:SPXUSD", cashTag: "SPX", futures: "OANDA:SPX500USD", futuresTag: "CFD" },
  { id: "ndx", name: "Nasdaq 100", cash: "FOREXCOM:NSXUSD", cashTag: "NDX", futures: "OANDA:NAS100USD", futuresTag: "CFD" },
  { id: "dji", name: "Dow 30", cash: "FOREXCOM:DJI", cashTag: "DJI", futures: "OANDA:US30USD", futuresTag: "CFD" },
  { id: "rut", name: "Russell 2000", cash: "OANDA:US2000USD", cashTag: "RUT", futures: "OANDA:US2000USD", futuresTag: "CFD" },
  { id: "us10y", name: "US 10Y Yield", type: "bond-json", bondKey: "us10y", cashTag: "US10Y", futuresTag: "US10Y" },
  { id: "eu10y", name: "Germany 10Y Yield", type: "bond-json", bondKey: "de10y", cashTag: "DE10Y", futuresTag: "DE10Y" },
  { id: "credit", name: "Credit", type: "credit" },
  { id: "vix", name: "VIX", type: "bond-json", bondKey: "vix", cashTag: "VIX", futuresTag: "VIX" },
  { id: "dxy", name: "DXY", cash: "CAPITALCOM:DXY", cashTag: "DXY", futures: "CAPITALCOM:DXY", futuresTag: "DXY" },
  { id: "btc", name: "Bitcoin USD", cash: "BINANCE:BTCUSDT", cashTag: "BTC", futures: "BINANCE:BTCUSDT", futuresTag: "BTC" },
  { id: "gold", name: "Gold", cash: "OANDA:XAUUSD", cashTag: "XAU", futures: "OANDA:XAUUSD", futuresTag: "XAU" },
  { id: "oil", name: "Crude Oil", cash: "TVC:USOIL", cashTag: "WTI", futures: "TVC:USOIL", futuresTag: "WTI" }
];

const STORAGE_SIZE = "mp_size";
const STORAGE_RANGE = "mp_range";
const STORAGE_ORDER = "mp_order";
const STORAGE_EDIT = "mp_edit";
const STORAGE_SYMBOLS = "mp_symbols";

// Σύμβολο TradingView, με ή χωρίς χρηματιστήριο: AAPL, NASDAQ:AAPL, BRK.B
const SYMBOL_PATTERN = /^([A-Z0-9_]+:)?[A-Z0-9._!&-]{1,30}$/;

let currentSize = localStorage.getItem(STORAGE_SIZE) || "fit";
let currentRange = localStorage.getItem(STORAGE_RANGE) || "1D";
let isEditMode = localStorage.getItem(STORAGE_EDIT) === "1";
let isPseudoFullscreen = false;
let lastResolvedIsFutures = null;
let bondsCache = null;
let rangeRenderTimer = null;

let draggedId = null;
let pointerDragState = null;

function isTouchDevice() {
  return window.matchMedia("(hover: none) and (pointer: coarse)").matches;
}

// Καταλήξεις της Yahoo (CSH2.PA) → χρηματιστήριο στο TradingView (EURONEXT:CSH2).
// Τα γερμανικά πάνε στο Tradegate, γιατί το Xetra δεν έχει γράφημα κάτω από 3M.
const YAHOO_EXCHANGES = {
  PA: "EURONEXT", AS: "EURONEXT", BR: "EURONEXT", LS: "EURONEXT", DE: "TRADEGATE", MI: "MIL", SW: "SIX",
  MC: "BME", AT: "ATHEX", ST: "OMXSTO", CO: "OMXCOP", HE: "OMXHEX", VI: "VIE", L: "LSE"
};

function normalizeSymbol(text) {
  const symbol = text.replace(/\s+/g, "").toUpperCase();
  const [, ticker, suffix] = symbol.match(/^([A-Z0-9-]+)\.([A-Z]{1,2})$/) || [];
  const exchange = suffix && YAHOO_EXCHANGES[suffix];
  return exchange ? `${exchange}:${ticker.replace(/-/g, "_")}` : symbol;
}

function plainText(text) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().trim();
}

// Πρώτα όσα έχουν ακριβώς αυτό το τίκερ, μετά όσα αρχίζουν έτσι, μετά όσα το περιέχουν.
function findSymbols(text) {
  const query = plainText(text);
  if (!query) return [];
  const rank = ([symbol, name]) => {
    const ticker = symbol.split(":")[1];
    const title = plainText(name);
    if (ticker === query) return 0;
    if (ticker.startsWith(query) || title.startsWith(query)) return 1;
    return title.includes(query) || symbol.includes(query) ? 2 : 3;
  };
  return SYMBOL_LIST.map(entry => [rank(entry), entry])
    .filter(([r]) => r < 3)
    .sort((a, b) => a[0] - b[0])
    .map(([, entry]) => entry);
}

const MARKETS = [["TRADEGATE", "Γερμανία"], ["EURONEXT", "Euronext"], ["ATHEX", "Αθήνα"]];

function findByTicker(ticker) {
  return SYMBOL_LIST.filter(([symbol]) => symbol.split(":")[1] === ticker);
}

// Σκέτο τίκερ εκτός λίστας μπορεί να είναι άλλο προϊόν σε κάθε χρηματιστήριο (JEDI: ευρωπαϊκό
// και αμερικανικό ETF), γι' αυτό επιλέγεται ευρωπαϊκή αγορά αντί να μαντεύει το TradingView.
// Για αμερικανική μετοχή εκτός λίστας χρειάζεται και το χρηματιστήριο: NASDAQ:SOFI.
function findMarkets(text) {
  const ticker = plainText(text);
  if (!/^[A-Z0-9]{1,5}$/.test(ticker) || findByTicker(ticker).length) return [];
  return MARKETS.map(([exchange, label]) => [`${exchange}:${ticker}`, label]);
}

// Οι αλλαγές μένουν στον browser όποιου τις κάνει: { cardId: { symbol, name } }.
// Οι κάρτες που πρόσθεσε έχουν id "extra-…", οι αρχικές που έβγαλε έχουν { removed: true }.
function loadCustomSymbols() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_SYMBOLS) || "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

function saveCustomSymbol(id, custom) {
  const all = loadCustomSymbols();
  if (custom) all[id] = custom;
  else delete all[id];
  localStorage.setItem(STORAGE_SYMBOLS, JSON.stringify(all));
}

function applyCustomSymbol(item, custom) {
  if (!custom || !SYMBOL_PATTERN.test(custom.symbol)) return item;
  const [ticker, exchange = ""] = custom.symbol.split(":").reverse();
  const tag = custom.name ? ticker : exchange;
  return {
    id: item.id,
    name: custom.name || ticker,
    cash: custom.symbol,
    cashTag: tag,
    futures: custom.symbol,
    futuresTag: tag
  };
}

function isExtraCard(id) {
  return id.startsWith("extra-");
}

function getInstruments() {
  const custom = loadCustomSymbols();
  const extras = Object.keys(custom).filter(isExtraCard).map(id => applyCustomSymbol({ id }, custom[id]));
  return DEFAULT_INSTRUMENTS
    .filter(item => !(custom[item.id] && custom[item.id].removed))
    .map(item => applyCustomSymbol(item, custom[item.id]))
    .concat(extras.filter(item => item.cash));
}

function getRemovedInstruments() {
  const custom = loadCustomSymbols();
  return DEFAULT_INSTRUMENTS.filter(item => custom[item.id] && custom[item.id].removed);
}

function getOrderedInstruments() {
  const instruments = getInstruments();
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_ORDER) || "[]");
    if (Array.isArray(saved) && saved.length) {
      const map = new Map(instruments.map(i => [i.id, i]));
      const ordered = saved.map(id => map.get(id)).filter(Boolean);
      const remaining = instruments.filter(i => !saved.includes(i.id));
      return [...ordered, ...remaining];
    }
  } catch {}
  return instruments;
}

function getNYTimeParts() {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map(p => [p.type, p.value]));
  const weekday = parts.weekday;
  const hour = Number(parts.hour === "24" ? 0 : parts.hour);
  const minute = Number(parts.minute);
  const totalMinutes = hour * 60 + minute;
  const date = [Number(parts.year), Number(parts.month), Number(parts.day)];
  return { weekday, hour, minute, totalMinutes, date };
}

// Αργίες του χρηματιστηρίου της Νέας Υόρκης, με υπολογισμό ώστε να ισχύουν για κάθε χρονιά.
function getUSHolidays(year) {
  const day = (month, date) => new Date(Date.UTC(year, month - 1, date));
  // Η n-οστή Δευτέρα/Πέμπτη του μήνα (0 = Κυριακή), ή η τελευταία με n = -1.
  const nth = (month, weekday, n) => {
    if (n < 0) {
      const end = day(month + 1, 0);
      return day(month, end.getUTCDate() - ((end.getUTCDay() - weekday + 7) % 7));
    }
    return day(month, 1 + ((weekday - day(month, 1).getUTCDay() + 7) % 7) + (n - 1) * 7);
  };
  // Αν πέφτει Σάββατο μεταφέρεται στην Παρασκευή, αν πέφτει Κυριακή στη Δευτέρα.
  const observed = (month, date) => {
    const shift = { 6: -1, 0: 1 }[day(month, date).getUTCDay()] || 0;
    return day(month, date + shift);
  };
  // Καθολικό Πάσχα (Meeus/Jones/Butcher)· η Μεγάλη Παρασκευή είναι δύο μέρες πριν.
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const easter = h + l - 7 * m + 114;

  return [
    // Η Πρωτοχρονιά που πέφτει Σάββατο δεν μεταφέρεται.
    day(1, 1).getUTCDay() === 6 ? day(1, 1) : observed(1, 1),
    nth(1, 1, 3), // Martin Luther King
    nth(2, 1, 3), // Presidents' Day
    day(Math.floor(easter / 31), (easter % 31) + 1 - 2), // Μεγάλη Παρασκευή
    nth(5, 1, -1), // Memorial Day
    observed(6, 19),
    observed(7, 4),
    nth(9, 1, 1), // Labor Day
    nth(11, 4, 4), // Thanksgiving
    observed(12, 25)
  ].map(d => d.getTime());
}

// Ώρα κλεισίματος σε λεπτά Νέας Υόρκης: 16:00, 13:00 στις μισές μέρες, 0 αν είναι κλειστά.
function getUSCloseMinutes([year, month, date]) {
  const today = new Date(Date.UTC(year, month - 1, date));
  const holidays = getUSHolidays(year);
  if ([0, 6].includes(today.getUTCDay()) || holidays.includes(today.getTime())) return 0;

  const dayAfterThanksgiving = holidays[8] + 24 * 60 * 60 * 1000;
  const isHalfDay =
    (month === 7 && date === 3) || (month === 12 && date === 24) || today.getTime() === dayAfterThanksgiving;
  return (isHalfDay ? 13 : 16) * 60;
}

function isUSCashMarketOpen() {
  const { totalMinutes, date } = getNYTimeParts();
  return totalMinutes >= 9 * 60 + 30 && totalMinutes < getUSCloseMinutes(date);
}

function resolveIsFutures() {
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
    badgeEl.textContent = "US Market Closed (CFD)";
    badgeEl.className = "badge futures";
  } else {
    badgeEl.textContent = "US Market Open (Cash)";
    badgeEl.className = "badge open";
  }

  if (lastResolvedIsFutures !== null && lastResolvedIsFutures !== isFutures) {
    renderCards();
  }
  lastResolvedIsFutures = isFutures;
}

const TV_MINI_CHART_SRC = "https://widgets.tradingview-widget.com/w/en/tv-mini-chart.js";
let tvMiniChartFailed = false;

function loadTvMiniChart() {
  const script = document.createElement("script");
  script.type = "module";
  script.src = TV_MINI_CHART_SRC;
  // Αν δεν φορτώσει, οι κάρτες γυρίζουν στο παλιό widget (χωρίς γραμμή ανοίγματος).
  script.onerror = () => {
    tvMiniChartFailed = true;
    renderCards();
  };
  document.head.appendChild(script);
}

// Το στιλ Baseline χωρίζει το γράφημα στην πρώτη τιμή του διαστήματος, δηλαδή στο
// άνοιγμα της ημέρας στο 1D: πράσινο από πάνω, κόκκινο από κάτω.
function createMiniChartWidget(symbol, dateRange = currentRange) {
  if (tvMiniChartFailed) return createIframeChartWidget(symbol, dateRange);
  const chart = document.createElement("tv-mini-chart");
  chart.className = "tv-mini";
  chart.setAttribute("symbol", symbol);
  chart.setAttribute("time-frame", dateRange);
  chart.setAttribute("line-chart-type", "Baseline");
  chart.setAttribute("theme", "dark");
  chart.toggleAttribute("transparent", true);
  chart.toggleAttribute("show-time-scale", true);
  return chart;
}

function embedTradingView(name, config) {
  const container = document.createElement("div");
  container.className = "tradingview-widget-container";

  const widget = document.createElement("div");
  widget.className = "tradingview-widget-container__widget";
  container.appendChild(widget);

  const script = document.createElement("script");
  script.type = "text/javascript";
  script.src = `https://s3.tradingview.com/external-embedding/embed-widget-${name}.js`;
  script.async = true;
  script.innerHTML = JSON.stringify({
    width: "100%",
    height: "100%",
    locale: "en",
    colorTheme: "dark",
    isTransparent: true,
    autosize: true,
    noTimeScale: false,
    ...config
  });
  container.appendChild(script);
  return container;
}

function createIframeChartWidget(symbol, dateRange) {
  return embedTradingView("mini-symbol-overview", { symbol, dateRange, largeChartUrl: "" });
}

// Το tv-mini-chart δείχνει πάντα τη σημερινή μεταβολή, όποιο διάστημα κι αν έχει το γράφημα.
// Αυτό το widget δείχνει τη μεταβολή όλου του διαστήματος, γι' αυτό το 1D μένει στο πρώτο.
const PERIOD_INTERVALS = { "5D": "5d|5", "1M": "1m|30", "3M": "3m|1D", "12M": "12m|1D" };

function createPeriodChartWidget(symbol, dateRange, isSpread) {
  // Τα στοιχεία του FRED βγαίνουν το πολύ μία φορά τη μέρα: με μικρότερο βήμα το γράφημα μένει άδειο.
  const interval = symbol.startsWith("FRED:")
    ? PERIOD_INTERVALS[dateRange].replace(/\|.*/, "|1D")
    : PERIOD_INTERVALS[dateRange];
  const container = embedTradingView("symbol-overview", {
    symbols: [[symbol, `${symbol}|${dateRange}`]],
    dateRanges: [interval],
    chartType: "area",
    changeMode: isSpread ? "price-only" : "percent-only",
    hideSymbolLogo: isSpread,
    scalePosition: "no",
    gridLineColor: "rgba(0, 0, 0, 0)",
    fontSize: "10",
    headerFontSize: "small",
    lineWidth: 2,
    hideDateRanges: true,
    hideMarketStatus: true
  });
  container.classList.add("tv-period");
  // Στο credit spread πάνω = risk off = κόκκινο, κάτω = risk on = πράσινο.
  container.classList.toggle("up-is-bad", isSpread);
  return container;
}

function createTvWidget({ symbol, dateRange, isSpread = false }) {
  return PERIOD_INTERVALS[dateRange]
    ? createPeriodChartWidget(symbol, dateRange, isSpread)
    : createMiniChartWidget(symbol, dateRange);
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

// Επιλέγει τη σειρά του ενεργού timeframe. Αν δεν υπάρχει (π.χ. η Bundesbank δίνει
// μόνο ημερήσιες τιμές, άρα όχι 1D), πέφτει στην αμέσως μεγαλύτερη διαθέσιμη.
function pickBondSeries(data) {
  const series = (data && data.series) || {};
  const order = ["1D", "5D", "1M", "3M", "12M"];
  const start = Math.max(order.indexOf(currentRange), 0);
  const range = order.slice(start).find(r => Array.isArray(series[r]) && series[r].length >= 2);
  return range ? { range, points: series[range] } : { range: currentRange, points: [] };
}

function formatBondTime(epochSec, range) {
  const d = new Date(epochSec * 1000);
  return range === "1D"
    ? d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

// Το feed γράφει "YYYY-MM-DD HH:MM UTC". Το δείχνουμε στην ώρα της συσκευής, όπως ο άξονας.
function formatAsOf(asOf) {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC$/.exec(asOf);
  if (!m) return asOf;
  const d = new Date(`${m[1]}T${m[2]}:00Z`);
  const day = d.toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit" });
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return `${day} ${time}`;
}

const UP_COLOR = "#22ab94";
const DOWN_COLOR = "#f7525f";

// Επίπεδο της διακεκομμένης. Στο 1D είναι το προηγούμενο κλείσιμο, από όπου βγαίνει
// και το +/- της κάρτας. Στα μεγαλύτερα διαστήματα είναι η αρχή του γραφήματος.
function bondReference(data, range, points, kind) {
  if (range === "1D" && kind === "index" && typeof data.prev_close === "number") return data.prev_close;
  if (range === "1D" && typeof data.change_bp === "number") {
    if (kind === "spread") return 0;
    if (typeof data.value === "number") return data.value - data.change_bp / 100;
  }
  return points[0][1];
}

const PERIOD_LABELS = { "5D": "5D", "1M": "1M", "3M": "3M", "12M": "1Y" };

// Οι κάρτες με δικά μας δεδομένα: αποδόσεις και spread μετριούνται σε bp, οι δείκτες σε %.
const BOND_KINDS = { credit_spread: "spread", vix: "index" };

// Στο 1D η μεταβολή από το προηγούμενο κλείσιμο, αλλιώς από την αρχή του γραφήματος.
function bondChange(data, range, points, kind) {
  if (range !== "1D" && points.length >= 2) {
    const first = points[0][1];
    const last = points[points.length - 1][1];
    if (kind === "index") return (last / first - 1) * 100;
    return kind === "spread" ? last - first : (last - first) * 100;
  }
  const daily = data && (kind === "index" ? data.change_pct : data.change_bp);
  return typeof daily === "number" ? daily : null;
}

function formatBondChange(change, kind) {
  return `${change >= 0 ? "+" : ""}${kind === "index" ? `${change.toFixed(2)}%` : `${change.toFixed(1)} bp`}`;
}

function buildYieldChart(points, range, ref, id, isSpread) {
  const [above, below] = isSpread ? [DOWN_COLOR, UP_COLOR] : [UP_COLOR, DOWN_COLOR];
  const values = points.map(p => p[1]);
  const min = Math.min(...values, ref);
  const span = Math.max(...values, ref) - min || 1;
  const w = 300;
  const h = 100;
  const toY = v => h - 4 - ((v - min) / span) * (h - 8);
  const refY = toY(ref).toFixed(1);
  const split = refY / h;
  const coords = values
    .map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${toY(v).toFixed(1)}`)
    .join(" ");
  const labels = [0, 0.5, 1]
    .map(f => points[Math.round(f * (points.length - 1))][0])
    .map(t => `<span>${formatBondTime(t, range)}</span>`)
    .join("");

  return `
    <svg class="bond-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
      <defs>
        <linearGradient id="line-${id}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${h}">
          <stop offset="${split}" stop-color="${above}" />
          <stop offset="${split}" stop-color="${below}" />
        </linearGradient>
        <linearGradient id="fill-${id}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${h}">
          <stop offset="0" stop-color="${above}" stop-opacity="0.28" />
          <stop offset="${split}" stop-color="${above}" stop-opacity="0.05" />
          <stop offset="${split}" stop-color="${below}" stop-opacity="0.05" />
          <stop offset="1" stop-color="${below}" stop-opacity="0.28" />
        </linearGradient>
      </defs>
      <polygon fill="url(#fill-${id})" points="0,${refY} ${coords} ${w},${refY}" />
      <line class="bond-ref" x1="0" y1="${refY}" x2="${w}" y2="${refY}" vector-effect="non-scaling-stroke" />
      <polyline fill="none" stroke="url(#line-${id})" stroke-width="2" vector-effect="non-scaling-stroke" points="${coords}" />
    </svg>
    <div class="bond-axis">${labels}</div>
  `;
}

// Σύμβολο δίπλα στο όνομα, όπως στις κάρτες του TradingView.
const BOND_ICONS = {
  vix: `<svg class="bond-icon" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="12" fill="#2e9e3f" />
      <polyline points="4.5,13 8,13 10.2,7 13.6,17.5 15.8,13 19.5,13" fill="none" stroke="#fff"
        stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
    </svg>`
};

function createBondCardWidget(bondKey) {
  const wrap = document.createElement("div");
  wrap.className = "bond-card";

  const kind = BOND_KINDS[bondKey] || "yield";
  const data = (bondsCache && bondsCache[bondKey]) || null;
  const hasValue = Boolean(data) && typeof data.value === "number";
  const { range, points } = pickBondSeries(data);
  const change = bondChange(data, range, points, kind);
  // Στο credit spread πάνω = risk off = κόκκινο, κάτω = risk on = πράσινο.
  const isBad = change !== null && (kind === "spread" ? change > 0 : change < 0);
  const color = isBad ? DOWN_COLOR : UP_COLOR;
  const rangeNote = points.length && range !== currentRange ? ` · chart ${range === "12M" ? "1Y" : range}` : "";
  const chart = points.length >= 2
    ? buildYieldChart(points, range, bondReference(data, range, points, kind), bondKey, kind === "spread")
    : `<div class="bond-empty">Αναμονή δεδομένων feed</div>`;

  const value = !hasValue ? "—" : kind === "index" ? data.value.toFixed(2) : `${data.value.toFixed(3)}%`;

  wrap.innerHTML = `
    <div class="bond-source">${BOND_ICONS[bondKey] || ""}${data ? data.label || data.ticker : "—"}</div>
    <div class="bond-quote">
      ${kind === "spread" ? "" : `<span class="bond-value">${value}</span>`}
      <span style="color:${color}">${change === null ? "" : formatBondChange(change, kind)}</span>
      ${change !== null && PERIOD_LABELS[range] ? `<span class="bond-period">${PERIOD_LABELS[range]}</span>` : ""}
    </div>
    <div class="bond-asof">${data && data.as_of ? `as of ${formatAsOf(data.as_of)}${data.note ? ` · ${data.note}` : ""}${rangeNote}` : ""}</div>
    <div class="bond-chart">${chart}</div>
  `;
  return wrap;
}

// Τι δείχνει κάθε κάρτα αυτή τη στιγμή: δικά μας δεδομένα ή widget του TradingView.
function resolveCardSource(item, isFutures) {
  if (item.type === "bond-json") {
    return { bondKey: item.bondKey, tag: isFutures ? item.futuresTag : item.cashTag };
  }
  if (item.type === "credit") {
    if (["1M", "3M", "12M"].includes(currentRange)) {
      // Επίσημο ICE BofA US HY OAS (ημερήσιο).
      return { symbol: "FRED:BAMLH0A0HYM2", dateRange: currentRange, tag: "Spread % · ↑ risk off", isSpread: true };
    }
    // Το επίσημο δεν έχει τιμές μέσα στη μέρα, άρα στα 1D/5D δείχνουμε τη δική μας εκτίμηση.
    return { bondKey: "credit_spread", tag: "Spread bp · ↑ risk off" };
  }
  return isFutures
    ? { symbol: item.futures, dateRange: currentRange, tag: item.futuresTag }
    : { symbol: item.cash, dateRange: currentRange, tag: item.cashTag };
}

function fillCard(card, source) {
  const slot = card.querySelector(".widget-slot");
  card.querySelector(".card-tag").textContent = source.tag;
  slot.dataset.source = source.bondKey || source.symbol;
  slot.innerHTML = "";
  slot.appendChild(source.bondKey
    ? createBondCardWidget(source.bondKey)
    : createTvWidget(source));
}

function refreshBondSlotsOnly() {
  const isFutures = resolveIsFutures();
  getInstruments().filter(item => item.type).forEach(item => {
    const card = document.querySelector(`.card[data-id="${item.id}"]`);
    if (!card) return;
    const source = resolveCardSource(item, isFutures);
    // Ένα widget του TradingView ανανεώνεται μόνο του, δεν το ξαναφορτώνουμε.
    const unchanged = card.querySelector(".widget-slot").dataset.source === source.symbol;
    if (source.bondKey || !unchanged) fillCard(card, source);
  });
}

function showInstrument(card, item, isFutures = resolveIsFutures()) {
  card.querySelector(".card-title").textContent = item.name;
  fillCard(card, resolveCardSource(item, isFutures));
}

function closeSymbolForm(card) {
  const form = card.querySelector(".symbol-form");
  if (form) form.remove();
  // Νέα κάρτα που δεν πήρε τίκερ δεν μένει άδεια.
  if (card.dataset.unsaved) card.remove();
  syncCardDragState();
}

function toggleSymbolForm(card) {
  if (card.querySelector(".symbol-form")) {
    closeSymbolForm(card);
    return;
  }
  const id = card.dataset.id;
  const current = loadCustomSymbols()[id] || {};
  const form = document.createElement("form");
  form.className = "symbol-form";
  form.noValidate = true;
  form.innerHTML = `
    <input name="symbol" placeholder="Τίκερ, π.χ. AAPL" aria-label="Τίκερ" autocomplete="off" autocapitalize="characters" spellcheck="false" />
    <div class="symbol-matches"></div>
    <input name="label" placeholder="Όνομα (προαιρετικό)" aria-label="Όνομα" maxlength="24" autocomplete="off" />
    <div class="symbol-form-error" role="alert"></div>
    <div class="symbol-form-actions">
      <button type="submit" class="primary">OK</button>
      ${isExtraCard(id) ? "" : `<button type="button" data-act="reset">Αρχικό</button>`}
      <button type="button" data-act="cancel">Άκυρο</button>
    </div>
  `;
  form.elements.symbol.value = current.symbol || "";
  form.elements.label.value = current.name || "";

  const apply = (custom) => {
    saveCustomSymbol(id, custom);
    delete card.dataset.unsaved;
    closeSymbolForm(card);
    showInstrument(card, getInstruments().find(i => i.id === id));
  };

  const matches = form.querySelector(".symbol-matches");
  const createOption = (name, code, onPick) => {
    const option = document.createElement("button");
    const small = document.createElement("small");
    option.type = "button";
    option.textContent = name;
    small.textContent = code;
    option.appendChild(small);
    option.addEventListener("click", onPick);
    return option;
  };
  const showMatches = () => {
    const text = form.elements.symbol.value;
    // Σε νέα κάρτα, πριν γράψει κάτι, προτείνονται όσες αρχικές έχει βγάλει.
    const options = card.dataset.unsaved && !text
      ? getRemovedInstruments().map(item => createOption(item.name, "επαναφορά", () => {
        saveCustomSymbol(item.id, null);
        renderCards();
      }))
      : findSymbols(text).slice(0, 8).map(([symbol, name]) =>
        createOption(name, symbol.split(":")[1], () => apply({ symbol, name })));
    const markets = findMarkets(text).map(([symbol, label]) =>
      createOption(symbol.split(":")[1], label, () => apply({ symbol, name: "" })));
    matches.replaceChildren(...options, ...markets);
  };
  form.elements.symbol.addEventListener("input", () => {
    // Το παλιό όνομα δεν ταιριάζει στο νέο τίκερ.
    if (form.elements.label.value === current.name) form.elements.label.value = "";
    form.querySelector(".symbol-form-error").textContent = "";
    showMatches();
  });
  if (card.dataset.unsaved) showMatches();

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const typed = form.elements.symbol.value.trim().toUpperCase();
    const known = findByTicker(typed);
    if (known.length === 1) {
      apply({ symbol: known[0][0], name: form.elements.label.value.trim() || known[0][1] });
      return;
    }
    if (known.length || findMarkets(typed).length) {
      form.querySelector(".symbol-form-error").textContent = "Διάλεξε από τη λίστα";
      return;
    }
    const symbol = normalizeSymbol(form.elements.symbol.value);
    if (!SYMBOL_PATTERN.test(symbol)) {
      form.querySelector(".symbol-form-error").textContent = "Γράψε π.χ. AAPL ή NASDAQ:AAPL";
      form.elements.symbol.focus();
      return;
    }
    apply({ symbol, name: form.elements.label.value.trim() });
  });
  const resetBtn = form.querySelector('[data-act="reset"]');
  if (resetBtn) resetBtn.addEventListener("click", () => apply(null));
  form.querySelector('[data-act="cancel"]').addEventListener("click", () => closeSymbolForm(card));
  form.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeSymbolForm(card);
  });

  card.querySelector(".widget-slot").before(form);
  syncCardDragState();
  form.elements.symbol.focus();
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
    card.draggable = isEditMode && !touch && !card.querySelector(".symbol-form");
    if (header) {
      header.title = isEditMode
        ? "Σύρε την κεφαλίδα ή χρησιμοποίησε τα βέλη για swap"
        : "";
    }
  });
}

function createCard(item, isFutures) {
  const card = document.createElement("section");
  card.className = "card";
  card.dataset.id = item.id;

  card.innerHTML = `
    <div class="card-header">
      <div class="card-title-wrap">
        <span class="card-title"></span>
        <button type="button" class="move-btn edit-symbol" title="Αλλαγή τίκερ" aria-label="Αλλαγή τίκερ">✎</button>
        <span class="card-tag"></span>
      </div>
      <div class="edit-move-btns">
        <button type="button" class="move-btn move-prev" title="Ανταλλαγή με προηγούμενη">←</button>
        <button type="button" class="move-btn move-next" title="Ανταλλαγή με επόμενη">→</button>
        <button type="button" class="move-btn remove-card" title="Αφαίρεση κάρτας">✕</button>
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

  // Στο Edit ανοίγει και με πάτημα πάνω στο όνομα, όχι μόνο στο μολύβι.
  card.querySelector(".card-title-wrap").addEventListener("click", (e) => {
    if (!isEditMode) return;
    e.stopPropagation();
    toggleSymbolForm(card);
  });

  confirmByClick(card.querySelector(".remove-card"), () => removeCard(card));

  if (item.type || item.cash) showInstrument(card, item, isFutures);
  else card.querySelector(".card-title").textContent = item.name;

  attachDesktopDragEvents(card);
  attachHeaderPointerDrag(card);
  return card;
}

function renderCards() {
  const grid = document.getElementById("grid");
  const isFutures = resolveIsFutures();
  stopAsking();
  grid.replaceChildren(...getOrderedInstruments().map(item => createCard(item, isFutures)));
  syncCardDragState();
}

function addCard() {
  const grid = document.getElementById("grid");
  let card = grid.querySelector(".card[data-unsaved]");
  if (!card) {
    card = createCard({ id: `extra-${Date.now()}`, name: "Νέα κάρτα" }, false);
    card.dataset.unsaved = "1";
    grid.appendChild(card);
    toggleSymbolForm(card);
  }
  card.scrollIntoView({ block: "center" });
  card.querySelector("[name=symbol]").focus({ preventScroll: true });
}

function removeCard(card) {
  const id = card.dataset.id;
  saveCustomSymbol(id, isExtraCard(id) ? null : { removed: true });
  card.remove();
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
  stopAsking();
  if (!isEditMode) document.querySelectorAll(".symbol-form").forEach(form => closeSymbolForm(form.closest(".card")));
  syncCardDragState();
}

// Το πρώτο πάτημα ρωτάει «Σίγουρα;», το δεύτερο κάνει την ενέργεια.
let askingBtn = null;
let askingTimer = null;

function stopAsking() {
  clearTimeout(askingTimer);
  if (!askingBtn) return;
  askingBtn.classList.remove("asking");
  askingBtn.textContent = askingBtn.dataset.label;
  askingBtn = null;
}

function confirmByClick(btn, action) {
  btn.dataset.label = btn.textContent;
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const sure = askingBtn === btn;
    stopAsking();
    if (sure) {
      action();
      return;
    }
    askingBtn = btn;
    btn.classList.add("asking");
    btn.textContent = "Σίγουρα;";
    askingTimer = setTimeout(stopAsking, 4000);
  });
}

function resetCards() {
  localStorage.removeItem(STORAGE_SYMBOLS);
  localStorage.removeItem(STORAGE_ORDER);
  renderCards();
}

function initControls() {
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

  const rangeSelect = document.getElementById("range-select");
  if (rangeSelect) {
    rangeSelect.value = currentRange;
    rangeSelect.addEventListener("change", () => {
      currentRange = rangeSelect.value;
      localStorage.setItem(STORAGE_RANGE, currentRange);
      clearTimeout(rangeRenderTimer);
      rangeRenderTimer = setTimeout(() => {
        renderCards();
      }, 120);
    });
  }

  const editBtn = document.getElementById("edit-mode-btn");
  if (editBtn) {
    editBtn.addEventListener("click", () => {
      isEditMode = !isEditMode;
      localStorage.setItem(STORAGE_EDIT, isEditMode ? "1" : "0");
      applyEditModeClass();
    });
  }

  document.getElementById("add-btn").addEventListener("click", addCard);
  confirmByClick(document.getElementById("reset-btn"), resetCards);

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

loadTvMiniChart();
initControls();
updateHeaderClockAndBadge();
loadBondsData().finally(() => renderCards());
setInterval(updateHeaderClockAndBadge, 15000);
setInterval(() => {
  loadBondsData().then(() => refreshBondSlotsOnly());
}, 300000);
