"""Write assets/data/tickers.json: the tickers the "Request report" form accepts.

The list is every ticker with bar data in the Alpaca folder of the local Airflow pipeline. Files there are named
<TICKER>_<horizon>_bars.csv (horizon 1day / 1hour / 1min); other files (FRED series etc.) are ignored. The form
uses the list for suggestions and validation, and the vf-share Worker re-checks submissions against the published copy.

Re-run after the Alpaca universe changes, then commit assets/data/tickers.json:
    python scripts/build_tickers.py [ALPACA_DIR]
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DIR = os.path.join(os.path.expanduser("~"), "airflow-local", "papermill", "notebooks", "Data", "Alpaca")
OUT = os.path.join(ROOT, "assets", "data", "tickers.json")
FILE_RE = re.compile(r"^(?P<ticker>[A-Z][A-Z0-9.\-]*)_(?P<horizon>1day|1hour|1min)_bars\.csv$")
# Same rule as TICKER_RE in assets/js/request.js and share-worker/src/request.js.
TICKER_RE = re.compile(r"^[A-Z][A-Z0-9]{0,5}([.\-][A-Z0-9]{1,2})?$")


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_DIR
    tickers = set()
    for name in os.listdir(src):
        m = FILE_RE.match(name)
        if m:
            tickers.add(m.group("ticker"))
    bad = sorted(t for t in tickers if not TICKER_RE.match(t))
    if bad:
        print(f"skipping {len(bad)} ticker(s) the form's format rule would reject: {bad[:10]}")
    tickers = sorted(tickers - set(bad))
    if not tickers:
        sys.exit(f"no <TICKER>_<horizon>_bars.csv files found in {src}")
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        json.dump({"source": "alpaca", "count": len(tickers), "tickers": tickers}, f, separators=(",", ":"))
        f.write("\n")
    print(f"wrote {OUT}: {len(tickers)} tickers")


if __name__ == "__main__":
    main()
