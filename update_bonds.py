import csv
import http.client
import io
import json
import time
import urllib.request
from datetime import datetime, timedelta, timezone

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
            "5D": _to_points(intraday.iloc[::3]),
            **_daily_ranges(daily_points),
        },
    }


def fetch_credit_spread():
    hyg_df = yf.download("HYG", period="5d", interval="15m", progress=False, auto_adjust=False)
    iei_df = yf.download("IEI", period="5d", interval="15m", progress=False, auto_adjust=False)
    hyg_c = _extract_close(hyg_df)
    iei_c = _extract_close(iei_df)
    if hyg_c is None or iei_c is None:
        return None

    ratio = (hyg_c / iei_c).dropna()
    if ratio.empty:
        return None

    last_date = ratio.index[-1].date()
    day_ratio = ratio[ratio.index.date == last_date]
    if len(day_ratio) < 2:
        day_ratio = ratio.tail(30)

    points = [round(float(x), 4) for x in day_ratio.tolist()]
    current_val = float(points[-1])
    base_val = float(points[0])
    change = current_val - base_val
    change_pct = (change / base_val * 100.0) if base_val else 0.0

    return {
        "ticker": "HYG / IEI",
        "timeframe": "1D",
        "value": round(current_val, 4),
        "change": round(change, 4),
        "change_pct": round(change_pct, 2),
        "points": points[-40:],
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
