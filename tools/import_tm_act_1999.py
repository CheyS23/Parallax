"""Import the Trade Marks Act, 1999 from the official ipindia.gov.in page.

Usage:
    python tools/import_tm_act_1999.py /path/to/saved/tm-act-1999.html

Source (Office of the Controller General of Patents, Designs and Trade Marks):
    https://ipindia.gov.in/tm-act-1999

The page gives each chapter as a heading and each section as a titled block of
paragraphs, so the wording is copied as it stands.
"""
import json
import re
import sys
from pathlib import Path

from import_tm_rules_2017 import level_of, text_of

OUT = Path(__file__).resolve().parent.parent / "data" / "tm-act-1999.json"


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    page = Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace")
    chapters, rules = [], []
    token = re.compile(
        r"<h6[^>]*>(?P<h6>.*?)</h6>"
        r"|<button class=\"accordion-button[^>]*>\s*Sections?\s+(?P<num>\d+[A-Z]*)(?:\s*(?:to|-|–)\s*(?P<to>\d+[A-Z]*))?\s*[—–-]\s*(?P<title>.*?)</button>"
        r".*?<div class=\"accordion-body\">(?P<body>.*?)</div>",
        re.S)
    for m in token.finditer(page):
        if m.group("h6") is not None:
            cm = re.match(r"(Chapter [IVXLA]+)\s*[—–-]\s*(.*)", text_of(m.group("h6")))
            if cm:
                chapters.append({"n": len(chapters) + 1, "label": cm.group(1), "title": cm.group(2), "part": 1})
            continue
        blocks, prev = [], None
        for para in re.findall(r"<p[^>]*>(.*?)</p>", m.group("body"), flags=re.S):
            # A proviso or explanation after a line break is a paragraph of its own.
            for piece in re.split(r"<br\s*/?>", para):
                text = text_of(piece)
                if not text:
                    continue
                level, prev = level_of(text, prev)
                blocks.append({"t": "p", "text": text, "level": level})
        title = text_of(m.group("title"))
        if m.group("to"):
            title = "%s (sections %s to %s)" % (title, m.group("num"), m.group("to"))
        rules.append({"n": m.group("num"), "heading": title, "chapter": chapters[-1]["n"], "part": 1, "blocks": blocks})
    for c in chapters:
        nums = [r["n"] for r in rules if r["chapter"] == c["n"]]
        c["rules"] = [nums[0], nums[-1]] if nums else None
    chapters = [c for c in chapters if c["rules"]]
    doc = {"id": "tm-act-1999", "parts": [{"n": 1, "label": "Act", "title": ""}], "chapters": chapters, "rules": rules, "annexes": []}
    OUT.write_text(json.dumps(doc, ensure_ascii=False, indent=1))
    print("chapters", len(chapters), "sections", len(rules), "empty", [r["n"] for r in rules if not r["blocks"]])
    print([r["n"] for r in rules])
    print([(c["label"], c["rules"]) for c in chapters])


if __name__ == "__main__":
    main()
