"""Import an Act or a set of rules from the provision-by-provision pages on ipindia.gov.in.

Usage:
    python tools/import_ipindia_acts.py patent-rules-2003 patents-rules-2003 /path/to/cache-dir
    python tools/import_ipindia_acts.py designs-rules-2001 designs-rules-2001 /path/to/cache-dir
    python tools/import_ipindia_acts.py patent-act-1970 patents-act-1970 /path/to/cache-dir

The first argument is the page name under https://ipindia.gov.in/acts/, the
second is the id to save under in data/, and the third is an empty folder used
to keep the downloaded pages so a rerun does not fetch them again.

The index page lists chapters, and each rule, schedule and form has a page of
its own. The wording is copied as it stands on those pages.
"""
import html
import json
import re
import sys
import time
import urllib.request
from html.parser import HTMLParser
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"
BLOCK_TAGS = {"p", "div", "li", "tr", "br", "h1", "h2", "h3", "h4", "h5", "h6", "table", "ul", "ol", "blockquote"}
MARKER = re.compile(r"^\((\d{1,2}|[a-z]{1,4})\)")
ROMANS = {"i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii"}


def fetch(url, cache):
    name = re.sub(r"[^a-z0-9]+", "_", url.split("/acts/")[1].lower()) + ".html"
    path = cache / name
    if not path.exists():
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=60) as res:
            path.write_bytes(res.read())
        time.sleep(0.4)  # be gentle with the server
    return path.read_text(encoding="utf-8", errors="replace")


class Body(HTMLParser):
    """Collect the text of the page's content box as a list of paragraphs."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.depth = 0
        self.blocks = []
        self.buf = []
        self.is_row = False

    def flush(self):
        text = re.sub(r"\s+", " ", "".join(self.buf)).strip(" |")
        self.buf = []
        if text:
            self.blocks.append({"t": "p", "text": text, "row": self.is_row})
        self.is_row = False

    def handle_starttag(self, tag, attrs):
        if self.depth == 0:
            if tag == "div" and "chapterDetailsAreaBox" in (dict(attrs).get("class") or ""):
                self.depth = 1
            return
        if tag == "div":
            self.depth += 1
        if tag in BLOCK_TAGS:
            self.flush()

    def handle_endtag(self, tag):
        if self.depth == 0:
            return
        if tag in ("td", "th"):
            self.buf.append(" | ")
            self.is_row = True
        if tag in BLOCK_TAGS:
            self.flush()
        if tag == "div":
            self.depth -= 1

    def handle_data(self, data):
        if self.depth:
            self.buf.append(data)


def body_blocks(page):
    parser = Body()
    parser.feed(page)
    parser.flush()
    prev = None
    for b in parser.blocks:
        level = 0
        m = None if b.pop("row") else MARKER.match(b["text"])
        if m:
            inner = m.group(1)
            follows = len(inner) == 1 and prev and ord(inner) == ord(prev) + 1
            if inner.isdigit():
                level, prev = 1, None
            elif inner in ROMANS and not follows:
                level = 3
            else:
                level = 2
                prev = inner if len(inner) == 1 else prev
        b["level"] = level
    return parser.blocks


def clean(fragment):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", fragment))).strip()


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    slug, doc_id, cache = sys.argv[1], sys.argv[2], Path(sys.argv[3])
    index = fetch("https://ipindia.gov.in/acts/" + slug, cache)

    parts = [{"n": 1, "label": "Act" if "-act-" in slug else "Rules", "title": ""}]
    chapters, rules, annexes = [], [], []
    # Each accordion button opens one chapter or schedule; its rows follow it.
    sections = re.split(r"(?=<button[^>]*accordion-button)", index)[1:]
    row = re.compile(r'section-left">\s*(.*?)\s*</div>\s*<div class="col section-text[^"]*">\s*<a\s+href="([^"]+)">\s*(.*?)\s*</a>', re.S)
    for section in sections:
        head = clean(re.search(r"<button[^>]*>(.*?)</button>", section, re.S).group(1))
        rows = [(clean(a), url, clean(c)) for a, url, c in row.findall(section)]
        cm = re.match(r"CHAPTER\s+(\w+)\s+(.*?)\s+(?:Rule|Section)\s*\d", head)
        if cm:
            chapter = {"n": len(chapters) + 1, "label": "Chapter " + cm.group(1), "title": cm.group(2), "part": 1}
            chapters.append(chapter)
            for label, url, title in rows:
                number = re.sub(r"^(?:Rule|Section)\s*", "", label).replace(" ", "")
                number = re.sub(r"-(?=[A-Za-z])", "", number).upper()
                span = re.match(r"(\d+)-(\d+)$", number)
                if span:  # a run of omitted rules listed as one row, such as "39-54"
                    number, title = span.group(1), "%s (%s %s to %s)" % (title.strip("[]").capitalize(), "sections" if label.startswith("Section") else "rules", span.group(1), span.group(2))
                rules.append({"n": number, "heading": title, "chapter": chapter["n"], "part": 1,
                              "blocks": body_blocks(fetch(url, cache)), "url": url})
            listed = [r["n"] for r in rules if r["chapter"] == chapter["n"]]
            chapter["rules"] = [listed[0], listed[-1]] if listed else None
        else:
            schedule = re.match(r"(?:THE\s+)?(\w+ SCHEDULE)", head)
            group = schedule.group(1).title() if schedule else head
            for label, url, title in rows:
                is_form = bool(re.match(r"FORM\s*-?\s*\d", label, re.I))
                name = re.sub(r"\s*-\s*", " ", label).title() if is_form else group
                page = fetch(url, cache)
                text = "\n".join(b["text"] for b in body_blocks(page))
                # Forms and some schedules are published only as a PDF linked from the page.
                pdf = re.search(r'chapterDetailsAreaBox.*?href="(/storage/[^"]+\.pdf)"', page, re.S)
                if pdf:
                    text = ""
                annexes.append({"kind": "form" if is_form else "schedule", "label": name,
                                "id": ("form-" if is_form else "schedule-") + re.sub(r"[^a-z0-9]+", "-", url.rsplit("/", 1)[1].lower()).strip("-"),
                                "title": title if title.lower() != name.lower() else name,
                                "see": "", "text": text, "url": url})
    chapters = [c for c in chapters if c["rules"]]
    skipped = [x["label"] for x in annexes if not x["text"]]
    # The schedules and forms are PDFs or one-line descriptions on the source site, so they are left to it.
    annexes = []
    doc = {"id": doc_id, "parts": parts, "chapters": chapters, "rules": rules, "annexes": annexes}
    (DATA / (doc_id + ".json")).write_text(json.dumps(doc, ensure_ascii=False, indent=1))
    print(doc_id, "chapters", len(chapters), "rules", len(rules), "annexes", len(annexes),
          "empty rules", [r["n"] for r in rules if not r["blocks"]],
          "PDF-only, not included", skipped)


if __name__ == "__main__":
    main()
