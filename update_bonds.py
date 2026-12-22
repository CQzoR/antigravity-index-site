import csv
import io
import json
import urllib.request
from datetime import datetime, timezone
import yfinance as yf


def _extract_close(df, ticker=None):
    if df is None or df.empty:
        return None
    if ticker and hasattr(df.columns, "nlevels") and df.columns.nlevels > 1:
        if ticker in df.columns.get_level_values(0):
            s = df[ticker]["Close"]
        else:
            return None
    else:
        s = df["Close"]
    if hasattr(s, "columns"):
        s = s.iloc[:, 0]
    return s.dropna()


def fetch_1d_series(ticker):
    for period, interval in [("1d", "5m"), ("1d", "15m"), ("5d", "15m")]:
        try:
            df = yf.download(
                ticker,
                period=period,
                interval=interval,
                progress=False,
                auto_adjust=False,
            )
            close = _extract_close(df)
            if close is None or len(close) < 2:
                continue

            if period == "1d":
                series_s = close
            else:
                last_day = close.index[-1].date()
                series_s = close[close.index.date == last_day]
                if len(series_s) < 2:
                    series_s = close.tail(40)

            points = [float(x) for x in series_s.tolist()]
            if len(points) < 2:
                continue

            first_val = points[0]
            last_val = points[-1]
            diff = last_val - first_val
            pct = (diff / first_val * 100.0) if first_val else 0.0

            return {
                "ticker": ticker,
                "timeframe": "1D",
                "value": round(last_val, 3),
                "change": round(diff, 3),
                "change_pct": round(pct, 2),
                "points": [round(x, 3) for x in points[-80:]],
            }
        except Exception:
            continue
    return None


def fetch_1d_ratio(num_ticker, den_ticker):
    for period, interval in [("1d", "5m"), ("1d", "15m"), ("5d", "15m")]:
        try:
            df = yf.download(
                [num_ticker, den_ticker],
                period=period,
                interval=interval,
                group_by="ticker",
                progress=False,
                auto_adjust=False,
            )
            num = _extract_close(df, num_ticker)
            den = _extract_close(df, den_ticker)
            if num is None or den is None:
                continue

            num, den = num.align(den, join="inner")
            ratio = (num / den).dropna()
            if len(ratio) < 2:
                continue

            if period != "1d":
                last_day = ratio.index[-1].date()
                day_ratio = ratio[ratio.index.date == last_day]
                if len(day_ratio) >= 2:
                    ratio = day_ratio

            points = [float(x) for x in ratio.tolist()[-80:]]
            if len(points) < 2:
                continue

            first_val = points[0]
            last_val = points[-1]
            diff = last_val - first_val
            pct = (diff / first_val * 100.0) if first_val else 0.0

            return {
                "ticker": f"{num_ticker} / {den_ticker}",
                "timeframe": "1D",
                "value": round(last_val, 4),
                "change": round(diff, 4),
                "change_pct": round(pct, 2),
                "points": [round(x, 4) for x in points],
            }
        except Exception:
            continue
    return None


def fetch_ecb_eu10y():
    url = (
        "https://data-api.ecb.europa.eu/service/data/"
        "YC/B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y?lastNObservations=10&format=csvdata"
    )
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            text = resp.read().decode("utf-8", errors="replace")

        reader = csv.DictReader(io.StringIO(text))
        rows = []
        for row in reader:
            obs_val = row.get("OBS_VALUE")
            period = row.get("TIME_PERIOD")
            if obs_val is None or obs_val == "":
                continue
            try:
                rows.append((period, float(obs_val)))
            except ValueError:
                continue

        rows.sort(key=lambda x: x[0])
        if not rows:
            return None

        points = [v for _, v in rows]
        last_val = points[-1]
        prev_val = points[-2] if len(points) >= 2 else last_val
        diff = last_val - prev_val
        pct = (diff / prev_val * 100.0) if prev_val else 0.0

        return {
            "ticker": "ECB 10Y (AAA)",
            "timeframe": "1D",
            "value": round(last_val, 2),
            "change": round(diff, 2),
            "change_pct": round(pct, 2),
            "points": [round(v, 2) for v in points],
        }
    except Exception:
        return None


def main():
    existing = {}
    try:
        with open("bonds.json", "r", encoding="utf-8") as f:
            existing = json.load(f)
    except Exception:
        existing = {}

    us_10y = fetch_1d_series("^TNX")
    eu_10y = fetch_ecb_eu10y()
    credit_spread = fetch_1d_ratio("HYG", "IEI")

    payload = {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "us10y": us_10y or existing.get("us10y") or {
            "ticker": "^TNX",
            "timeframe": "1D",
            "value": None,
            "change": 0.0,
            "change_pct": 0.0,
            "points": [],
        },
        "eu10y": eu_10y or existing.get("eu10y") or {
            "ticker": "ECB 10Y (AAA)",
            "timeframe": "1D",
            "value": None,
            "change": 0.0,
            "change_pct": 0.0,
            "points": [],
        },
        "credit_spread": credit_spread or existing.get("credit_spread") or {
            "ticker": "HYG / IEI",
            "timeframe": "1D",
            "value": None,
            "change": 0.0,
            "change_pct": 0.0,
            "points": [],
        },
    }

    with open("bonds.json", "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)


if __name__ == "__main__":
    main()
