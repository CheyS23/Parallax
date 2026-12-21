"""Import the Trade Marks Rules, 2017 from the official ipindia.gov.in page.

Usage:
    python tools/import_tm_rules_2017.py /path/to/saved/tm-rules-2017.html

Source (Office of the Controller General of Patents, Designs and Trade Marks):
    https://ipindia.gov.in/tm-rules-2017

The page gives each rule as a number, a heading and a list of paragraphs, so
the wording is copied as it stands. It prints the definitions in rule 2
without their clause letters.
"""
import html
import json
import re
import sys
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "data" / "tm-rules-2017.json"
MARKER = re.compile(r"^\((\d{1,2}|[a-z]{1,4})\)")
ROMANS = {"i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii"}


def text_of(fragment):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", fragment))).strip()


def level_of(text, prev_letter):
    m = MARKER.match(text)
    if not m:
        return 0, prev_letter
    inner = m.group(1)
    if inner.isdigit():
        return 1, None
    follows = len(inner) == 1 and prev_letter and ord(inner) == ord(prev_letter) + 1
    if inner in ROMANS and not follows:
        return 3, prev_letter
    return 2, inner if len(inner) == 1 else prev_letter


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    page = Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace")
    parts, chapters, rules = [], [], []
    token = re.compile(
        r"<h6[^>]*>(?P<h6>.*?)</h6>"
        r"|<span class=\"rule-num[^\"]*\">\s*(?P<num>\d+)\s*</span>\s*"
        r"<span class=\"accordion-title\">(?P<title>.*?)</span>"
        r"(?P<body>.*?)(?=<div class=\"accordion-item\"|<h6|<!-- |</section|$)",
        re.S)
    for m in token.finditer(page):
        if m.group("h6") is not None:
            heading = text_of(m.group("h6"))
            pm = re.match(r"(Part [IVX]+)(?:\s+—\s+(Chapter [IVX]+))?\s*(.*)", heading)
            part_label, chapter_label, title = pm.group(1), pm.group(2), pm.group(3)
            if not parts or parts[-1]["label"] != part_label:
                parts.append({"n": len(parts) + 1, "label": part_label,
                              "title": "" if chapter_label else title})
            chapters.append({"n": len(chapters) + 1, "label": chapter_label or part_label,
                             "title": title, "part": parts[-1]["n"]})
            continue
        blocks, prev = [], None
        for para in re.findall(r"<p[^>]*>(.*?)</p>", m.group("body"), flags=re.S):
            text = text_of(para)
            if not text:
                continue
            level, prev = level_of(text, prev)
            blocks.append({"t": "p", "text": text, "level": level})
        rules.append({"n": int(m.group("num")), "heading": text_of(m.group("title")),
                      "chapter": chapters[-1]["n"], "part": parts[-1]["n"], "blocks": blocks})
    assert [r["n"] for r in rules] == list(range(1, len(rules) + 1)), "rule numbers are not sequential"
    for c in chapters:
        nums = [r["n"] for r in rules if r["chapter"] == c["n"]]
        c["rules"] = [nums[0], nums[-1]]
    doc = {"id": "tm-rules-2017", "parts": parts, "chapters": chapters, "rules": rules, "annexes": []}
    OUT.write_text(json.dumps(doc, ensure_ascii=False, indent=1))
    print("parts", len(parts), "chapters", len(chapters), "rules", len(rules), "empty", [r["n"] for r in rules if not r["blocks"]])


if __name__ == "__main__":
    main()
