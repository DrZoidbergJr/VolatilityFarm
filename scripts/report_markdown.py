#!/usr/bin/env python3
"""Convert one published Volatility Farm research report (static HTML) into
clean Markdown for LLM readers.  Standard library only.

    from report_markdown import report_to_markdown
    md = report_to_markdown(html, meta)

CLI:  python scripts/report_markdown.py reports/<slug>.htm
"""
import html as _html
import json  # noqa: F401  (kept available for callers that pass meta as JSON)
import re
import sys
from html.parser import HTMLParser

PUBLISHER = ("Volatility Farm (https://volatilityfarm.com/) — "
             "informational research, not investment advice.")

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link",
        "meta", "source", "track", "wbr"}
SKIP_TAGS = {"script", "style", "noscript", "button", "svg", "canvas", "nav",
             "template", "head", "select", "iframe", "form"}
BLOCK_TAGS = {"p", "div", "section", "article", "header", "footer", "aside",
              "main", "ul", "ol", "li", "blockquote", "figure", "figcaption",
              "details", "summary", "dl", "dt", "dd", "pre", "hr", "tr",
              "h1", "h2", "h3", "h4", "h5", "h6", "caption", "table"}
SKIP_CLASSES = {"masthead", "titleblock", "toc", "report-pager", "contents", "vf-rf"}


def _collapse(s):
    return re.sub(r"\s+", " ", s).strip()


def _plain(fragment):
    """Text of an HTML fragment (tags dropped, entities decoded)."""
    fragment = re.sub(r"<(script|style|svg)\b.*?</\1>", " ", fragment,
                      flags=re.S | re.I)
    return _collapse(_html.unescape(re.sub(r"<[^>]+>", " ", fragment)))


def _cut_content(html):
    """Return the part of the page holding the report body."""
    m = re.search(r'<div[^>]*\bclass="page"[^>]*>', html)
    start = m.end() if m else 0
    end = len(html)
    # First marker after the start that signals the end of the report body.
    pats = [
        r'<!--\s*/pad\s*-->',
        r'<!--\s*PAGER START\s*-->',
        r'<div[^>]*class="pad"[^>]*border-top[^>]*>',
        r'<div[^>]*>\s*More reports\s*</div>',
    ]
    for p in pats:
        mm = re.compile(p, re.I).search(html, start)
        if mm and mm.start() < end:
            end = mm.start()
    return html[start:end]


class _Conv(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.blocks = []        # (kind, text)
        self.stack = []         # open elements
        self.skip_n = 0
        self.buf = []
        self.mode = None        # None | 'h2' | 'h3' | 'sec' | 'secnum'
        self.bullet = None      # pending bullet indent level
        self.sec_num = ""
        self.list_depth = 0
        self.group = None       # active group dict
        self.table = None       # active table state

    # ---- output helpers -------------------------------------------------
    def emit(self, kind, text):
        self.blocks.append((kind, text))

    def flush(self):
        text = _collapse("".join(self.buf))
        self.buf = []
        if not text or text == "In this report":
            return
        if self.mode == "secnum":
            self.sec_num = text
        elif self.mode == "sec":
            self.emit("h2", "## %s — %s" % (self.sec_num, text)
                      if self.sec_num else "## " + text)
            self.sec_num = ""
        elif self.mode == "h2":
            self.emit("h2", "## " + text)
        elif self.mode == "h3":
            self.emit("h3", "### " + text)
        elif self.group is not None:
            self.group["items"].append(text)
        elif self.bullet is not None:
            self.emit("bullet", "  " * self.bullet + "- " + text)
            self.bullet = None
        else:
            self.emit("p", text)

    def end_group(self):
        g = self.group
        self.flush()
        self.group = None
        items = g["items"]
        if not items:
            return
        kind = g["kind"]
        if kind == "cell":
            self.emit("bullet", "- " + ": ".join(items))
        elif kind == "score":
            line = items[0]
            if len(items) > 1:
                line += ": " + items[1]
            if len(items) > 2:
                line += " — " + " ".join(items[2:])
            self.emit("bullet", "- " + line)
        else:  # stat
            sep = "" if len(items) > 1 and not items[1][:1].isalpha() else " "
            self.emit("p", sep.join(items))

    # ---- tag handling ---------------------------------------------------
    def _hidden(self, tag, a, cls):
        if "hidden" in a or a.get("aria-hidden", "").lower() == "true":
            return True
        if re.search(r"display\s*:\s*none", a.get("style") or "", re.I):
            return True
        if tag in SKIP_TAGS:
            return True
        if a.get("id") == "report-masthead":
            return True
        return bool(SKIP_CLASSES & set(cls))

    def handle_startendtag(self, tag, attrs):
        if tag == "br":
            self._br()

    def _br(self):
        if self.skip_n:
            return
        if self.table is not None:
            self.table["cell"].append(" ")
        else:
            self.buf.append(" ")

    def handle_starttag(self, tag, attrs):
        if tag in VOID:
            if tag == "br":
                self._br()
            return
        a = {k: (v if v is not None else "") for k, v in attrs}
        cls = a.get("class", "").split()
        skip = self._hidden(tag, a, cls)
        ent = {"tag": tag, "skip": skip, "end": []}
        self.stack.append(ent)
        if skip:
            self.skip_n += 1
            return
        if self.skip_n:
            return
        t = self.table
        if t is not None:
            self._table_start(tag, a, ent)
            return
        if tag == "table":
            self.flush()
            self.table = {"rows": [], "row": None, "cell": None,
                          "cell_meta": None, "caption": None, "depth": 1}
            ent["end"].append(self._table_end)
            return
        if tag == "a":
            href = a.get("href", "")
            ent["href"] = href if re.match(r"https?://", href, re.I) else ""
            ent["mark"] = len(self.buf)
            ent["end"].append(self._link_end)
            return
        if tag in ("ul", "ol"):
            self.flush()
            self.list_depth += 1
            ent["end"].append(self._list_end)
            return
        if tag == "li":
            self.flush()
            self.bullet = max(self.list_depth - 1, 0)
            ent["end"].append(self.flush)
            return
        if tag in ("h1",):
            # h1 is rendered from the page header; ignore any other copies.
            ent["skip"] = True
            self.skip_n += 1
            return
        if tag == "h2" and "sec-title" in cls:
            self.flush()
            self.mode = "sec"
            ent["end"].append(self._mode_end)
            return
        if tag in ("h2", "h3", "h4", "h5", "h6"):
            self.flush()
            self.mode = "h2" if tag == "h2" else "h3"
            ent["end"].append(self._mode_end)
            return
        if "sec-num" in cls:
            self.flush()
            self.mode = "secnum"
            ent["end"].append(self._mode_end)
            return
        if "case-head" in cls:
            self.flush()
            self.mode = "h3"
            ent["end"].append(self._mode_end)
            return
        if "cell" in cls or "score" in cls or "stat-num" in cls:
            self.flush()
            self.group = {"kind": "cell" if "cell" in cls else
                          "score" if "score" in cls else "stat", "items": []}
            ent["end"].append(self.end_group)
            return
        if "claim" in cls or "find-item" in cls:
            self.flush()
            self.bullet = 0
            ent["end"].append(self.flush)
            return
        if tag in BLOCK_TAGS or "badge" in cls:
            self.flush()
            ent["end"].append(self.flush)

    def _link_end(self):
        ent = self.stack[-1] if self.stack else None
        # called from pop loop with the entry being closed
        return

    def _list_end(self):
        self.flush()
        self.list_depth = max(self.list_depth - 1, 0)

    def _mode_end(self):
        self.flush()
        self.mode = None

    # ---- tables ---------------------------------------------------------
    def _table_start(self, tag, a, ent):
        t = self.table
        if tag == "table":
            t["depth"] += 1
            ent["nested"] = True
        elif tag == "tr":
            self._close_row()
            t["row"] = []
        elif tag in ("td", "th"):
            self._close_cell()
            if t["row"] is None:
                t["row"] = []
            try:
                cs = max(int(a.get("colspan", "1") or 1), 1)
            except ValueError:
                cs = 1
            t["cell"] = []
            t["cell_meta"] = (tag == "th", min(cs, 50))
        elif tag == "caption":
            t["caption_buf"] = []
            ent["end"].append(self._caption_end)
        elif tag in BLOCK_TAGS:
            if t["cell"] is not None:
                t["cell"].append(" ")

    def _caption_end(self):
        t = self.table
        if t is not None and t.get("caption_buf") is not None:
            t["caption"] = _collapse("".join(t["caption_buf"]))
            t["caption_buf"] = None

    def _close_cell(self):
        t = self.table
        if t["cell"] is not None:
            text = _collapse("".join(t["cell"]))
            is_th, cs = t["cell_meta"]
            if t["row"] is None:
                t["row"] = []
            t["row"].append((text, is_th, cs))
        t["cell"] = None
        t["cell_meta"] = None

    def _close_row(self):
        t = self.table
        self._close_cell()
        if t["row"] is not None:
            if t["row"]:
                t["rows"].append(t["row"])
            t["row"] = None

    def _table_end(self):
        t = self.table
        self._close_row()
        self.table = None
        if t["caption"]:
            self.emit("p", t["caption"])
        rows = []
        for r in t["rows"]:
            cells = []
            for text, _th, cs in r:
                cells.append(text)
                cells.extend([""] * (cs - 1))
            rows.append(cells)
        if not rows:
            return
        n = max(len(r) for r in rows)
        if n == 0:
            return
        rows = [r + [""] * (n - len(r)) for r in rows]

        def line(cells):
            return "| " + " | ".join(
                c.replace("|", "\\|") for c in cells) + " |"
        out = [line(rows[0]), "| " + " | ".join(["---"] * n) + " |"]
        out += [line(r) for r in rows[1:]]
        self.emit("table", "\n".join(out))

    # ---- end tags / data ------------------------------------------------
    def handle_endtag(self, tag):
        if tag in VOID:
            return
        idx = None
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i]["tag"] == tag:
                idx = i
                break
        if idx is None:
            return
        while len(self.stack) > idx:
            ent = self.stack.pop()
            if ent["skip"]:
                self.skip_n -= 1
                continue
            if self.skip_n:
                continue
            if self.table is not None and ent.get("nested") and tag == "table":
                self.table["depth"] -= 1
                continue
            if ent["tag"] == "a" and "mark" in ent:
                href = ent.get("href")
                if href and self.table is None:
                    txt = "".join(self.buf[ent["mark"]:])
                    if _collapse(txt) != href:
                        self.buf.append(" (%s)" % href)
                elif href and self.table is not None:
                    tgt = self.table["cell"]
                    if tgt is not None:
                        tgt.append(" (%s)" % href)
                continue
            for fn in ent["end"]:
                fn()
            if (self.table is not None and ent["tag"] in BLOCK_TAGS
                    and ent["tag"] != "table" and self.table["cell"] is not None):
                self.table["cell"].append(" ")

    def handle_data(self, data):
        if self.skip_n:
            return
        t = self.table
        if t is not None:
            if t.get("caption_buf") is not None:
                t["caption_buf"].append(data)
            elif t["cell"] is not None:
                t["cell"].append(data)
            return
        self.buf.append(data)

    def finish(self):
        self.close()
        if self.table is not None:
            self._table_end()
        self.flush()


def _render(blocks):
    out = []
    prev = None
    for kind, text in blocks:
        if not out:
            out.append(text)
        elif kind == "bullet" and prev == "bullet":
            out.append("\n" + text)
        else:
            out.append("\n\n" + text)
        prev = kind
    return "".join(out)


def report_to_markdown(html, meta):
    meta = meta or {}
    m = re.search(r"<h1\b[^>]*>(.*?)</h1>", html, re.S | re.I)
    h1 = _plain(m.group(1)) if m else (meta.get("title") or "")
    m = re.search(r'<p\b[^>]*class="[^"]*\bstandfirst\b[^"]*"[^>]*>(.*?)</p>',
                  html, re.S | re.I)
    standfirst = _plain(m.group(1)) if m else (meta.get("dek") or "")

    conv = _Conv()
    conv.feed(_cut_content(html))
    conv.finish()
    body = _render(conv.blocks)

    company = meta.get("company") or ""
    ticker = meta.get("ticker") or ""
    if company and ticker:
        co = "%s (%s)" % (company, ticker)
    else:
        co = company or ticker
    head = ["# " + h1, ""]
    if co:
        head.append("- Company: " + co)
    if meta.get("date"):
        head.append("- Published: " + meta["date"])
    if meta.get("verdict"):
        head.append("- Verdict: " + meta["verdict"])
    if meta.get("url"):
        head.append("- Canonical: " + meta["url"])
    head.append("- Publisher: " + PUBLISHER)
    head.append("")
    if standfirst:
        head.append("> " + standfirst)
        head.append("")
    text = "\n".join(head) + "\n" + body
    lines = [ln.rstrip() for ln in text.split("\n")]
    text = "\n".join(lines)
    text = re.sub(r"\n{3,}", "\n\n", text).strip() + "\n"
    return text


def _cli(argv):
    import os
    if len(argv) != 2:
        sys.stderr.write("usage: report_markdown.py reports/<slug>.htm\n")
        return 2
    path = argv[1]
    with open(path, encoding="utf-8") as f:
        html = f.read()
    m = re.search(r"<title>(.*?)</title>", html, re.S | re.I)
    dm = re.search(r"(\d{4}-\d{2}-\d{2})\.html?$", os.path.basename(path))
    meta = {"title": _plain(m.group(1)) if m else "",
            "date": dm.group(1) if dm else ""}
    md = report_to_markdown(html, meta)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stdout.write(md)
    return 0


if __name__ == "__main__":
    sys.exit(_cli(sys.argv))
