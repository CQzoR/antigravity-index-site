import csv
import http.client
import io
import json
import time
import urllib.request
from datetime import datetime, timedelta, timezone

import numpy as np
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


def _daily_ranges(points):
    """Κόβει ημερήσιες τιμές στα timeframes του dropdown."""
    last = points[-1][0]
    return {
        name: [p for p in points if p[0] >= last - days * 86400]
        for name, days in (("1M", 31), ("3M", 92), ("12M", 366))
    }


def fetch_us10y(ticker: str = "^TNX"):
    intraday = _extract_close(
        yf.download(ticker, period="5d", interval="5m", progress=False, auto_adjust=False)
    )
    daily = _extract_close(
        yf.download(ticker, period="1y", interval="1d", progress=False, auto_adjust=False)
    )
    if intraday is None or daily is None:
        return None

    last_ts = intraday.index[-1]
    today = intraday[intraday.index.date == last_ts.date()]
    current = float(intraday.iloc[-1])
    # Προηγούμενο κλείσιμο = τελευταία ημερήσια τιμή ΠΡΙΝ από την τρέχουσα συνεδρίαση.
    before = daily[daily.index.date < last_ts.date()]
    prev = float(before.iloc[-1]) if len(before) else float(today.iloc[0])
    daily_points = _to_points(before) + [[int(last_ts.timestamp()), round(current, 4)]]

    return {
        "label": "US Treasury 10Y",
        "source": "CBOE ^TNX (Yahoo)",
        "value": round(current, 4),
        "change_bp": round((current - prev) * 100, 1),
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
    factor = {ts.date(): f for ts, f in (daily["Adj Close"] / daily["Close"]).items()}
    scale = [factor.get(ts.date(), 1.0) for ts in intraday.index]
    return intraday * scale, daily["Adj Close"]


def fetch_credit_spread():
    hyg = _adjusted_prices("HYG")
    iei = _adjusted_prices("IEI")
    if hyg is None or iei is None:
        return None

    last_ts = min(hyg[0].index[-1], iei[0].index[-1])
    hyg_before = hyg[1][hyg[1].index.date < last_ts.date()]
    iei_before = iei[1][iei[1].index.date < last_ts.date()]
    if hyg_before.empty or iei_before.empty:
        return None

    hyg_ret = np.log(hyg[0] / float(hyg_before.iloc[-1])) * 1e4
    iei_ret = np.log(iei[0] / float(iei_before.iloc[-1])) * 1e4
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


def fetch_ecb_eu10y():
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

    last_ts, current = points[-1]
    return {
        "label": "Euro area AAA 10Y",
        "source": "ECB yield curve (daily)",
        "value": current,
        "change_bp": round((current - points[-2][1]) * 100, 1),
        "as_of": datetime.fromtimestamp(last_ts, timezone.utc).strftime("%Y-%m-%d"),
        "series": _daily_ranges(points),
    }


def main():
    try:
        with open("bonds.json", encoding="utf-8") as f:
            previous = json.load(f)
    except (OSError, ValueError):
        previous = {}

    payload = {"updated_at": datetime.now(timezone.utc).isoformat()}
    for key, fetch in (
        ("us10y", fetch_us10y),
        ("eu10y", fetch_ecb_eu10y),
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
