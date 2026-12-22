#!/usr/bin/env python3
"""Publish a report draft in one step: manifest entry, page, audio, social card, site rebuild.

    python scripts/publish_report.py "reports/MIXED - Carnival Corp - short-term-view - 20261218.htm"

The draft is the analysis output as is (self-contained HTML, no site wrapper). This script:

  1. reads ticker, company, date, headline and standfirst from the draft;
  2. adds a manifest entry, or refreshes the existing one when the same ticker and date are already
     published (keeping its slug and links, and setting "modified" to today);
  3. writes reports/<slug>.htm; scripts/build_site.py then generates the whole wrapper around it
     (head tags, site header, footer, shared Chart.js);
  4. moves "<draft> - audio summary.mp3", when present, to reports/<slug>.mp3 and links it in place of
     the draft's inline base64 copy;
  5. renders the social card (scripts/make_social_cards.py) and rebuilds the site.

A new report becomes the only Latest (hero) report unless --add-hero (shown alongside the current
ones) or --no-hero is given; a refresh leaves the hero list alone. Its "More reports" are the three
newest other companies, and it is added to theirs. Drafts in reports/ are git-ignored, and are
deleted once published unless --keep-draft. Run scripts/validate_index.py and scripts/test_site.py
afterwards, as for any site change.
"""
import argparse
import datetime
import html
import json
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_site  # noqa: E402

ROOT = build_site.ROOT
MORE_COUNT = 3


def text_of(fragment):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", fragment))).strip()


def read_draft(path, src):
    """Ticker, company, date, headline, dek and section count from the draft's own markup."""
    title = text_of(re.search(r"<title>(.*?)</title>", src, re.S).group(1))
    m = re.match(r"(?P<ticker>[A-Z][A-Z0-9.\-]*)\s*[—–-]\s*(?P<company>.+?)\s*\|", title)
    if not m:
        sys.exit(f"ERROR: can't read ticker and company from the title {title!r}")
    stamp = re.search(r"(\d{4})(\d{2})(\d{2})", os.path.basename(path))
    if stamp:
        date = "-".join(stamp.groups())
    else:
        d = re.search(r"(\d{1,2} [A-Z][a-z]{2} \d{4})\s*$", title)
        if not d:
            sys.exit("ERROR: no YYYYMMDD in the file name and no date at the end of the title")
        date = datetime.datetime.strptime(d.group(1), "%d %b %Y").date().isoformat()
    h1 = re.search(r"<h1>(.*?)</h1>", src, re.S)
    dek = re.search(r'<p class="standfirst">(.*?)</p>', src, re.S)
    if not h1 or not dek:
        sys.exit("ERROR: the draft needs an <h1> and a <p class=\"standfirst\">")
    return {"ticker": m.group("ticker"), "company": m.group("company"), "date": date,
            "headline": text_of(h1.group(1)), "dek": text_of(dek.group(1)),
            "sections": len(re.findall(r'class="sec-title"', src))}


def slug_for(info, manifest):
    """Reuse the company part of an earlier slug for the same ticker, so a company's reports line up."""
    prior = [r for r in manifest["reports"] if r["ticker"] == info["ticker"]]
    if prior:
        base = re.sub(r"-\d{4}-\d{2}-\d{2}$", "", max(prior, key=lambda r: r["date"])["slug"])
    else:
        base = re.sub(r"[^a-z0-9]+", "-", info["company"].lower().replace("&", " ")).strip("-")
    return f"{base}-{info['date']}"


def link_audio(src, draft, slug):
    """Point the audio bar at reports/<slug>.mp3 when the draft's MP3 came with it."""
    mp3 = os.path.splitext(draft)[0] + " - audio summary.mp3"
    if not os.path.exists(mp3):
        if "data:audio/mpeg;base64," in src:
            print("note: no MP3 next to the draft; keeping the inline audio")
        return src, None
    src, n = re.subn(r'src="data:audio/mpeg;base64,[^"]+"', f'src="/reports/{slug}.mp3"', src)
    if n != 1:
        print(f"WARN: expected one inline <audio> source, found {n}; the MP3 is copied but not linked", file=sys.stderr)
    return src, mp3


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("draft")
    ap.add_argument("--slug", help="override the generated slug (new reports only)")
    hero = ap.add_mutually_exclusive_group()
    hero.add_argument("--add-hero", action="store_true", help="show alongside the current Latest reports")
    hero.add_argument("--no-hero", action="store_true", help="publish straight to the archive")
    ap.add_argument("--keep-draft", action="store_true")
    args = ap.parse_args()

    draft = os.path.abspath(args.draft)
    with open(draft, encoding="utf-8") as f:
        src = f.read()
    manifest = build_site.load_manifest()
    info = read_draft(draft, src)

    existing = next((r for r in manifest["reports"]
                     if r["ticker"] == info["ticker"] and r["date"] == info["date"]), None)
    if existing:
        r = existing
        r.update(headline=info["headline"], dek=info["dek"], sections=info["sections"])
        r["modified"] = datetime.date.today().isoformat()
        print(f"refreshing {r['slug']}")
    else:
        slug = args.slug or slug_for(info, manifest)
        if any(o["slug"] == slug for o in manifest["reports"]):
            sys.exit(f"ERROR: slug {slug} is taken; pass --slug")
        others = sorted((o for o in manifest["reports"] if o["ticker"] != info["ticker"]),
                        key=lambda o: o["date"], reverse=True)
        picks = []
        for o in others:            # one per company
            if o["ticker"] not in {p["ticker"] for p in picks}:
                picks.append(o)
            if len(picks) == MORE_COUNT:
                break
        r = {"slug": slug, "ticker": info["ticker"], "company": info["company"], "date": info["date"],
             "headline": info["headline"], "dek": info["dek"], "tag": "Companies",
             "sections": info["sections"], "href": f"reports/{slug}.htm",
             "more_reports": [p["slug"] for p in picks]}
        for p in picks:
            p["more_reports"] = ([slug] + [s for s in p.get("more_reports", []) if s != slug])[:MORE_COUNT]
        manifest["reports"].append(r)
        if args.add_hero:
            manifest["hero"] = [slug] + manifest["hero"]
        elif not args.no_hero:
            manifest["hero"] = [slug]
        print(f"new report {slug}; hero: {manifest['hero']}")

    src, mp3 = link_audio(src, draft, r["slug"])
    page = os.path.join(build_site.REPORTS_DIR, r["slug"] + ".htm")
    with open(page, "w", encoding="utf-8", newline="") as f:
        f.write(src)
    if mp3:
        os.replace(mp3, os.path.join(build_site.REPORTS_DIR, r["slug"] + ".mp3"))
    with open(build_site.MANIFEST_PATH, "w", encoding="utf-8", newline="\n") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
        f.write("\n")

    build_site.main()
    cards = subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "make_social_cards.py"), "--slug", r["slug"]])
    if cards.returncode != 0:
        print("WARN: social card not rendered; the report uses the site card until make_social_cards.py runs",
              file=sys.stderr)
    build_site.main()               # picks up the new card in the meta tags and JSON-LD

    if not args.keep_draft and os.path.abspath(page) != draft:
        os.remove(draft)
    print(f"\npublished {r['href']}. Next: python scripts/validate_index.py && python scripts/test_site.py")


if __name__ == "__main__":
    main()
