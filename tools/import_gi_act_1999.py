"""Import the Geographical Indications of Goods (Registration and Protection) Act, 1999.

Usage:
    PYTHONPATH=tools python tools/import_gi_act_1999.py /path/to/saved/geographical-indications-act-1999.html

Source (Office of the Controller General of Patents, Designs and Trade Marks):
    https://ipindia.gov.in/page-content/geographical-indications-act-1999

The page has one block per chapter; inside it each section starts with a bold
"N. Heading" paragraph. The wording is copied as it stands.
"""
import json
import re
import sys
from pathlib import Path

from import_tm_rules_2017 import level_of, text_of

OUT = Path(__file__).resolve().parent.parent / "data" / "gi-act-1999.json"


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    page = Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace")
    chapters, rules = [], []
    pieces = re.split(r"<button[^>]*accordion-button[^>]*>(.*?)</button>", page, flags=re.S)[1:]
    for head, body in zip(pieces[0::2], pieces[1::2]):
        cm = re.match(r"(Chapter [IVX]+)\s+(.*)", text_of(head))
        if not cm:
            continue
        chapter = {"n": len(chapters) + 1, "label": cm.group(1), "title": cm.group(2), "part": 1}
        chapters.append(chapter)
        body = body.split('class="accordion-item"')[0]
        cur, prev = None, None
        for para in re.findall(r"<p[^>]*>(.*?)</p>", body, flags=re.S):
            text = text_of(para)
            start = re.match(r"\s*<(?:b|strong)>\s*(\d{1,3}[A-Z]?)\s*\.\s*(.*?)</(?:b|strong)>\s*(.*)$", para, re.S)
            if start:
                cur = {"n": start.group(1), "heading": text_of(start.group(2)).strip(" ."), "chapter": chapter["n"], "part": 1, "blocks": []}
                rules.append(cur)
                prev = None
                text = text_of(start.group(3))
            if cur is None or not text:
                continue
            level, prev = level_of(text, prev)
            cur["blocks"].append({"t": "p", "text": text, "level": level})
        nums = [r["n"] for r in rules if r["chapter"] == chapter["n"]]
        chapter["rules"] = [nums[0], nums[-1]] if nums else None
    chapters = [c for c in chapters if c["rules"]]
    doc = {"id": "gi-act-1999", "parts": [{"n": 1, "label": "Act", "title": ""}], "chapters": chapters, "rules": rules, "annexes": []}
    OUT.write_text(json.dumps(doc, ensure_ascii=False, indent=1))
    print("chapters", len(chapters), "sections", len(rules), "empty", [r["n"] for r in rules if not r["blocks"]])
    print([r["n"] for r in rules])
    print([(c["label"], c["title"][:30], c["rules"]) for c in chapters])
    print([(r["n"], r["heading"][:40]) for r in rules[:4] + rules[-3:]])


if __name__ == "__main__":
    main()
