import csv
import http.client
import io
import json
import time
import urllib.request
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd
import yfinance as yf

# Επίσημη ημερήσια απόδοση του τρέχοντος γερμανικού 10ετούς, 400 ημερολογιακές μέρες.
BUND_URL = (
    "https://api.statistiken.bundesbank.de/rest/data/BBSSY/"
    "D.REN.EUR.A630.000000WT1010.A?format=csv&lang=en&lastNObservations=400"
)


def _extract_close(df):
    if df is None or df.empty:
        return None
    if hasattr(df.columns, "nlevels") and df.columns.nlevels > 1:
        close = df["Close"].iloc[:, 0]
    else:
        close = df["Close"]
    close = close.dropna()
    return None if close.empty else close


def _to_points(close):
    """pandas Series -> [[epoch_sec, value], ...]"""
    return [[int(ts.timestamp()), round(float(v), 4)] for ts, v in close.items()]


def _last_close(intraday, daily, until):
    """Τελευταίο κλείσιμο έως και `until`, ως (ημερομηνία, τιμή). Η Yahoo παραλείπει
    ενίοτε ημερήσιες τιμές, οπότε κοιτάμε και το τελευταίο 5λεπτο κάθε συνεδρίασης."""
    candidates = []
    for series in (intraday, daily):  # σε ισοπαλία ημερομηνίας κερδίζει το daily
        past = series[series.index.date <= until]
        if len(past):
            candidates.append((past.index[-1].date(), float(past.iloc[-1])))
    return max(reversed(candidates), key=lambda c: c[0]) if candidates else None


def _daily_ranges(points):
    """Κόβει ημερήσιες τιμές στα timeframes του dropdown."""
    last = points[-1][0]
    return {
        name: [p for p in points if p[0] >= last - days * 86400]
        for name, days in (("1M", 31), ("3M", 92), ("12M", 366))
    }


# Μεταβολή του 10ετούς yield (bp) ανά bp απόδοσης του future ZN. OLS στις νύχτες (κλείσιμο ->
# άνοιγμα ^TNX) του πρώτου μισού από 591 συνεδριάσεις. Εκτός δείγματος έως 12/2026: corr 0.94,
# RMSE 1.1 bp έναντι 3.1 bp αν έμενε παγωμένο το κλείσιμο.
US_YIELD_BETA_ZN = -0.1537
# Όσο το ^TNX έχει τιμή νεότερη από αυτό, δείχνουμε μόνο την πραγματική.
US_LIVE_GAP = pd.Timedelta(minutes=30)
# Τα 5λεπτα της Yahoo κολλάνε ενίοτε για ώρες, ενώ η τρέχουσα τιμή της συνεχίζει κανονικά.
BARS_STUCK = pd.Timedelta(minutes=20)
NEW_YORK = "America/New_York"


def _session(index):
    """Ημερομηνία συνεδρίασης: από τις 18:00 Νέας Υόρκης ξεκινά η επόμενη, όπως στα futures."""
    return (index.tz_convert(NEW_YORK).tz_localize(None) + pd.Timedelta(hours=6)).date


def _live_price(ticker):
    """Τρέχουσα τιμή της Yahoo ως σειρά ενός σημείου, ή None."""
    try:
        source = yf.Ticker(ticker)
        source.history(period="1d", interval="5m")
        meta = source.history_metadata
        when, price = meta["regularMarketTime"], float(meta["regularMarketPrice"])
        when = pd.Timestamp(when, unit="s", tz="UTC") if isinstance(when, (int, float)) else pd.Timestamp(when)
        return pd.Series([price], index=pd.DatetimeIndex([when.tz_convert("UTC")]))
    except Exception as exc:  # προαιρετική πηγή: χωρίς αυτήν μένουν τα 5λεπτα
        print(f"[{ticker}] no live price: {exc!r}")
        return None


def _fill_from_previous(est, last_actual, previous):
    """Όσο κολλάνε τα 5λεπτα, κάθε εκτέλεση βρίσκει μόνο την τρέχουσα τιμή. Κρατάμε και όσες
    είχαν βρει οι προηγούμενες, ώστε η γραμμή να μη μένει ίσια σε όλο το κενό."""
    if len(est) < 2 or est.index[-1] - est.index[-2] <= BARS_STUCK:
        return est
    after = max(est.index[-2], last_actual)
    points = ((previous or {}).get("series") or {}).get("1D") or []
    kept = {pd.Timestamp(t, unit="s", tz="UTC"): v for t, v in points}
    kept = pd.Series({t: v for t, v in kept.items() if after < t < est.index[-1]}, dtype=float)
    return est if kept.empty else pd.concat([est, kept]).sort_index()


def _estimate_us10y(tnx):
    """Εκτίμηση του yield τις ώρες που το ^TNX δεν βγάζει τιμή, από το τελευταίο του
    κλείσιμο και την κίνηση του ZN από τότε. Κενή σειρά αν λείπει το ZN."""
    zn = _extract_close(
        yf.download("ZN=F", period="5d", interval="5m", progress=False, auto_adjust=False)
    )
    if zn is None:
        return tnx.iloc[:0]
    zn = zn.tz_convert("UTC")
    if pd.Timestamp.now(tz="UTC") - zn.index[-1] > BARS_STUCK:
        live = _live_price("ZN=F")
        if live is not None and live.index[0] - zn.index[-1] > BARS_STUCK:
            zn = pd.concat([zn, live])
    # Για κάθε τιμή του ZN: το αμέσως προηγούμενο ^TNX και το ZN εκείνης της στιγμής.
    pos = tnx.index.searchsorted(zn.index, side="right") - 1
    zn, pos = zn[pos >= 0], pos[pos >= 0]
    anchors = tnx.index[pos]
    zn_base = zn.reindex(zn.index.union(anchors.unique())).ffill().reindex(anchors).to_numpy()
    est = pd.Series(
        tnx.to_numpy()[pos] + US_YIELD_BETA_ZN * np.log(zn.to_numpy() / zn_base) * 100,
        index=zn.index,
    )
    return est[zn.index - anchors > US_LIVE_GAP].dropna()


def fetch_us10y(previous=None, ticker: str = "^TNX"):
    intraday = _extract_close(
        yf.download(ticker, period="5d", interval="5m", progress=False, auto_adjust=False)
    )
    daily = _extract_close(
        yf.download(ticker, period="1y", interval="1d", progress=False, auto_adjust=False)
    )
    if intraday is None or daily is None:
        return None

    intraday = intraday.tz_convert("UTC")
    est = _fill_from_previous(_estimate_us10y(intraday), intraday.index[-1], previous)
    full = pd.concat([intraday, est]).sort_index()
    last_ts, current = full.index[-1], float(full.iloc[-1])
    is_est = last_ts > intraday.index[-1]
    sessions = _session(full.index)
    today = full[sessions == sessions[-1]]

    # Προηγούμενο κλείσιμο = τελευταίο ^TNX ΠΡΙΝ από την τρέχουσα συνεδρίαση.
    ny_intraday = intraday.tz_convert(NEW_YORK)
    last_close = _last_close(ny_intraday, daily, sessions[-1] - timedelta(days=1))
    prev = last_close[1] if last_close else float(today.iloc[0])
    before = daily[daily.index.date < sessions[-1]]
    daily_points = _to_points(before) + [[int(last_ts.timestamp()), round(current, 4)]]
    past = intraday[_session(intraday.index) < sessions[-1]]

    card = {
        "label": "US Treasury 10Y (est.)" if is_est else "US Treasury 10Y",
        "source": "CBOE ^TNX + ZN futures (Yahoo)" if is_est else "CBOE ^TNX (Yahoo)",
        "value": round(current, 4),
        "change_bp": round((current - prev) * 100, 1),
        "as_of": last_ts.strftime("%Y-%m-%d %H:%M UTC"),
        "series": {
            "1D": _to_points(today),
            "5D": _to_points(pd.concat([past.iloc[::-3][::-1], today.iloc[::-3][::-1]])),
            **_daily_ranges(daily_points),
        },
    }
    if is_est:
        close_day = ny_intraday.index[-1]
        card["note"] = f"close {float(intraday.iloc[-1]):.3f}% ({close_day.day}/{close_day.month})"
    return card


def fetch_vix(ticker: str = "^VIX"):
    """Ο πραγματικός δείκτης VIX. Το TradingView δίνει σε άλλα site μόνο CFD πάνω στα futures του."""
    intraday = _extract_close(
        yf.download(ticker, period="5d", interval="5m", progress=False, auto_adjust=False)
    )
    daily = _extract_close(
        yf.download(ticker, period="1y", interval="1d", progress=False, auto_adjust=False)
    )
    if intraday is None or daily is None:
        return None

    intraday = intraday.tz_convert(NEW_YORK)
    last_ts, current = intraday.index[-1], float(intraday.iloc[-1])
    day = last_ts.date()
    today = intraday[intraday.index.date == day]
    last_close = _last_close(intraday, daily, day - timedelta(days=1))
    prev = last_close[1] if last_close else float(today.iloc[0])
    before = daily[daily.index.date < day]
    daily_points = _to_points(before) + [[int(last_ts.timestamp()), round(current, 4)]]
    return {
        "label": "CBOE Volatility Index",
        "source": "CBOE ^VIX (Yahoo)",
        "value": round(current, 2),
        "change_pct": round((current / prev - 1) * 100, 2),
        "prev_close": round(prev, 2),
        "as_of": last_ts.tz_convert("UTC").strftime("%Y-%m-%d %H:%M UTC"),
        "series": {
            "1D": _to_points(today),
            "5D": _to_points(intraday.iloc[::-3][::-1]),
            **_daily_ranges(daily_points),
        },
    }


# Μεταβολή HY spread (bp) ανά bp απόδοσης HYG και IEI. Εκτιμήθηκαν με OLS πάνω στις
# ημερήσιες μεταβολές του ICE BofA US HY OAS (12/2023-6/2025). Εκτός δείγματος, έως
# 12/2026: corr 0.81, RMSE 3.6 bp έναντι 6.0 bp χωρίς μοντέλο.
HY_SPREAD_BETA_HYG = -0.17
HY_SPREAD_BETA_IEI = 0.20


def _adjusted_prices(ticker):
    """(intraday, daily) τιμές διορθωμένες για μερίσματα, αλλιώς κάθε αποκοπή
    του HYG θα φαινόταν σαν άνοιγμα του spread."""
    intraday = _extract_close(
        yf.download(ticker, period="5d", interval="5m", progress=False, auto_adjust=False)
    )
    daily = yf.download(ticker, period="1mo", interval="1d", progress=False, auto_adjust=False)
    if intraday is None or daily is None or daily.empty:
        return None
    if daily.columns.nlevels > 1:
        daily.columns = daily.columns.get_level_values(0)
    daily = daily.dropna(subset=["Close", "Adj Close"])
    intraday = intraday.tz_convert("UTC")
    factor = daily["Adj Close"] / daily["Close"]
    days = pd.DatetimeIndex(intraday.index.date)
    scale = factor.reindex(factor.index.union(days.unique())).bfill().ffill().reindex(days)
    return intraday * scale.to_numpy(), daily["Adj Close"]


def fetch_credit_spread():
    hyg = _adjusted_prices("HYG")
    iei = _adjusted_prices("IEI")
    if hyg is None or iei is None:
        return None

    last_ts = min(hyg[0].index[-1], iei[0].index[-1])
    yesterday = last_ts.date() - timedelta(days=1)
    hyg_close = _last_close(*hyg, yesterday)
    iei_close = _last_close(*iei, yesterday)
    # Τα δύο κλεισίματα πρέπει να είναι της ίδιας μέρας για να συγκρίνονται.
    if not hyg_close or not iei_close or hyg_close[0] != iei_close[0]:
        return None

    hyg_ret = np.log(hyg[0] / hyg_close[1]) * 1e4
    iei_ret = np.log(iei[0] / iei_close[1]) * 1e4
    spread = (HY_SPREAD_BETA_HYG * hyg_ret + HY_SPREAD_BETA_IEI * iei_ret).dropna()
    today = spread[spread.index.date == last_ts.date()]
    if len(today) < 2:
        return None

    return {
        "label": "US HY spread (est.)",
        "source": "HYG vs IEI (Yahoo)",
        "change_bp": round(float(today.iloc[-1]), 1),
        "as_of": today.index[-1].tz_convert("UTC").strftime("%Y-%m-%d %H:%M UTC"),
        "series": {"1D": _to_points(today), "5D": _to_points(spread.iloc[::-3][::-1])},
    }


BERLIN = "Europe/Berlin"
# Η τιμή της Bundesbank βγαίνει το μεσημέρι. Η ώρα της βρέθηκε από τη συσχέτιση με ETF:
# μέγιστη στις 11:00-12:00.
BUND_FIX_TIME = "11:30"
# Μεταβολή του Bund (bp) ανά bp μέσης απόδοσης των ETF (δύο γερμανικά κρατικά και το πιο
# δραστήριο της ευρωζώνης). OLS στο πρώτο μισό από 555 μέρες. Εκτός δείγματος έως 12/2026:
# corr 0.96, RMSE 1.1 bp έναντι 3.8 bp αν έμενε η τελευταία επίσημη τιμή.
BUND_ETFS = ["X03G.DE", "EXHD.DE", "EUNH.DE"]
BUND_YIELD_BETA = -0.1549


def fetch_bund_points():
    """Επίσημες ημερήσιες τιμές της Bundesbank: [[epoch_sec, %], ...]"""
    req = urllib.request.Request(BUND_URL, headers={"User-Agent": "MarketPulseBot/1.0"})
    raw = None
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=12) as resp:
                raw = resp.read().decode("utf-8-sig")
            break
        except (OSError, http.client.HTTPException) as exc:
            print(f"[Bund] attempt {attempt + 1} failed: {exc}")
            time.sleep(2)
    if raw is None:
        return None

    points = []
    for row in csv.reader(io.StringIO(raw)):
        try:  # Οι γραμμές επικεφαλίδας και οι αργίες (".") δεν είναι τιμές.
            fix = pd.Timestamp(datetime.strptime(row[0], "%Y-%m-%d")) + pd.Timedelta(f"{BUND_FIX_TIME}:00")
            points.append([int(fix.tz_localize(BERLIN).timestamp()), float(row[1])])
        except (IndexError, ValueError):
            continue
    points.sort()
    print(f"[Bund] rows={len(points)}, last={points[-1] if points else None}")
    return points if len(points) >= 2 else None


def _estimate_bund(points):
    """Σειρά 5λεπτων εκτιμήσεων. Κάθε μέρα πατάει στην πιο πρόσφατη επίσημη τιμή έως τότε."""
    fixes = {pd.Timestamp(t, unit="s", tz="UTC").tz_convert(BERLIN): v for t, v in points}
    prices = [p[0].tz_convert(BERLIN) for p in map(_adjusted_prices, BUND_ETFS) if p is not None]
    days = sorted({day for p in prices for day in p.index.date})
    parts = []
    for day in days:
        fix = max((f for f in fixes if f.date() <= day), default=None)
        returns = []
        for p in prices:
            # Βάση είναι η πράξη πριν από την επίσημη τιμή, αλλιώς η πρώτη μετά, της ίδιας μέρας.
            same_day = p[p.index.date == fix.date()] if fix is not None else p.iloc[:0]
            if len(same_day):
                earlier = same_day[same_day.index <= fix]
                returns.append(np.log(p / (earlier.iloc[-1] if len(earlier) else same_day.iloc[0])))
        if len(returns) < 2:
            continue
        # Τα ETF δεν κάνουν πράξη κάθε 5 λεπτά: κρατάμε την τελευταία τιμή του καθενός.
        table = pd.concat(returns, axis=1).sort_index().ffill().dropna()
        table = table[table.index.date == day]
        parts.append(fixes[fix] + BUND_YIELD_BETA * table.mean(axis=1) * 100)
    return pd.concat(parts) if parts else pd.Series(dtype=float)


def fetch_bund(previous=None):
    points = fetch_bund_points()
    if points is None and previous and previous.get("fix_ts"):
        # Bundesbank εκτός λειτουργίας: συνεχίζουμε από τις επίσημες τιμές που έχουμε ήδη.
        points = [p for p in previous["series"]["12M"] if p[0] <= previous["fix_ts"]]
    if not points:
        return None

    fix_ts, fix_value = points[-1]
    fix_time = pd.Timestamp(fix_ts, unit="s", tz="UTC")
    card = {
        "label": "German Bund 10Y",
        "source": "Bundesbank (daily)",
        "value": fix_value,
        "change_bp": round((fix_value - points[-2][1]) * 100, 1) if len(points) > 1 else None,
        "as_of": fix_time.strftime("%Y-%m-%d %H:%M UTC"),
        "fix_ts": fix_ts,
        "series": _daily_ranges(points),
    }

    est = _estimate_bund(points)
    if est.empty or est.index[-1] <= fix_time:
        return card

    last_ts, current = est.index[-1], float(est.iloc[-1])
    today = est[est.index.date == last_ts.date()]
    before = est[est.index.date < last_ts.date()]
    prev = float(before.iloc[-1]) if len(before) else points[-2][1]
    card.update(
        label="German Bund 10Y (est.)",
        source="Bundesbank + German government bond ETFs (Yahoo)",
        value=round(current, 4),
        change_bp=round((current - prev) * 100, 1),
        as_of=last_ts.tz_convert("UTC").strftime("%Y-%m-%d %H:%M UTC"),
        note=f"Bundesbank {fix_value:.2f}% ({fix_time.day}/{fix_time.month})",
        series={
            "5D": _to_points(est.iloc[::-3][::-1]),
            **_daily_ranges(points + [[int(last_ts.timestamp()), round(current, 4)]]),
        },
    )
    if len(today) >= 2:
        card["series"]["1D"] = _to_points(today)
    return card


def main():
    try:
        with open("bonds.json", encoding="utf-8") as f:
            previous = json.load(f)
    except (OSError, ValueError):
        previous = {}

    payload = {"updated_at": datetime.now(timezone.utc).isoformat()}
    for key, fetch in (
        ("us10y", lambda: fetch_us10y(previous.get("us10y"))),
        ("de10y", lambda: fetch_bund(previous.get("de10y"))),
        ("credit_spread", fetch_credit_spread),
        ("vix", fetch_vix),
    ):
        # Σε αποτυχία πηγής κρατάμε την τελευταία καλή τιμή· το as_of δείχνει την ηλικία της.
        card = fetch() or previous.get(key)
        if card:
            payload[key] = card

    # Ίδια δεδομένα = κανένα commit και κανένα άσκοπο Pages build.
    if all(payload[k] == previous.get(k) for k in payload if k != "updated_at"):
        print("No new data")
        return

    with open("bonds.json", "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))


if __name__ == "__main__":
    main()
