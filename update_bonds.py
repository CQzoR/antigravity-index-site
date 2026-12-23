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

ECB_URL = (
    "https://data-api.ecb.europa.eu/service/data/YC/"
    "B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y?lastNObservations=260&format=csvdata"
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
NEW_YORK = "America/New_York"


def _session(index):
    """Ημερομηνία συνεδρίασης: από τις 18:00 Νέας Υόρκης ξεκινά η επόμενη, όπως στα futures."""
    return (index.tz_convert(NEW_YORK).tz_localize(None) + pd.Timedelta(hours=6)).date


def _estimate_us10y(tnx):
    """Εκτίμηση του yield τις ώρες που το ^TNX δεν βγάζει τιμή, από το τελευταίο του
    κλείσιμο και την κίνηση του ZN από τότε. Κενή σειρά αν λείπει το ZN."""
    zn = _extract_close(
        yf.download("ZN=F", period="5d", interval="5m", progress=False, auto_adjust=False)
    )
    if zn is None:
        return tnx.iloc[:0]
    zn = zn.tz_convert("UTC")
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


def fetch_us10y(ticker: str = "^TNX"):
    intraday = _extract_close(
        yf.download(ticker, period="5d", interval="5m", progress=False, auto_adjust=False)
    )
    daily = _extract_close(
        yf.download(ticker, period="1y", interval="1d", progress=False, auto_adjust=False)
    )
    if intraday is None or daily is None:
        return None

    intraday = intraday.tz_convert("UTC")
    est = _estimate_us10y(intraday)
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


def fetch_ecb_points():
    """Επίσημες ημερήσιες τιμές της ECB: [[epoch_sec, %], ...]"""
    req = urllib.request.Request(
        ECB_URL,
        headers={"Accept": "text/csv", "User-Agent": "MarketPulseBot/1.0"},
    )
    # Το ECB API πέφτει συχνά σε timeout/5xx, οπότε δοκιμάζουμε μέχρι 4 φορές.
    raw = None
    for attempt in range(1, 5):
        try:
            with urllib.request.urlopen(req, timeout=12) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
            break
        except (OSError, http.client.HTTPException) as exc:
            print(f"[ECB] attempt {attempt} failed: {type(exc).__name__}: {exc}")
            time.sleep(2)
    if raw is None:
        return None

    points = []
    for row in csv.DictReader(io.StringIO(raw)):
        try:
            day = datetime.strptime(row["TIME_PERIOD"].strip(), "%Y-%m-%d")
            value = float(row["OBS_VALUE"])
        except (KeyError, ValueError):
            continue
        noon = day.replace(tzinfo=timezone.utc) + timedelta(hours=12)
        points.append([int(noon.timestamp()), round(value, 4)])
    points.sort()
    print(f"[ECB] rows={len(points)}, last={points[-1] if points else None}")
    if len(points) < 2:
        return None

    return points


# Μεταβολή του ECB 10Y (bp) ανά bp μέσης απόδοσης των παρακάτω κρατικών ETF. OLS στο
# 12/2023-6/2025. Εκτός δείγματος έως 12/2026, με την ECB 2 μέρες πίσω: corr 0.92,
# RMSE 1.9 bp έναντι 4.6 bp αν δείχναμε απλώς την τελευταία επίσημη τιμή.
EU_ETFS = ["EXHD.DE", "IS0L.DE", "VGEA.DE", "IEGA.AS", "IBGM.AS"]
EU_YIELD_BETA = -0.1256


def _estimate_eu10y(anchor_ts, anchor_value):
    """Σειρά 5λεπτων εκτιμήσεων του yield, αγκυρωμένη στην τελευταία τιμή της ECB."""
    anchor_day = datetime.fromtimestamp(anchor_ts, timezone.utc).date()
    returns = []
    for ticker in EU_ETFS:
        prices = _adjusted_prices(ticker)
        if prices is None:
            continue
        base = _last_close(*prices, anchor_day)
        # Χωρίς κλείσιμο της ίδιας μέρας με την ECB η σύγκριση θα ήταν λάθος.
        if base is None or base[0] != anchor_day:
            continue
        returns.append((np.log(prices[0] / base[1]) * 1e4).rename(ticker))
    if len(returns) < 3:
        print(f"[EU est] only {len(returns)} usable ETFs")
        return None
    # Τα ETF δεν κάνουν πράξη κάθε 5 λεπτά: κρατάμε την τελευταία τιμή του καθενός.
    table = pd.concat(returns, axis=1).sort_index().ffill().dropna()
    if table.empty:
        return None
    return anchor_value + EU_YIELD_BETA * table.mean(axis=1) / 100


def fetch_eu10y(previous=None):
    points = fetch_ecb_points()
    if points is None and previous and previous.get("ecb_ts"):
        # ECB εκτός λειτουργίας: συνεχίζουμε από τις επίσημες τιμές που έχουμε ήδη.
        points = [p for p in previous["series"]["12M"] if p[0] <= previous["ecb_ts"]]
    if not points:
        return None

    ecb_ts, ecb_value = points[-1]
    ecb_day = datetime.fromtimestamp(ecb_ts, timezone.utc)
    card = {
        "label": "Euro area AAA 10Y",
        "source": "ECB yield curve (daily)",
        "value": ecb_value,
        "change_bp": round((ecb_value - points[-2][1]) * 100, 1),
        "as_of": ecb_day.strftime("%Y-%m-%d"),
        "ecb_ts": ecb_ts,
        "series": _daily_ranges(points),
    }

    est = _estimate_eu10y(ecb_ts, ecb_value)
    if est is None or est.index[-1].date() <= ecb_day.date():
        return card

    last_ts, current = est.index[-1], float(est.iloc[-1])
    today = est[est.index.date == last_ts.date()]
    before = est[est.index.date < last_ts.date()]
    # Αν η ECB έχει ήδη το χθεσινό κλείσιμο, συγκρίνουμε με αυτό, αλλιώς με την εκτίμησή του.
    prev = float(before.iloc[-1]) if len(before) else ecb_value
    if len(before) and before.index[-1].date() == ecb_day.date():
        prev = ecb_value
    card.update(
        label="Euro area AAA 10Y (est.)",
        source="ECB + EUR government bond ETFs (Yahoo)",
        value=round(current, 4),
        change_bp=round((current - prev) * 100, 1),
        as_of=last_ts.tz_convert("UTC").strftime("%Y-%m-%d %H:%M UTC"),
        note=f"ECB {ecb_value:.3f}% ({ecb_day.day}/{ecb_day.month})",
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
        ("us10y", fetch_us10y),
        ("eu10y", lambda: fetch_eu10y(previous.get("eu10y"))),
        ("credit_spread", fetch_credit_spread),
    ):
        # Σε αποτυχία πηγής κρατάμε την τελευταία καλή τιμή· το as_of δείχνει την ηλικία της.
        payload[key] = fetch() or previous.get(key)

    # Ίδια δεδομένα = κανένα commit και κανένα άσκοπο Pages build.
    if all(payload[k] == previous.get(k) for k in ("us10y", "eu10y", "credit_spread")):
        print("No new data")
        return

    with open("bonds.json", "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))


if __name__ == "__main__":
    main()
