import csv
import io
import json
import urllib.error
import urllib.request
from datetime import datetime, timezone

import yfinance as yf

ECB_URL = (
    "https://data-api.ecb.europa.eu/service/data/YC/"
    "B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y?lastNObservations=30&format=csvdata"
)


def fetch_yf_series(ticker: str, period: str = "5d", interval: str = "15m"):
    df = yf.download(ticker, period=period, interval=interval, progress=False, auto_adjust=False)
    if df is None or df.empty:
        return None
    if hasattr(df.columns, "nlevels") and df.columns.nlevels > 1:
        close = df["Close"].iloc[:, 0]
    else:
        close = df["Close"]
    close = close.dropna()
    if close.empty:
        return None

    last_date = close.index[-1].date()
    day_series = close[close.index.date == last_date]
    if len(day_series) < 2:
        day_series = close.tail(30)

    points = [round(float(x), 4) for x in day_series.tolist()]
    current_val = float(points[-1])

    prev_close = None
    daily_df = yf.download(ticker, period="5d", interval="1d", progress=False, auto_adjust=False)
    if daily_df is not None and not daily_df.empty:
        d_close = daily_df["Close"].iloc[:, 0] if hasattr(daily_df.columns, "nlevels") and daily_df.columns.nlevels > 1 else daily_df["Close"]
        d_close = d_close.dropna()
        if len(d_close) >= 2:
            prev_close = float(d_close.iloc[-2])

    if prev_close is None or prev_close == 0:
        prev_close = float(points[0])

    change = current_val - prev_close
    change_pct = (change / prev_close * 100.0) if prev_close else 0.0

    return {
        "ticker": ticker,
        "timeframe": "1D",
        "value": round(current_val, 4),
        "change": round(change, 4),
        "change_pct": round(change_pct, 2),
        "points": points[-40:],
    }


def fetch_credit_spread():
    hyg = yf.download("HYG", period="5d", interval="15m", progress=False, auto_adjust=False)
    iei = yf.download("IEI", period="5d", interval="15m", progress=False, auto_adjust=False)
    if hyg is None or iei is None or hyg.empty or iei.empty:
        return None

    hyg_c = hyg["Close"].iloc[:, 0] if hasattr(hyg.columns, "nlevels") and hyg.columns.nlevels > 1 else hyg["Close"]
    iei_c = iei["Close"].iloc[:, 0] if hasattr(iei.columns, "nlevels") and iei.columns.nlevels > 1 else iei["Close"]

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
        headers={
            "Accept": "text/csv,application/csv,*/*",
            "User-Agent": "MarketPulseBot/1.0 (+https://github.com/)",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
    except (urllib.error.URLError, TimeoutError, Exception) as exc:
        return {
            "ticker": "ECB 10Y (AAA)",
            "timeframe": "1D",
            "value": None,
            "change": 0.0,
            "change_pct": 0.0,
            "points": [],
            "note": f"ECB fetch failed: {type(exc).__name__}",
        }

    reader = csv.DictReader(io.StringIO(raw))
    rows = []
    for row in reader:
        period = (row.get("TIME_PERIOD") or "").strip()
        obs_raw = (row.get("OBS_VALUE") or "").strip()
        if not period or not obs_raw:
            continue
        try:
            val = float(obs_raw)
        except ValueError:
            continue
        rows.append((period, val))

    rows.sort(key=lambda x: x[0])
    if not rows:
        return {
