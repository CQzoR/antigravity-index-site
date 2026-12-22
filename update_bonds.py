import json
from datetime import datetime, timezone
import yfinance as yf


def fetch_series(tickers, period="2d", interval="15m"):
    for ticker in tickers:
        try:
            df = yf.download(
                ticker,
                period=period,
                interval=interval,
                progress=False,
                auto_adjust=False,
            )
            if df is None or df.empty:
                continue
            close = df["Close"]
            if hasattr(close, "columns"):
                close = close.iloc[:, 0]
            series = [float(x) for x in close.dropna().tail(40).tolist()]
            if len(series) >= 2:
                last_val = series[-1]
                prev_val = series[0]
                diff = last_val - prev_val
                pct = (diff / prev_val * 100.0) if prev_val else 0.0
                return {
                    "ticker": ticker,
                    "value": round(last_val, 3),
                    "change": round(diff, 3),
                    "change_pct": round(pct, 2),
                    "points": [round(x, 3) for x in series],
                }
        except Exception:
            continue
    return None


def main():
    us_10y = fetch_series(["^TNX"])

    # Το Yahoo Finance δεν έχει πάντα σταθερό live EU 10Y yield ticker.
    # Δοκιμάζει πρώτα πιθανά tickers και αν δεν βρει, κρατάει προηγούμενο bonds.json ή null.
    eu_10y = fetch_series(["^DE10Y", "DE10Y=RR", "EU10Y=RR"])

    existing = {}
    try:
        with open("bonds.json", "r", encoding="utf-8") as f:
            existing = json.load(f)
    except Exception:
        existing = {}

    payload = {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "us10y": us_10y or existing.get("us10y") or {
            "ticker": "^TNX",
            "value": None,
            "change": 0.0,
            "change_pct": 0.0,
            "points": [],
        },
        "eu10y": eu_10y or existing.get("eu10y") or {
            "ticker": "EU10Y",
            "value": None,
            "change": 0.0,
            "change_pct": 0.0,
            "points": [],
            "note": "No yfinance EU yield feed",
        },
    }

    with open("bonds.json", "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)


if __name__ == "__main__":
    main()
