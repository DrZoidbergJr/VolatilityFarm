#!/usr/bin/env python3
"""Compute how much of the S&P 500's market cap has reported earnings this season
and write reports/quarter_progress.csv for the Calendar section's progress bar.

Season: the calendar quarter that just ended. Its reports land during the current
calendar quarter, so on 2026-11-28 the season is "Q3 2026" and the reporting
window is 2026-10-01 .. 2026-12-31.

Data (Massive, formerly Polygon.io -- same REST paths):
  GET /v3/reference/tickers/{ticker}   market_cap per constituent
  GET /benzinga/v1/earnings            earnings dates in the reporting window
Universe: S&P 500 constituents from Wikipedia's "List of S&P 500 companies"
table; if that fetch fails, the last good copy in scripts/data/sp500_constituents.csv
is used, and every successful fetch refreshes that copy.

Output, one row per constituent (the page sums market caps itself):
  ticker,company,market_cap,report_date,status,season,window_start,window_end,as_of
  status: reported   -- earnings date in the window and on or before as_of
          scheduled  -- earnings date in the window, still ahead
          unknown    -- no earnings record in the window yet
Companies listed with several share classes (Alphabet, Fox, News Corp) are counted once: Massive
reports the whole company's market cap on each class, so only the largest class is kept.
A constituent whose market cap can't be fetched keeps its value from the
previous output (if any) so one flaky call doesn't swing the bar.

Configuration:
  MASSIVE_API_KEY    API key, sent as a Bearer token. If unset, the key is read from
                     --keys-file (default: the local Airflow keys.json, entry Benzinga/api_key,
                     the same key the notebooks pass to massive.RESTClient).
  MASSIVE_API_BASE   default https://api.polygon.io (same as news_releases_updater.py)

  python3 scripts/update_quarter_progress.py              # write reports/quarter_progress.csv
  python3 scripts/update_quarter_progress.py --date 2026-11-28 --dry-run
"""
import argparse
import csv
import datetime as dt
import html
import io
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser

import requests

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "reports", "quarter_progress.csv")
CONSTITUENTS_CACHE = os.path.join(ROOT, "scripts", "data", "sp500_constituents.csv")
WIKI_URL = "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies"
DEFAULT_KEYS_FILE = os.path.join(os.path.expanduser("~"), "airflow-local", "papermill", "notebooks", "keys.json")
USER_AGENT = "VolatilityFarm-quarter-progress/1.0 (+https://volatilityfarm.com)"
FIELDS = ["ticker", "company", "market_cap", "report_date", "status", "season", "window_start", "window_end", "as_of"]


# --------------------------------------------------------------------------- #
# Season window
# --------------------------------------------------------------------------- #
def season_for(day):
    """(label, window_start, window_end) for the season reporting during day's quarter."""
    q = (day.month - 1) // 3 + 1
    start = dt.date(day.year, 3 * (q - 1) + 1, 1)
    end = dt.date(day.year + (q == 4), (3 * q) % 12 + 1, 1) - dt.timedelta(days=1)
    prev_q, prev_y = (q - 1, day.year) if q > 1 else (4, day.year - 1)
    return "Q%d %d" % (prev_q, prev_y), start, end


# --------------------------------------------------------------------------- #
# Universe: S&P 500 constituents
# --------------------------------------------------------------------------- #
class _ConstituentsTable(HTMLParser):
    """Collects (symbol, security) from the first two cells of each row of table#constituents."""

    def __init__(self):
        super().__init__()
        self.in_table = False
        self.depth = 0
        self.row = None
        self.cell = None
        self.rows = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "table" and attrs.get("id") == "constituents":
            self.in_table, self.depth = True, 1
            return
        if not self.in_table:
            return
        if tag == "table":
            self.depth += 1
        elif tag == "tr":
            self.row = []
        elif tag in ("td", "th") and self.row is not None:
            self.cell = []

    def handle_endtag(self, tag):
        if not self.in_table:
            return
        if tag == "table":
            self.depth -= 1
            if self.depth == 0:
                self.in_table = False
        elif tag in ("td", "th") and self.cell is not None:
            self.row.append(re.sub(r"\s+", " ", "".join(self.cell)).strip())
            self.cell = None
        elif tag == "tr" and self.row is not None:
            if len(self.row) >= 2:
                self.rows.append(self.row[:2])
            self.row = None

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)


def fetch_constituents():
    try:
        resp = requests.get(WIKI_URL, headers={"User-Agent": USER_AGENT}, timeout=30)
        resp.raise_for_status()
        parser = _ConstituentsTable()
        parser.feed(resp.text)
        rows = [(sym.upper(), html.unescape(name)) for sym, name in parser.rows
                if sym.lower() != "symbol" and re.fullmatch(r"[A-Z][A-Z0-9.\-]{0,9}", sym.upper())]
        if len(rows) < 450:
            raise ValueError("only %d constituents parsed" % len(rows))
        os.makedirs(os.path.dirname(CONSTITUENTS_CACHE), exist_ok=True)
        with open(CONSTITUENTS_CACHE, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(["ticker", "company"])
            w.writerows(rows)
        return rows, "wikipedia"
    except Exception as err:
        print("WARN: constituents fetch failed (%s); using cached copy" % err, file=sys.stderr)
        with open(CONSTITUENTS_CACHE, newline="", encoding="utf-8") as f:
            return [(r["ticker"], r["company"]) for r in csv.DictReader(f)], "cache"


# --------------------------------------------------------------------------- #
# Massive API
# --------------------------------------------------------------------------- #
def api_get(session, url, params=None, tries=5):
    """GET with retries on 429/5xx (exponential backoff)."""
    for attempt in range(tries):
        resp = session.get(url, params=params, timeout=60)
        if resp.status_code == 429 or resp.status_code >= 500:
            time.sleep(min(60, 2 ** attempt * 2))
            continue
        resp.raise_for_status()
        return resp.json()
    resp.raise_for_status()
    return resp.json()


def fetch_market_cap(session, base, ticker):
    try:
        data = api_get(session, base + "/v3/reference/tickers/" + requests.utils.quote(ticker))
        cap = (data.get("results") or {}).get("market_cap")
        return ticker, float(cap) if cap else None
    except Exception as err:
        print("WARN: market cap for %s failed: %s" % (ticker, err), file=sys.stderr)
        return ticker, None


def fetch_earnings_dates(session, base, start, end):
    """{ticker: [dates]} for every earnings record dated within [start, end]."""
    url = base + "/benzinga/v1/earnings"
    params = {"date.gte": start.isoformat(), "date.lte": end.isoformat(), "limit": 1000, "sort": "date.asc"}
    out = {}
    while url:
        payload = api_get(session, url, params)
        for rec in payload.get("results", []):
            t, d = (rec.get("ticker") or "").upper(), rec.get("date") or ""
            if t and d:
                out.setdefault(t, set()).add(d)
        url, params = payload.get("next_url"), None
    return out


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #
def previous_caps():
    try:
        with open(OUT, newline="", encoding="utf-8") as f:
            return {r["ticker"]: float(r["market_cap"]) for r in csv.DictReader(f) if r.get("market_cap")}
    except (OSError, ValueError, KeyError):
        return {}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--date", help="as-of date YYYY-MM-DD (default: today, UTC)")
    ap.add_argument("--api-key", default=os.environ.get("MASSIVE_API_KEY"))
    ap.add_argument("--keys-file", default=os.environ.get("MASSIVE_KEYS_FILE", DEFAULT_KEYS_FILE),
                    help="JSON with Benzinga.api_key, used when no API key is given")
    ap.add_argument("--api-base", default=os.environ.get("MASSIVE_API_BASE", "https://api.polygon.io"))
    ap.add_argument("--workers", type=int, default=8, help="parallel market-cap requests (default 8)")
    ap.add_argument("--dry-run", action="store_true", help="print the summary, don't write the CSV")
    args = ap.parse_args()
    if not args.api_key and os.path.exists(args.keys_file):
        import json
        with open(args.keys_file, encoding="utf-8") as f:
            args.api_key = (json.load(f).get("Benzinga") or {}).get("api_key")
    if not args.api_key:
        sys.exit("ERROR: no API key. Set MASSIVE_API_KEY, pass --api-key, or provide --keys-file.")

    as_of = dt.date.fromisoformat(args.date) if args.date else dt.datetime.now(dt.timezone.utc).date()
    season, start, end = season_for(as_of)
    base = args.api_base.rstrip("/")
    session = requests.Session()
    session.headers.update({"Authorization": "Bearer " + args.api_key, "User-Agent": USER_AGENT})

    constituents, source = fetch_constituents()
    earnings = fetch_earnings_dates(session, base, start, end)
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        caps = dict(pool.map(lambda t: fetch_market_cap(session, base, t), [t for t, _ in constituents]))
    prev = previous_caps()

    rows, missing_caps = [], []
    for ticker, company in constituents:
        cap = caps.get(ticker) or prev.get(ticker)
        if not cap:
            missing_caps.append(ticker)
        # Massive writes class shares as BRK.B; Benzinga sometimes as BRK/B or BRKB.
        dates = sorted(earnings.get(ticker) or earnings.get(ticker.replace(".", "/")) or earnings.get(ticker.replace(".", "")) or [])
        past = [d for d in dates if d <= as_of.isoformat()]
        if past:
            report_date, status = past[-1], "reported"
        elif dates:
            report_date, status = dates[0], "scheduled"
        else:
            report_date, status = "", "unknown"
        rows.append({
            "ticker": ticker, "company": company, "market_cap": "%.0f" % cap if cap else "",
            "report_date": report_date, "status": status, "season": season,
            "window_start": start.isoformat(), "window_end": end.isoformat(), "as_of": as_of.isoformat(),
        })
    rows.sort(key=lambda r: -float(r["market_cap"] or 0))
    seen, unique = set(), []
    for r in rows:
        company = re.sub(r"\s*\(Class [A-Z]\)$", "", r["company"])
        if company in seen:
            continue
        seen.add(company)
        r["company"] = company
        unique.append(r)
    rows = unique

    total = sum(float(r["market_cap"] or 0) for r in rows)
    done = sum(float(r["market_cap"] or 0) for r in rows if r["status"] == "reported")
    counts = {s: sum(1 for r in rows if r["status"] == s) for s in ("reported", "scheduled", "unknown")}
    print("%s season (%s..%s), as of %s, constituents from %s" % (season, start, end, as_of, source))
    print("  %.1f%% of S&P 500 market cap reported -- %d companies: %d reported, %d scheduled, %d unknown, %d without market cap"
          % (100 * done / total if total else 0, len(rows), counts["reported"], counts["scheduled"], counts["unknown"], len(missing_caps)))
    if missing_caps:
        print("  no market cap: " + ", ".join(missing_caps[:20]) + (" ..." if len(missing_caps) > 20 else ""))
    if len(missing_caps) > len(rows) * 0.1:
        sys.exit("ERROR: market cap missing for %d of %d constituents; not writing output" % (len(missing_caps), len(rows)))

    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=FIELDS, lineterminator="\n")
    w.writeheader()
    w.writerows(rows)
    if args.dry_run:
        print(buf.getvalue()[:600])
        return
    with open(OUT, "w", newline="", encoding="utf-8") as f:
        f.write(buf.getvalue())
    print("wrote " + os.path.relpath(OUT, ROOT))


if __name__ == "__main__":
    main()
