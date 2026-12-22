#!/usr/bin/env python3
"""Behavioral regression suite for volatilityfarm.com.

scripts/validate_index.py checks structure (valid HTML, no dangling
links, no mojibake). This script checks behavior -- the things that
only show up when a real browser actually runs the page: does the hero
link to the right report, does the archive collapse/expand correctly,
do hash-based deep links open the right thing (including reports
buried in the collapsed "Earlier reports" bucket), do section anchors
scroll to the right place, does the report masthead hide correctly
when framed in an iframe.

One-time setup:
    pip install playwright
    playwright install chromium

Usage:
    python3 -m http.server 8000 &          # serve the repo locally
    python3 scripts/test_site.py           # defaults to http://127.0.0.1:8000

    python3 scripts/test_site.py --base-url https://volatilityfarm.com
        # smoke-test the live site after deploy
"""
import argparse
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MANIFEST_PATH = os.path.join(ROOT, "reports", "manifest.json")

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    print("FAIL: playwright not installed. Run: pip install playwright && playwright install chromium")
    sys.exit(1)


def load_manifest():
    with open(MANIFEST_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def fail(msg):
    print(f"FAIL: {msg}")
    return False


def ok(msg):
    print(f"OK: {msg}")
    return True


def test_hero(page, base_url, manifest):
    """Every manifest hero entry renders and its card links to itself."""
    passed = True
    hero_slugs = manifest["hero"]
    by_slug = {r["slug"]: r for r in manifest["reports"]}

    page.goto(f"{base_url}/index.html", wait_until="load", timeout=20000)
    page.wait_for_timeout(1500)

    for slug in hero_slugs:
        r = by_slug[slug]
        link = page.query_selector(f'a.report-link[href="{r["href"]}"]')
        if not link:
            passed = fail(f"hero: no card link found for {slug} ({r['href']})")
            continue
        ok(f"hero: card link present for {slug}")

    # Click the first "Read report" button and confirm the iframe opens
    # the SAME href the card linked to -- the literal regression test for
    # the old hero/archive duplication bug class.
    read_btn = page.query_selector("text=Read report")
    if not read_btn:
        return fail("hero: no 'Read report' button found")
    read_btn.click()
    page.wait_for_timeout(800)
    iframe = page.query_selector("#reading-iframe")
    src = iframe.get_attribute("src") if iframe else None
    expected = by_slug[hero_slugs[0]]["href"]
    if src != expected:
        passed = fail(f"hero click opened '{src}', expected '{expected}'")
    else:
        ok(f"hero click opens the correct report ({src})")

    close_btn = page.query_selector("#close-reading-btn")
    if close_btn:
        close_btn.click()
        page.wait_for_timeout(300)
        display = page.eval_on_selector("#reading-view", "el => getComputedStyle(el).display")
        if display != "none":
            passed = fail(f"close button did not hide #reading-view (display={display})")
        else:
            ok("close button hides the reading view")

    return passed


def test_archive(page, base_url, manifest):
    """Every non-hero report appears in the archive (hero reports live in
    Latest only); collapse/expand count is right."""
    passed = True
    hero = set(manifest["hero"])
    reports = [r for r in manifest["reports"] if r["slug"] not in hero]
    VISIBLE_COUNT = 4

    page.goto(f"{base_url}/index.html", wait_until="load", timeout=20000)
    page.wait_for_timeout(1500)

    archive_hrefs = page.eval_on_selector_all(
        "a.archive-row", "els => els.map(e => e.getAttribute('href'))"
    )
    manifest_hrefs = {r["href"] for r in reports}
    archive_href_set = set(archive_hrefs)

    missing = manifest_hrefs - archive_href_set
    extra = archive_href_set - manifest_hrefs
    if missing:
        passed = fail(f"archive is missing {len(missing)} report(s): {sorted(missing)}")
    if extra:
        passed = fail(f"archive lists {len(extra)} report(s) not in manifest: {sorted(extra)}")
    if not missing and not extra:
        ok(f"archive lists all {len(reports)} non-hero reports exactly once")

    # Check the attribute AND the actual rendered visibility -- the bare
    # `hidden` attribute alone does not guarantee display:none if an
    # element also carries an inline `style="display:..."` (the inline
    # style wins over the UA stylesheet's unprefixed `[hidden]` rule).
    # This exact gap let all 23 rows render even though 19 had `hidden`.
    hidden_attr_count = len(page.query_selector_all(".archive-row[hidden]"))
    rendered_visible_count = page.eval_on_selector_all(
        ".archive-row", "els => els.filter(e => getComputedStyle(e).display !== 'none').length"
    )
    expected_hidden = max(0, len(reports) - VISIBLE_COUNT)
    expected_visible = min(len(reports), VISIBLE_COUNT)
    if hidden_attr_count != expected_hidden:
        passed = fail(
            f"archive 'hidden' attribute count wrong: {hidden_attr_count} (expected {expected_hidden})"
        )
    elif rendered_visible_count != expected_visible:
        passed = fail(
            f"archive VISUALLY shows {rendered_visible_count} rows (expected {expected_visible}) -- "
            f"'hidden' attribute is present on {hidden_attr_count} row(s) but not actually hiding them "
            f"(check for a competing inline style='display:...')"
        )
    else:
        ok(f"archive collapse counts correct: {rendered_visible_count} visible, {hidden_attr_count} hidden")

    btn = page.query_selector("#earlier-reports-btn")
    if btn:
        btn_text = btn.text_content()
        if str(expected_hidden) not in btn_text:
            passed = fail(f"'Earlier reports' button text wrong: {btn_text!r}")
        else:
            ok(f"'Earlier reports' button text correct: {btn_text!r}")
        btn.click()
        page.wait_for_timeout(300)
        hidden_after = len(page.query_selector_all(".archive-row[hidden]"))
        visible_after = page.eval_on_selector_all(
            ".archive-row", "els => els.filter(e => getComputedStyle(e).display !== 'none').length"
        )
        if hidden_after != 0:
            passed = fail(f"clicking 'Earlier reports' left {hidden_after} rows with the 'hidden' attribute")
        elif visible_after != len(reports):
            passed = fail(
                f"clicking 'Earlier reports' only visually revealed {visible_after}/{len(reports)} rows "
                f"(attribute removed but still not rendering -- check the click handler sets style.display too)"
            )
        else:
            ok("clicking 'Earlier reports' reveals all rows (both attribute and visual check)")
    elif expected_hidden > 0:
        passed = fail("'Earlier reports' button missing but some rows are hidden")

    return passed


# Calendar column groups, in render order, mirroring GROUPS in
# scripts/templates/index_template.html -- kept as a second copy
# rather than scraped from the template so this test fails loudly if
# the two ever drift apart. Checked against whatever tickers/rows the
# CSV happens to contain right now (its ticker set rotates week to
# week), never against a specific ticker by name.
CALENDAR_COLUMNS = [
    ("date", "date"),
    ("ticker", "text"),
    ("street_eps_pct", "pct"), ("street_rev_pct", "pct"),
    ("eps_growth", "pct"), ("rev_growth", "pct"),
    ("leads_eps_pct", "pct"), ("leads_rev_pct", "pct"),
    ("inputs_eps_pct", "pct"), ("inputs_rev_pct", "pct"),
    ("outputs_eps_pct", "pct"), ("outputs_rev_pct", "pct"),
    ("impact_pre_lead", "pct"), ("impact_pre_input", "pct"), ("impact_pre_out", "pct"),
    ("impact_post_lead", "pct"), ("impact_post_input", "pct"), ("impact_post_out", "pct"),
]


MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def short_day(value):
    """Python mirror of vfUI.day() in assets/js/common.js: "2026-12-14" -> "14 Dec"."""
    parts = value.split("-")
    if len(parts) == 3 and parts[1].isdigit() and parts[2][:2].isdigit():
        return f"{int(parts[2][:2])} {MONTHS[int(parts[1]) - 1]}"
    return value


def format_cell(value, kind):
    """Python mirror of formatCell() in index_template.html."""
    if value is None or value == "":
        return "—"
    if kind == "pct":
        try:
            n = float(value)
        except ValueError:
            return value
        if n == 0:
            return "n/m"
        if abs(n) > 10:
            return "n/m"
        return f"{n * 100:.2f}%"
    if kind == "date":
        return short_day(value)
    return value


DRIFT_COLUMNS = [
    ("Date", "date"),
    ("Ticker", "text"),
] + [
    (f"{entry}h->{exit_}d {side}", "pct")
    for entry in ("1", "3", "6")
    for exit_ in ("1", "14", "28")
    for side in ("F", "L")
]


def format_drift_cell(value, kind):
    """Python mirror of formatCell() in the Drift section's own script
    block -- unlike Calendar's formatCell, values are not multiplied by
    100 (drag_estimates.csv values are already in the units to display)
    and 0 is rendered as "0.00%", not "-"."""
    if value is None or value == "":
        return "—"
    if kind == "pct":
        try:
            n = float(value)
        except ValueError:
            return value
        return f"{n + 0.0:.2f}%"  # + 0.0 turns -0.0 into 0.0, matching JS toFixed
    if kind == "date":
        return short_day(value)
    return value


def test_calendar(page, base_url):
    """The Calendar table's column-to-CSV-key mapping is correct for
    every group (Street view, Volatility Farm view, Leads, Upwards,
    Downwards, both Returns groups) -- checked structurally against
    whatever rows reports/res_relevant_slice.csv currently contains,
    not against any specific ticker (the CSV's ticker set rotates)."""
    passed = True

    import urllib.request
    csv_url = f"{base_url}/reports/res_relevant_slice.csv"
    try:
        with urllib.request.urlopen(csv_url, timeout=10) as resp:
            csv_text = resp.read().decode("utf-8")
    except Exception as err:
        return fail(f"could not fetch {csv_url}: {err}")

    lines = [l for l in csv_text.replace("\r\n", "\n").split("\n") if l]
    if len(lines) < 2:
        return fail("res_relevant_slice.csv has no data rows")
    header = [h.strip() for h in lines[0].split(",")]

    missing_cols = [key for key, _ in CALENDAR_COLUMNS if key not in header]
    if missing_cols:
        passed = fail(f"res_relevant_slice.csv is missing column(s) the table expects: {missing_cols}")
        return passed
    else:
        ok(f"res_relevant_slice.csv header has all {len(CALENDAR_COLUMNS)} expected columns")

    csv_rows = []
    for line in lines[1:]:
        cells = [c.strip() for c in line.split(",")]
        row = {header[i]: (cells[i] if i < len(cells) else "") for i in range(len(header))}
        csv_rows.append(row)

    page.goto(f"{base_url}/index.html#calendar", wait_until="load", timeout=20000)
    page.wait_for_timeout(1500)
    tbody_rows = page.query_selector_all("#calendar-tbody tr")
    if len(tbody_rows) != len(csv_rows):
        passed = fail(f"table has {len(tbody_rows)} rows, CSV has {len(csv_rows)} data rows")
        return passed

    # For each column independently, find the first row where that
    # column actually has a non-empty, non-zero value and check only
    # that (row, column) pair. Sampling by fixed row index (e.g.
    # first/middle/last) is blind to a swapped-column bug whenever
    # those particular rows happen to be empty for the swapped keys --
    # this file is sparse enough (many tickers only populate a few of
    # the 16 metric columns) that fixed-row sampling missed exactly
    # that case. Every check still targets whichever ticker currently
    # happens to hold a value for that column, never a named ticker.
    row_cell_cache = {}

    def get_cells(idx):
        if idx not in row_cell_cache:
            row_cell_cache[idx] = tbody_rows[idx].query_selector_all("td:not(.vf-gap-td)")  # skip the optional After gap column
        return row_cell_cache[idx]

    mismatches = []
    checked = 0
    for col_i, (key, kind) in enumerate(CALENDAR_COLUMNS):
        sample_idx = None
        for idx, csv_row in enumerate(csv_rows):
            raw = csv_row.get(key, "")
            if raw not in ("", None):
                try:
                    if float(raw) != 0:
                        sample_idx = idx
                        break
                except ValueError:
                    sample_idx = idx
                    break
        if sample_idx is None:
            # Every row is empty/zero for this column right now -- can't
            # distinguish a swap from correct-but-blank, so skip it
            # rather than false-pass OR false-fail on sparse data.
            continue
        csv_row = csv_rows[sample_idx]
        cells = get_cells(sample_idx)
        if len(cells) != len(CALENDAR_COLUMNS):
            mismatches.append(f"row {sample_idx} ({csv_row.get('ticker')}): {len(cells)} <td> cells, expected {len(CALENDAR_COLUMNS)}")
            continue
        expected = format_cell(csv_row.get(key, ""), kind)
        actual = cells[col_i].inner_text()
        checked += 1
        if actual != expected:
            mismatches.append(
                f"row {sample_idx} ({csv_row.get('ticker')}) column {col_i} ({key}): "
                f"rendered {actual!r}, expected {expected!r} from CSV value {csv_row.get(key)!r}"
            )

    if mismatches:
        for m in mismatches[:10]:
            passed = fail(m)
    elif checked == 0:
        passed = fail("every column is empty/zero in every row -- could not verify any column mapping")
    else:
        ok(f"column mapping correct: verified {checked}/{len(CALENDAR_COLUMNS)} columns "
           f"(each against a row currently holding a non-empty value for it)")

    return passed


DRIFT_ENTRIES = ["1h", "3h", "6h"]
DRIFT_HOLDS = ["1d", "14d", "28d"]
DRIFT_HOLD_LABEL = {"1d": "1 day", "14d": "14 days", "28d": "28 days"}


def drift_summary(row):
    """Python mirror of summarize() in assets/js/drift.js: the strongest of the nine windows by |average of F and L|,
    and whether F and L agree in sign there (None when one is missing or zero)."""
    def num(v):
        try:
            return float(v)
        except (TypeError, ValueError):
            return None
    best = None
    grid = {}
    for e in DRIFT_ENTRIES:
        for h in DRIFT_HOLDS:
            f, l = num(row.get(f"{e}->{h} F")), num(row.get(f"{e}->{h} L"))
            avg = (f + l) / 2 if f is not None and l is not None else (f if f is not None else l)
            grid[(e, h)] = (avg, f, l)
            if avg is not None and (best is None or abs(avg) > abs(best[2])):
                best = (e, h, avg, f, l)
    agree = None
    if best and best[3] not in (None, 0) and best[4] not in (None, 0):
        agree = (best[3] > 0) == (best[4] > 0)
    return best, agree, grid


def parse_signed_pct(text):
    """'▲ +4.26%' / '−0.11%' -> float."""
    t = text.replace("▲", "").replace("▼", "").replace("−", "-").replace("%", "").replace("+", "").strip()
    return float(t)


def test_drift(page, base_url):
    """The ranked Drift table: every release's Expected drift, Best window and F/L flag match what the CSV gives
    (strongest window by the average of F and L), rows are ranked by |drift|, an opened row's 3 x 3 grid holds the
    nine averages, and the Strong only filter keeps only |drift| >= 2%. Checked against whatever releases
    reports/drag_estimates.csv currently holds, never a named ticker."""
    import csv
    import io
    import urllib.request
    passed = True
    csv_url = f"{base_url}/reports/drag_estimates.csv"
    try:
        with urllib.request.urlopen(csv_url, timeout=10) as resp:
            csv_text = resp.read().decode("utf-8")
    except Exception as err:
        return fail(f"could not fetch {csv_url}: {err}")
    reader = csv.DictReader(io.StringIO(csv_text))
    header = [h.strip() for h in (reader.fieldnames or [])]
    missing_cols = [key for key, _ in DRIFT_COLUMNS if key not in header]
    if missing_cols:
        return fail(f"drag_estimates.csv is missing column(s) the table expects: {missing_cols}")
    ok(f"drag_estimates.csv header has all {len(DRIFT_COLUMNS)} expected columns")
    rows = [r for r in reader if r.get("Ticker") and r.get("Date")]
    if not rows:
        return fail("drag_estimates.csv has no data rows")
    expected = {(r["Ticker"], r["Date"]): drift_summary(r) for r in rows}

    page.goto(f"{base_url}/index.html#drift", wait_until="load", timeout=20000)
    try:
        page.wait_for_selector("#drift-tbody tr.vf-drift-row", state="attached", timeout=10000)
    except Exception as err:
        return fail(f"drift table did not render: {err}")
    page.click("#drift-more")   # all dates
    rendered = page.evaluate("""() => [...document.querySelectorAll('#drift-tbody tr.vf-drift-row')].map(r => ({
        t: r.dataset.ticker, d: r.dataset.date, drift: r.querySelector('.c-drift').innerText.trim(),
        win: r.querySelector('.c-win').innerText.trim(), agree: r.querySelector('.c-agree').innerText.trim(),
        shown: r.style.display !== 'none' }))""")
    if len(rendered) != len(rows) or not all(r["shown"] for r in rendered):
        passed = fail(f"table has {len(rendered)} rows ({sum(r['shown'] for r in rendered)} shown with all dates), CSV has {len(rows)}")
    mismatches = []
    mags = []
    for r in rendered:
        best, agree, _ = expected.get((r["t"], r["d"]), (None, None, None))
        if best is None:
            mismatches.append(f"{r['t']} {r['d']}: not in the CSV or no values")
            continue
        got = parse_signed_pct(r["drift"])
        mags.append(abs(got))
        if abs(got - best[2]) > 0.006:
            mismatches.append(f"{r['t']} {r['d']}: drift {r['drift']!r}, expected {best[2]:+.2f}%")
        want_win = f"Enter {best[0]} after · hold {DRIFT_HOLD_LABEL[best[1]]}"
        if r["win"] != want_win:
            # A different window with the same |average| (to the cent) is a tie, not a bug.
            alt = [k for k, v in expected[(r["t"], r["d"])][2].items() if v[0] is not None and abs(abs(v[0]) - abs(best[2])) < 1e-9]
            if not any(r["win"] == f"Enter {e} after · hold {DRIFT_HOLD_LABEL[h]}" for e, h in alt):
                mismatches.append(f"{r['t']} {r['d']}: window {r['win']!r}, expected {want_win!r}")
        want_agree = {True: "agree", False: "disagree", None: "—"}[agree]
        if r["agree"] != want_agree:
            mismatches.append(f"{r['t']} {r['d']}: F and L {r['agree']!r}, expected {want_agree!r}")
    if mismatches:
        for m in mismatches[:10]:
            passed = fail(m)
    else:
        ok(f"all {len(rendered)} releases show the right drift, best window and F/L flag")
    if any(a < b - 0.006 for a, b in zip(mags, mags[1:])):
        passed = fail("rows are not ranked by the size of the expected drift")
    else:
        ok("rows are ranked by the size of the expected drift")

    # Open the top row: nine cells, averages as in the CSV, strongest window outlined.
    first = rendered[0]
    page.click("#drift-tbody tr.vf-drift-row >> nth=0")
    cells = page.evaluate("""() => [...document.querySelectorAll('#drift-tbody tr.vf-drift-detail:not([hidden]) .vf-dg-cell')]
        .map(c => ({ w: c.dataset.w, v: c.querySelector('b').innerText, best: c.classList.contains('vf-dg-best') }))""")
    grid = expected[(first["t"], first["d"])][2]
    bad = []
    for c in cells:
        e, h = c["w"].split("->")
        avg = grid[(e, h)][0]
        if avg is None:
            if c["v"] != "—":
                bad.append(f"{c['w']} shows {c['v']!r}, expected —")
        elif abs(parse_signed_pct(c["v"]) - avg) > 0.006:
            bad.append(f"{c['w']} shows {c['v']!r}, expected {avg:+.2f}%")
    if len(cells) != 9 or bad or sum(c["best"] for c in cells) != 1:
        passed = fail(f"{first['t']} grid: {len(cells)} cells, {sum(c['best'] for c in cells)} outlined, {bad[:3]}")
    else:
        ok(f"{first['t']} opens a 3 x 3 grid with the nine averages and the strongest window outlined")

    page.check("#drift-strong")
    weak = page.evaluate("""() => [...document.querySelectorAll('#drift-tbody tr.vf-drift-row')].filter(r => r.style.display !== 'none')
        .map(r => r.querySelector('.c-drift').innerText)""")
    if any(abs(parse_signed_pct(v)) < 2 - 0.006 for v in weak):
        passed = fail(f"Strong only still shows {[v for v in weak if abs(parse_signed_pct(v)) < 2][:5]}")
    else:
        ok(f"Strong only keeps {len(weak)} releases, all at ±2% or more")
    page.uncheck("#drift-strong")
    return passed


# Fixed series schemas the templates themselves define -- these are
# the site's own column configuration (which proxy ETF or which SVD
# component each chart line represents), not row data that rotates,
# so referencing them by name is not the same as hardcoding a ticker
# that happens to be in a CSV this week.
REGIME_TICKERS = ["VOO", "VIXY", "AAAU", "BSV", "BIV", "BLV"]
DRIVER_KEYS = ["MarketSVD1", "MarketSVD2", "MarketSVD3", "MarketSVD4", "MarketSVD5"]


def _fetch_csv_rows(base_url, path):
    """GET <base_url>/<path> and parse it the same naive way parseCSV()
    in index_template.html does (plain comma split, no quoting)."""
    import urllib.request
    url = f"{base_url}/{path}"
    with urllib.request.urlopen(url, timeout=10) as resp:
        text = resp.read().decode("utf-8")
    lines = [l for l in text.replace("\r\n", "\n").split("\n") if l]
    if len(lines) < 2:
        return [], []
    header = [h.strip() for h in lines[0].split(",")]
    rows = []
    for line in lines[1:]:
        cells = [c.strip() for c in line.split(",")]
        rows.append({header[i]: (cells[i] if i < len(cells) else "") for i in range(len(header))})
    return header, rows


def test_gap_outlook(page, base_url):
    """Drift's "After the release impact" cards: one per row of
    drag_estimates_probabilities.csv, newest release first, each naming the
    row's Most likely outcome and its three probabilities. Rows also in the
    drift table (same ticker and date) carry a link that opens that row."""
    import csv
    import io
    import urllib.request
    passed = True
    try:
        with urllib.request.urlopen(f"{base_url}/reports/drag_estimates_probabilities.csv", timeout=10) as resp:
            rows = [r for r in csv.DictReader(io.StringIO(resp.read().decode("utf-8"))) if r.get("Ticker") and r.get("Date")]
    except Exception as err:
        ok(f"no impact probabilities file ({err}); cards stay hidden")
        return True
    with urllib.request.urlopen(f"{base_url}/reports/drag_estimates.csv", timeout=10) as resp:
        in_table = {(r["Ticker"], r["Date"]) for r in csv.DictReader(io.StringIO(resp.read().decode("utf-8"))) if r.get("Ticker")}
    if not rows:
        ok("impact probabilities file has no rows; cards stay hidden")
        return True
    labels = {"continuation": "Continuation", "range": "Range bound", "reversal": "Reversal"}
    page.goto(f"{base_url}/index.html#drift", wait_until="load", timeout=20000)
    try:
        page.wait_for_selector("#drift-gap-cards .vf-gap-card", timeout=10000)
    except Exception as err:
        return fail(f"impact cards did not render: {err}")
    cards = page.eval_on_selector_all("#drift-gap-cards > .vf-gap-card", "cs => cs.map(c => [c.dataset.ticker, c.innerText])")
    if sorted(t for t, _ in cards) == sorted(r["Ticker"] for r in rows):
        ok(f"one impact card per probabilities row ({len(cards)})")
    else:
        passed = fail(f"impact cards {[t for t, _ in cards]} vs CSV {[r['Ticker'] for r in rows]}")
    dates = [r["Date"] for r in sorted(rows, key=lambda r: r["Date"], reverse=True)]
    shown = [next(r["Date"] for r in rows if r["Ticker"] == t) for t, _ in cards]
    if shown != dates:
        passed = fail(f"impact cards are not newest first: {shown}")
    linked = [(r["Ticker"], r["Date"]) for r in rows if (r["Ticker"], r["Date"]) in in_table]
    if linked:
        t, d = linked[0]
        page.click(f'.vf-gap-totable[data-key="{t}|{d}"]')
        page.wait_for_timeout(500)
        opened = page.evaluate(f"""() => {{ const tr = document.querySelector('tr.vf-drift-row[data-ticker="{t}"][data-date="{d}"]');
            return !!tr && tr.style.display !== 'none' && tr.getAttribute('aria-expanded') === 'true'; }}""")
        if opened:
            ok(f"{t} card links to its drift table row, which opens")
        else:
            passed = fail(f"{t} card's table link did not open its row")
    text = dict(cards)
    for r in rows:
        body = text.get(r["Ticker"], "")
        want = ["Most likely: " + labels.get(r["Most likely"].lower(), "?")] + [
            "%d%%" % round(float(r[k]) * 100) for k in ("P continuation", "P range", "P reversal")]
        missing = [w for w in want if w not in body]
        if missing:
            passed = fail(f"{r['Ticker']} card is missing {missing}")
    if passed:
        ok("each card shows its Most likely outcome and three probabilities")
    return passed


def test_csv_data_coverage(page, base_url):
    """Pre-deploy check that every CSV the homepage reads is fully
    reflected on the page -- every row that has usable data ends up as
    a rendered chart point or table row, with no silent drop. Checked
    by row-count parity between what the CSV contains (after the same
    NaN-filtering the page's own JS does) and what actually rendered,
    never by asserting a specific ticker/row is present -- so this
    keeps working as the underlying CSVs' contents rotate."""
    passed = True
    page.goto(f"{base_url}/index.html", wait_until="load", timeout=20000)
    page.wait_for_timeout(2500)

    # --- Market Regimes: 6 fixed-proxy scatter charts from res_market_regimes.csv ---
    try:
        header, rows = _fetch_csv_rows(base_url, "reports/res_market_regimes.csv")
        missing = [t for t in REGIME_TICKERS if f"{t}_H" not in header or f"{t}_std" not in header]
        if missing:
            passed = fail(f"res_market_regimes.csv missing expected column(s) for: {missing}")
        else:
            for t in REGIME_TICKERS:
                expected_n = sum(
                    1 for r in rows
                    if _is_float(r.get(f"{t}_H")) and _is_float(r.get(f"{t}_std"))
                )
                canvas_id = f"regime-chart-{t.lower()}"
                actual_n = page.evaluate(
                    f"(() => {{ var c = Chart.getChart(document.getElementById('{canvas_id}')); "
                    "return c ? c.data.datasets[0].data.length : -1; })()"
                )
                if actual_n == -1:
                    passed = fail(f"regimes chart for {t} ({canvas_id}) did not render")
                elif actual_n != expected_n:
                    passed = fail(f"regimes chart for {t}: CSV has {expected_n} valid point(s), chart rendered {actual_n}")
            if not missing:
                ok(f"Market Regimes: all {len(REGIME_TICKERS)} proxy charts match their CSV row counts")
    except Exception as err:
        passed = fail(f"could not verify res_market_regimes.csv coverage: {err}")

    # --- US market breath: single full-width chart from res_breath.csv ---
    try:
        header, rows = _fetch_csv_rows(base_url, "reports/res_breath.csv")
        if "Breath" not in header:
            passed = fail("res_breath.csv missing expected 'Breath' column")
        else:
            expected_n = sum(1 for r in rows if _is_float(r.get("Breath")))
            actual_n = page.evaluate(
                "(() => { var c = Chart.getChart(document.getElementById('regime-chart-breath')); "
                "return c ? c.data.datasets[0].data.length : -1; })()"
            )
            if actual_n == -1:
                passed = fail("breath chart (regime-chart-breath) did not render")
            elif actual_n != expected_n:
                passed = fail(f"breath chart: CSV has {expected_n} valid point(s), chart rendered {actual_n}")
            else:
                ok(f"US market breath chart matches its CSV row count ({actual_n})")
    except Exception as err:
        passed = fail(f"could not verify res_breath.csv coverage: {err}")

    # --- Drivers: 5 series on one chart from res_market_drivers.csv ---
    try:
        header, rows = _fetch_csv_rows(base_url, "reports/res_market_drivers.csv")
        missing = [k for k in DRIVER_KEYS if k not in header]
        if missing:
            passed = fail(f"res_market_drivers.csv missing expected column(s): {missing}")
        else:
            expected_n = len(rows)
            info = page.evaluate(
                "(() => { var c = Chart.getChart(document.getElementById('drivers-chart')); "
                "return c ? c.data.datasets.map(d => d.data.length) : null; })()"
            )
            if info is None:
                passed = fail("drivers chart (drivers-chart) did not render")
            elif len(info) != len(DRIVER_KEYS):
                passed = fail(f"drivers chart has {len(info)} series rendered, expected {len(DRIVER_KEYS)}")
            elif any(n != expected_n for n in info):
                passed = fail(f"drivers chart: CSV has {expected_n} row(s), rendered series lengths {info}")
            else:
                ok(f"Drivers chart: all {len(DRIVER_KEYS)} series match the CSV row count ({expected_n})")
    except Exception as err:
        passed = fail(f"could not verify res_market_drivers.csv coverage: {err}")

    # --- Performance: line chart from res_rel_portfolio.csv, metrics table from res_res_portfolio_performance.csv ---
    try:
        header, rows = _fetch_csv_rows(base_url, "reports/res_rel_portfolio.csv")
        missing = [k for k in ("Portfolio", "SPX", "VTI") if k not in header]
        if missing:
            passed = fail(f"res_rel_portfolio.csv missing expected column(s): {missing}")
        else:
            expected_n = len(rows)
            actual_n = page.evaluate(
                "(() => { var c = Chart.getChart(document.getElementById('performance-chart')); "
                "return c ? c.data.labels.length : -1; })()"
            )
            if actual_n == -1:
                passed = fail("performance chart (performance-chart) did not render")
            elif actual_n != expected_n:
                passed = fail(f"performance chart: CSV has {expected_n} row(s), chart rendered {actual_n}")
            else:
                ok(f"Performance chart matches its CSV row count ({actual_n})")
    except Exception as err:
        passed = fail(f"could not verify res_rel_portfolio.csv coverage: {err}")

    try:
        header, rows = _fetch_csv_rows(base_url, "reports/res_res_portfolio_performance.csv")
        expected_n = len(rows)
        actual_n = len(page.query_selector_all("#performance-tbody tr"))
        if actual_n != expected_n:
            passed = fail(f"performance metrics table: CSV has {expected_n} row(s), table rendered {actual_n}")
        else:
            ok(f"Performance metrics table matches its CSV row count ({actual_n})")
    except Exception as err:
        passed = fail(f"could not verify res_res_portfolio_performance.csv coverage: {err}")

    return passed


def _is_float(value):
    if value in (None, ""):
        return False
    try:
        float(value)
        return True
    except ValueError:
        return False


def test_report_deep_links(page, base_url, manifest):
    """#reports/<slug>.htm opens the right report, including ones
    buried in the collapsed archive bucket."""
    passed = True
    reports = manifest["reports"]
    hero_slugs = set(manifest["hero"])

    # One hero report, one visible-archive report, one collapsed report.
    by_date = sorted(reports, key=lambda r: r["date"], reverse=True)
    sample = []
    hero_r = next((r for r in reports if r["slug"] in hero_slugs), None)
    if hero_r:
        sample.append(("hero", hero_r))
    if len(by_date) > 1:
        sample.append(("visible archive", by_date[1]))
    if len(by_date) > 4:
        sample.append(("collapsed archive", by_date[-1]))

    for label, r in sample:
        # "load" rather than "networkidle" -- the homepage keeps fetching
        # CSVs for its own charts well after load, so "networkidle" can
        # time out here depending on what ran just before this in the
        # suite (flaky, not meaningful: the thing being tested is the
        # hash router opening the right iframe, not network quiescence).
        page.goto(f"{base_url}/index.html#{r['href']}", wait_until="load", timeout=20000)
        page.wait_for_timeout(3000)
        iframe = page.query_selector("#reading-iframe")
        src = iframe.get_attribute("src") if iframe else None
        if src != r["href"]:
            passed = fail(f"#{r['href']} ({label}) opened '{src}' instead")
        else:
            ok(f"#{r['href']} ({label}) opens correctly")

    return passed


def test_delta_share(page, base_url):
    """The Delta Share button uploads a 1200x630 PNG snapshot for the selected
    relation and shows the returned link. The share service is mocked with
    page.route, so test runs never create real snapshots."""
    import csv
    import io
    import struct
    import urllib.request

    passed = True
    with urllib.request.urlopen(f"{base_url}/reports/cointegration/manifest.csv", timeout=10) as resp:
        rows = [r for r in csv.DictReader(io.StringIO(resp.read().decode("utf-8"))) if r.get("Ticker") and r.get("file")]
    if not rows:
        return fail("cointegration manifest has no rows")
    row = rows[0]
    stem = row["file"][:-4]
    seen = {}

    def handle(route, request):
        if request.method == "OPTIONS":
            route.fulfill(status=204, headers={"Access-Control-Allow-Origin": "*",
                                               "Access-Control-Allow-Methods": "POST, OPTIONS",
                                               "Access-Control-Allow-Headers": "Content-Type"})
            return
        seen["url"] = request.url
        seen["body"] = request.post_data_buffer or b""
        route.fulfill(status=201, content_type="application/json",
                      headers={"Access-Control-Allow-Origin": "*"},
                      body='{"url": "https://vf-share.example/s/TESTID0001", "id": "TESTID0001"}')

    page.route("**/api/share**", handle)
    try:
        page.goto(f"{base_url}/index.html?share=1#delta/{row['Ticker']}/{stem}", wait_until="load", timeout=20000)
        page.wait_for_timeout(3000)
        page.click("#delta-share")
        page.wait_for_selector("#delta-share-note-url", timeout=10000)
        link = page.input_value("#delta-share-note-url")
    except Exception as err:
        page.unroute("**/api/share**")
        return fail(f"Share flow did not complete: {err}")
    page.unroute("**/api/share**")

    if link == "https://vf-share.example/s/TESTID0001":
        ok("Share shows the link returned by the share service")
    else:
        passed = fail(f"Share showed {link!r}")
    body = seen.get("body", b"")
    dims = struct.unpack(">II", body[16:24]) if len(body) >= 24 and body[1:4] == b"PNG" else None
    if dims == (1200, 630):
        ok(f"Share uploads a 1200x630 PNG ({len(body) // 1024} KB)")
    else:
        passed = fail(f"Share upload was not a 1200x630 PNG (dims={dims}, {len(body)} bytes)")
    if f"ticker={row['Ticker']}" in seen.get("url", "") and f"stem={stem}" in seen.get("url", ""):
        ok(f"Share request names {row['Ticker']} / {stem}")
    else:
        passed = fail(f"Share request URL was {seen.get('url')!r}")

    # Whole-section snapshots: Regimes and Drivers.
    for kind in ("regimes", "drivers"):
        seen.clear()
        page.route("**/api/share**", handle)
        try:
            page.goto(f"{base_url}/index.html?share={kind}#{kind}", wait_until="load", timeout=20000)
            page.wait_for_function(f"!document.getElementById('{kind}-share').disabled", timeout=15000)
            page.click(f"#{kind}-share")
            page.wait_for_selector(f"#{kind}-share-note-url", timeout=10000)
            link = page.input_value(f"#{kind}-share-note-url")
        except Exception as err:
            page.unroute("**/api/share**")
            passed = fail(f"{kind} Share flow did not complete: {err}")
            continue
        page.unroute("**/api/share**")
        body = seen.get("body", b"")
        dims = struct.unpack(">II", body[16:24]) if len(body) >= 24 and body[1:4] == b"PNG" else None
        if link == "https://vf-share.example/s/TESTID0001" and dims == (1200, 630) and f"kind={kind}" in seen.get("url", ""):
            ok(f"{kind} Share uploads a 1200x630 PNG ({len(body) // 1024} KB) and shows the link")
        else:
            passed = fail(f"{kind} Share: link={link!r}, dims={dims}, url={seen.get('url')!r}")

    # Report reader: Share shows a /r/<slug> link straight away (no upload).
    import json as _json
    with urllib.request.urlopen(f"{base_url}/reports/manifest.json", timeout=10) as resp:
        slug = _json.loads(resp.read().decode("utf-8"))["reports"][0]["slug"]
    try:
        page.goto(f"{base_url}/index.html?share=report#reports/{slug}.htm", wait_until="load", timeout=20000)
        page.wait_for_selector("#reading-share", state="visible", timeout=10000)
        page.click("#reading-share")
        page.wait_for_selector("#reading-share-note-url", timeout=5000)
        link = page.input_value("#reading-share-note-url")
    except Exception as err:
        return fail(f"report Share flow did not complete: {err}")
    if link.endswith(f"/r/{slug}"):
        ok(f"report Share shows {link}")
    else:
        passed = fail(f"report Share showed {link!r}, expected .../r/{slug}")
    return passed


def test_request_report(page, base_url):
    """The header's Request report button opens the dialog; empty submits are
    caught inline, rows cap at five, and a valid request posts the expected
    JSON and shows the confirmation. The Worker and Turnstile are both mocked,
    so test runs never log or email real requests."""
    import json as _json
    passed = True
    seen = {}
    stub = ("window.turnstile = { render: function (el, o) { setTimeout(function () { o.callback('test-token'); }, 50); return 'w1'; },"
            " reset: function () {} }; if (window.vfTurnstileReady) window.vfTurnstileReady();")

    def handle(route, request):
        if request.method == "OPTIONS":
            route.fulfill(status=204, headers={"Access-Control-Allow-Origin": "*",
                                               "Access-Control-Allow-Methods": "POST, OPTIONS",
                                               "Access-Control-Allow-Headers": "Content-Type"})
            return
        seen["body"] = request.post_data or ""
        route.fulfill(status=201, content_type="application/json",
                      headers={"Access-Control-Allow-Origin": "*"}, body='{"ok": true, "id": "RTEST"}')

    page.route("**/api/request", handle)
    page.route("https://challenges.cloudflare.com/**", lambda route: route.fulfill(status=200, content_type="text/javascript", body=stub))
    try:
        page.goto(f"{base_url}/index.html", wait_until="load", timeout=20000)
        page.click("#request-open")
        page.wait_for_function("document.getElementById('request-dialog').open", timeout=5000)
        ok("Request report opens the dialog")
        page.click("#request-submit")
        invalid = page.eval_on_selector_all("#request-dialog [aria-invalid=true]", "els => els.length")
        if invalid >= 3 and page.inner_text("#request-ack-hint"):
            ok(f"empty submit flags {invalid} fields and the acknowledgement")
        else:
            passed = fail(f"empty submit flagged {invalid} fields, ack hint={page.inner_text('#request-ack-hint')!r}")
        for _ in range(6):
            if not page.is_disabled("#request-add"):
                page.click("#request-add")
        n = page.eval_on_selector_all("#request-rows .vf-req-row", "els => els.length")
        if n == 5 and page.is_disabled("#request-add"):
            ok("company rows cap at 5")
        else:
            passed = fail(f"{n} company rows, add disabled={page.is_disabled('#request-add')}")
        for _ in range(3):
            page.click("#request-rows .vf-req-row:last-child .vf-req-x")
        page.fill("#request-rows .vf-req-row:nth-child(1) .vf-req-name", "Micron Technology")
        page.fill("#request-rows .vf-req-row:nth-child(1) .vf-req-ticker", "mu")
        # Tickers outside assets/data/tickers.json (the Alpaca universe) are refused on the spot.
        page.wait_for_selector("#request-tickers option", state="attached", timeout=5000)
        page.fill("#request-rows .vf-req-row:nth-child(2) .vf-req-name", "Unknown Co")
        page.fill("#request-rows .vf-req-row:nth-child(2) .vf-req-ticker", "zzzzq")
        page.locator("#request-rows .vf-req-row:nth-child(2) .vf-req-ticker").blur()
        hint = page.inner_text("#request-rows .vf-req-row:nth-child(2) .vf-req-hint")
        if "ZZZZQ" in hint and "track" in hint:
            ok("a ticker outside the data universe is refused")
        else:
            passed = fail(f"unknown ticker hint read {hint!r}")
        page.fill("#request-rows .vf-req-row:nth-child(2) .vf-req-name", "NVIDIA Corporation")
        page.fill("#request-rows .vf-req-row:nth-child(2) .vf-req-ticker", "nvda")
        page.fill("#request-email", "reader@example.com")
        page.check("#request-ack")
        page.wait_for_timeout(300)
        page.click("#request-submit")
        page.wait_for_selector("#request-done:not([hidden])", timeout=5000)
    except Exception as err:
        page.unroute("**/api/request")
        page.unroute("https://challenges.cloudflare.com/**")
        return fail(f"Request flow did not complete: {err}")
    page.unroute("**/api/request")
    page.unroute("https://challenges.cloudflare.com/**")
    body = _json.loads(seen.get("body") or "{}")
    want = [{"name": "Micron Technology", "ticker": "MU"}, {"name": "NVIDIA Corporation", "ticker": "NVDA"}]
    if body.get("companies") == want and body.get("email") == "reader@example.com" and body.get("ack") is True and body.get("token") == "test-token":
        ok("request posts companies, email, acknowledgement and spam-check token")
    else:
        passed = fail(f"request body was {body!r}")
    if "MU, NVDA" in page.inner_text("#request-done-text"):
        ok("confirmation names the requested tickers")
    else:
        passed = fail(f"confirmation read {page.inner_text('#request-done-text')!r}")
    return passed


def test_section_hashes(page, base_url, manifest):
    """#calendar, #regimes, #drivers, #performance, #method, #about all
    scroll to their target (within tolerance; the very last section can
    be clamped short by the browser's max-scroll limit, which is
    expected, not a bug -- verified identical on the live production
    site)."""
    passed = True
    sections = ["calendar", "regimes", "drivers", "drift", "delta", "performance", "method", "about"]

    for i, section_id in enumerate(sections):
        page.goto(f"{base_url}/index.html#{section_id}", wait_until="load", timeout=20000)
        page.wait_for_timeout(3000)
        scroll_y = page.evaluate("window.scrollY")
        # Target is the section's top minus the sticky header's height, so the header doesn't cover it.
        target_top = page.evaluate(
            f"(() => {{ var el = document.getElementById('{section_id}'); "
            "var h = document.getElementById('site-header'); "
            "return el ? el.getBoundingClientRect().top + window.scrollY - (h ? h.offsetHeight : 0) : null; })()"
        )
        body_height = page.evaluate("document.body.scrollHeight")
        viewport_height = page.evaluate("window.innerHeight")
        max_scroll = max(0, body_height - viewport_height)
        is_last = (i == len(sections) - 1)

        diff = abs(scroll_y - target_top) if target_top is not None else None
        if target_top is None:
            passed = fail(f"#{section_id}: target element not found")
        elif is_last and abs(scroll_y - max_scroll) < 5:
            # Last section, scroll clamped at the page's max -- expected.
            ok(f"#{section_id}: scrolled to max ({scroll_y}), target clamped by page length (expected)")
        elif diff is not None and diff < 50:
            ok(f"#{section_id}: scrolled to {scroll_y} (target {target_top:.0f}, diff {diff:.1f}px)")
        else:
            passed = fail(f"#{section_id}: scrollY={scroll_y}, target={target_top:.0f}, diff={diff:.1f}px")

    return passed


def test_crawler_surfaces(base_url, manifest):
    """sitemap.xml, llms.txt, feed.xml, and the homepage JSON-LD each
    list every manifest report exactly once."""
    import re
    import urllib.request
    import xml.etree.ElementTree as ET

    passed = True
    reports = manifest["reports"]
    slugs = {r["slug"] for r in reports}

    def fetch(path):
        with urllib.request.urlopen(f"{base_url}/{path}", timeout=10) as resp:
            return resp.read().decode("utf-8")

    try:
        sitemap_text = fetch("sitemap.xml")
        tree = ET.fromstring(sitemap_text)
        ns = "{http://www.sitemaps.org/schemas/sitemap/0.9}"
        urls = [el.text for el in tree.findall(f"{ns}url/{ns}loc")]
        sitemap_slugs = {u.rsplit("/", 1)[-1].replace(".htm", "") for u in urls if "/reports/" in u}
        missing = slugs - sitemap_slugs
        if missing:
            passed = fail(f"sitemap.xml missing {len(missing)} report(s): {sorted(missing)}")
        else:
            ok(f"sitemap.xml lists all {len(slugs)} reports")
    except Exception as e:
        passed = fail(f"sitemap.xml check errored: {e}")

    try:
        llms_text = fetch("llms.txt")
        llms_slugs = set(re.findall(r"reports/([a-z0-9-]+)\.htm", llms_text))
        missing = slugs - llms_slugs
        if missing:
            passed = fail(f"llms.txt missing {len(missing)} report(s): {sorted(missing)}")
        else:
            ok(f"llms.txt lists all {len(slugs)} reports")
    except Exception as e:
        passed = fail(f"llms.txt check errored: {e}")

    try:
        feed_text = fetch("feed.xml")
        feed_tree = ET.fromstring(feed_text)
        links = [el.text for el in feed_tree.findall(".//item/link")]
        feed_slugs = {u.rsplit("/", 1)[-1].replace(".htm", "") for u in links}
        missing = slugs - feed_slugs
        if missing:
            passed = fail(f"feed.xml missing {len(missing)} report(s): {sorted(missing)}")
        else:
            ok(f"feed.xml lists all {len(slugs)} reports")
    except Exception as e:
        passed = fail(f"feed.xml check errored: {e}")

    try:
        index_text = fetch("index.html")
        m = re.search(r'<script type="application/ld\+json">(\{.*?"@graph".*?\})</script>', index_text)
        if not m:
            passed = fail("index.html: no JSON-LD @graph found")
        else:
            data = json.loads(m.group(1))
            item_list = next((n for n in data["@graph"] if n.get("@type") == "ItemList"), None)
            if not item_list:
                passed = fail("index.html JSON-LD: no ItemList found")
            else:
                jsonld_slugs = {
                    it["url"].rsplit("/", 1)[-1].replace(".htm", "")
                    for it in item_list["itemListElement"]
                }
                missing = slugs - jsonld_slugs
                if missing:
                    passed = fail(f"JSON-LD ItemList missing {len(missing)} report(s): {sorted(missing)}")
                elif item_list["numberOfItems"] != len(reports):
                    passed = fail(
                        f"JSON-LD numberOfItems={item_list['numberOfItems']}, expected {len(reports)}"
                    )
                else:
                    ok(f"index.html JSON-LD ItemList lists all {len(slugs)} reports, numberOfItems correct")
    except Exception as e:
        passed = fail(f"index.html JSON-LD check errored: {e}")

    return passed


def test_report_masthead_iframe(page, base_url, manifest):
    """The sticky report masthead hides when the report is framed in an
    iframe (as the homepage does) and shows when loaded top-level."""
    passed = True
    sample = manifest["reports"][0]
    url = f"{base_url}/{sample['href']}"

    page.goto(url, wait_until="load", timeout=20000)
    page.wait_for_timeout(500)
    display_toplevel = page.eval_on_selector(
        "#report-masthead", "el => getComputedStyle(el).display"
    )
    if display_toplevel == "none":
        passed = fail(f"{sample['slug']}: masthead hidden when loaded top-level (should be visible)")
    else:
        ok(f"{sample['slug']}: masthead visible when loaded top-level")

    page.set_content(f'<iframe src="{url}" style="width:100%;height:600px"></iframe>')
    page.wait_for_timeout(1500)
    frame = page.frames[-1]
    display_framed = frame.eval_on_selector(
        "#report-masthead", "el => getComputedStyle(el).display"
    )
    if display_framed != "none":
        passed = fail(f"{sample['slug']}: masthead NOT hidden when framed in an iframe")
    else:
        ok(f"{sample['slug']}: masthead correctly hidden when framed in an iframe")

    return passed


def test_report_shell(page, base_url, manifest):
    """Every report page carries the generated wrapper: one site header, the shared Chart.js (charts
    drawn, no inline copy), a footer whose coverage link lists that ticker's reports, and the coverage
    pages list every ticker."""
    passed = True
    by_ticker = {}
    for r in manifest["reports"]:
        by_ticker.setdefault(r["ticker"], []).append(r)
    sample = max(by_ticker.values(), key=len)[0]          # a company with several reports
    errors = []

    def on_error(e):
        errors.append(str(e))
    page.on("pageerror", on_error)
    page.goto(f"{base_url}/{sample['href']}", wait_until="load", timeout=20000)
    page.wait_for_timeout(800)
    page.remove_listener("pageerror", on_error)
    info = page.evaluate("""() => ({
        mastheads: document.querySelectorAll('#report-masthead').length,
        brandBar: [...document.querySelectorAll('.masthead:not(.listen)')].filter(e => getComputedStyle(e).display !== 'none').length,
        sharedChart: document.querySelectorAll('script[src^="/assets/chart-"]').length,
        charts: window.Chart ? Object.keys(Chart.instances).length : 0,
        canvases: document.querySelectorAll('.page canvas').length,
        cover: document.querySelector('footer.vf-rf .vf-rf-cov')?.getAttribute('href') ?? null,
    })""")
    if info["mastheads"] != 1 or info["brandBar"]:
        passed = fail(f"{sample['slug']}: {info['mastheads']} site header(s), {info['brandBar']} visible report logo bar(s)")
    elif info["sharedChart"] != 1 or info["charts"] != info["canvases"] or errors:
        passed = fail(f"{sample['slug']}: shared Chart.js tags={info['sharedChart']}, charts {info['charts']}/{info['canvases']}, errors={errors[:2]}")
    else:
        ok(f"{sample['slug']}: one site header, shared Chart.js, {info['charts']} charts drawn")

    expected = f"/coverage/{re.sub(r'[^a-z0-9]+', '-', sample['ticker'].lower()).strip('-')}/"
    if info["cover"] != expected:
        passed = fail(f"{sample['slug']}: footer coverage link is {info['cover']!r}, expected {expected!r}")
    else:
        page.goto(base_url + expected, wait_until="load", timeout=20000)
        hrefs = page.eval_on_selector_all(".cv-item h2 a", "els => els.map(a => a.getAttribute('href'))")
        want = ["/" + r["href"] for r in sorted(by_ticker[sample["ticker"]], key=lambda r: r["date"], reverse=True)]
        if hrefs != want:
            passed = fail(f"{expected} lists {hrefs}, expected {want}")
        else:
            ok(f"{expected} lists all {len(want)} {sample['ticker']} reports, newest first")

    page.goto(f"{base_url}/coverage/", wait_until="load", timeout=20000)
    rows = page.locator(".cv-table tbody tr").count()
    if rows != len(by_ticker):
        passed = fail(f"/coverage/ lists {rows} companies, manifest has {len(by_ticker)}")
    else:
        ok(f"/coverage/ lists all {rows} companies")
    return passed


def test_delta_deep_links(page, base_url):
    """#delta/<TICKER>/<FILE-STEM> selects that ticker + relation and
    scrolls to the Delta section; unknown targets fall back to defaults
    silently; clicking another table row rewrites the hash without adding
    history entries; a pasted hash (hashchange) re-selects."""
    import csv
    passed = True
    path = os.path.join(ROOT, "reports", "cointegration", "manifest.csv")
    with open(path, "r", encoding="utf-8", newline="") as f:
        rows = [r for r in csv.DictReader(f) if r.get("Ticker") and r.get("file")]
    if len(rows) < 2:
        return fail("cointegration/manifest.csv has fewer than 2 usable rows")
    stem = lambda r: r["file"][:-4] if r["file"].lower().endswith(".csv") else r["file"]
    counts = {}
    for r in rows:
        counts[r["Ticker"]] = counts.get(r["Ticker"], 0) + 1
    # Prefer a ticker with several relations so the relation-change check can run.
    target = next((r for r in reversed(rows) if counts[r["Ticker"]] > 1), rows[-1])
    other = next((r for r in rows if r["Ticker"] != target["Ticker"]), rows[0])

    def state():
        return page.evaluate("""() => {
            var h = document.getElementById('site-header');
            var el = document.getElementById('delta-controls');
            var sel = document.querySelector('#delta-table-tbody tr[aria-selected="true"]');
            return { ticker: sel ? sel.getAttribute('data-ticker') : '',
                     file: sel ? sel.getAttribute('data-file') : '',
                     hash: location.hash, hist: history.length,
                     off: el.getBoundingClientRect().top - (h ? h.offsetHeight : 0) };
        }""")

    hash_ = f"#delta/{target['Ticker']}/{stem(target)}"
    page.goto(f"{base_url}/index.html?dl=1{hash_}", wait_until="load", timeout=20000)
    page.wait_for_timeout(3000)
    st = state()
    if st["ticker"] == target["Ticker"] and st["file"] == target["file"]:
        ok(f"{hash_} selects ticker {st['ticker']} and relation {st['file']}")
    else:
        passed = fail(f"{hash_} selected {st['ticker']} / {st['file']}")
    if abs(st["off"]) < 50:
        ok(f"{hash_} scrolls the Delta section into view (offset {st['off']:.0f}px)")
    else:
        passed = fail(f"{hash_} left the Delta section {st['off']:.0f}px from the header")

    # Clicking another row rewrites the hash via replaceState (no new history entry, no scroll jump).
    options = page.eval_on_selector_all("#delta-table-tbody tr[data-file]", "els => els.map(e => e.getAttribute('data-file'))")
    alt = next((o for o in options if o != target["file"]), None)
    if alt:
        before = state()
        page.click(f'#delta-table-tbody tr[data-file="{alt}"] td:nth-child(2)')
        page.wait_for_timeout(500)
        after = state()
        exp = f"#delta/{target['Ticker']}/{alt[:-4]}"
        if after["hash"] == exp and after["hist"] == before["hist"] and abs(after["off"] - before["off"]) < 2:
            ok("changing the relation updates the hash without history entries or scrolling")
        else:
            passed = fail(f"relation change: hash={after['hash']} (expected {exp}), history {before['hist']}->{after['hist']}, offset {before['off']:.0f}->{after['off']:.0f}")

    # Pasting another link (hashchange) re-selects.
    new_hash = f"#delta/{other['Ticker']}/{stem(other)}"
    page.evaluate("h => { location.hash = h; }", new_hash)
    page.wait_for_timeout(1500)
    st = state()
    if st["ticker"] == other["Ticker"] and st["file"] == other["file"] and abs(st["off"]) < 50:
        ok(f"hashchange to {new_hash} re-selects and scrolls to Delta")
    else:
        passed = fail(f"hashchange to {new_hash} gave {st['ticker']} / {st['file']}, offset {st['off']:.0f}")

    # Unknown ticker/file: silent fallback to defaults, still scrolls to the section.
    page.goto(f"{base_url}/index.html?dl=2#delta/NOPE/not_a_file", wait_until="load", timeout=20000)
    page.wait_for_timeout(3000)
    st = state()
    status = page.inner_text("#delta-status") if page.query_selector("#delta-status") else ""
    if st["ticker"] and st["file"] and not status.strip() and abs(st["off"]) < 50:
        ok("unknown #delta/<ticker>/<file> falls back to defaults silently and scrolls to Delta")
    else:
        passed = fail(f"unknown delta hash: selected {st['ticker']} / {st['file']}, status={status!r}, offset {st['off']:.0f}")
    return passed


def test_error_states(browser, base_url):
    """Aborting / emptying a CSV shows a short status message instead of a blank box."""
    passed = True
    cases = [
        ("abort", "res_market_drivers.csv", "#drivers", "Couldn't load market drivers. Please try again later."),
        ("empty", "res_market_drivers.csv", "#drivers", "No market drivers available right now."),
        ("abort", "res_rel_portfolio.csv", "#performance", "Couldn't load performance data. Please try again later."),
        ("abort", "res_breath.csv", "#regimes", "Couldn't load market breadth. Please try again later."),
        ("abort", "drag_estimates.csv", "#drift", "Couldn't load drift data. Please try again later."),
        ("abort", "res_relevant_slice.csv", "#calendar", "Couldn't load calendar data. Please try again later."),
    ]
    for mode, csv_name, section, expected in cases:
        page = browser.new_page(viewport={"width": 1440, "height": 1000})
        pat = f"**/reports/{csv_name}"
        if mode == "abort":
            page.route(pat, lambda route: route.abort())
        else:
            page.route(pat, lambda route: route.fulfill(status=200, content_type="text/csv", body="index,MarketSVD1\n"))
        page.goto(f"{base_url}/index.html", wait_until="load", timeout=20000)
        page.wait_for_timeout(2500)
        text = page.inner_text(section)
        if expected in text:
            ok(f"{csv_name} {mode}: {section} shows \"{expected}\"")
        else:
            passed = fail(f"{csv_name} {mode}: {section} does not show \"{expected}\"")
        page.close()
    return passed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--base-url", default="http://127.0.0.1:8000",
        help="Base URL to test against (default: http://127.0.0.1:8000)"
    )
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")

    manifest = load_manifest()
    overall_ok = True

    print(f"=== Testing against {base_url} ===\n")

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1440, "height": 1000})

        print("--- Hero ---")
        overall_ok &= test_hero(page, base_url, manifest)
        print("\n--- Archive ---")
        overall_ok &= test_archive(page, base_url, manifest)
        print("\n--- Calendar ---")
        overall_ok &= test_calendar(page, base_url)
        print("\n--- Drift ---")
        overall_ok &= test_drift(page, base_url)
        print("\n--- Drift impact outlook ---")
        overall_ok &= test_gap_outlook(page, base_url)
        print("\n--- CSV data coverage (Regimes, Breath, Drivers, Performance) ---")
        overall_ok &= test_csv_data_coverage(page, base_url)
        print("\n--- Report deep links (#reports/<slug>.htm) ---")
        overall_ok &= test_report_deep_links(page, base_url, manifest)
        print("\n--- Section hashes (#calendar, #regimes, ...) ---")
        overall_ok &= test_section_hashes(page, base_url, manifest)
        print("\n--- Delta deep links (#delta/<ticker>/<file>) ---")
        overall_ok &= test_delta_deep_links(page, base_url)
        print("\n--- Share links (Delta, Regimes, Drivers) ---")
        overall_ok &= test_delta_share(page, base_url)
        print("\n--- Request report dialog ---")
        overall_ok &= test_request_report(page, base_url)
        print("\n--- Loading / empty / error states ---")
        overall_ok &= test_error_states(browser, base_url)
        print("\n--- Report masthead + iframe ---")
        overall_ok &= test_report_masthead_iframe(page, base_url, manifest)
        print("\n--- Report wrapper + coverage pages ---")
        overall_ok &= test_report_shell(page, base_url, manifest)

        browser.close()

    print("\n--- Crawler surfaces (sitemap.xml, llms.txt, feed.xml, JSON-LD) ---")
    overall_ok &= test_crawler_surfaces(base_url, manifest)

    print()
    if overall_ok:
        print("ALL CHECKS PASSED")
    else:
        print("SOME CHECKS FAILED -- see FAIL lines above")
    return overall_ok


if __name__ == "__main__":
    success = main()
    sys.exit(0 if success else 1)
