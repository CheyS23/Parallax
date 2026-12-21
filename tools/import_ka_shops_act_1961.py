"""Import the Karnataka Shops and Commercial Establishments Act, 1961.

Usage:
    PYTHONPATH=tools python tools/import_ka_shops_act_1961.py /path/to/1962KA8.pdf

Source: the compilation published by PRS Legislative Research:
    https://prsindia.org/files/bills_acts/acts_states/karnataka/1962/1962KA8.pdf

PDF pages 8 to 35 hold the Act with amendments up to 2002 worked in. The later
pages are amending Acts printed separately, which this importer leaves out.
Footnotes recording each amendment are dropped; the bracket marks stay.
"""
import json
import re
import sys
from pathlib import Path

import import_tn_bocw_2006 as base

OUT = Path(__file__).resolve().parent.parent / "data" / "ka-shops-act-1961.json"
FIRST_PAGE, LAST_PAGE = 8, 35
FOOTNOTE = re.compile(r"^\s*\d{1,2}\.\s+(?:Substituted|Inserted|Omitted|Adopted|Act came|Added|Renumbered|Sub[- ]?clauses?|Sub-sections?|Sections?|Clauses?|Proviso|Explanation|Chapter|Heading|The words?|Words?)\b.*(?:by Act|by act|w\.e\.f|Act \d+ of (?:19|20)\d\d)")
SECTION = re.compile(r"^\s*(?:\d\[)?\s*(\d{1,2})\s*-?\s*([A-Z]?)\.\s+(\[?[A-Z].*|x x x.*)$")


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    base.is_table_line = lambda line: False
    pages = base.page_texts(sys.argv[1])[FIRST_PAGE - 1:LAST_PAGE]
    lines = []
    for number, text in enumerate(pages, FIRST_PAGE):
        for line in text["text"].split("\n"):
            s = line.strip()
            if not s or "KAR. ACT 8" in s or re.match(r"^\d{1,3}$", s):
                continue
            # Footnotes are one line, sometimes with a short tail such as "the Act."
            if FOOTNOTE.match(line) or re.match(r"^(?:the )?Act\.$", s):
                continue
            lines.append((number, line))

    chapters, rules, cur, expected, pending = [], [], None, 1, None
    for page, line in lines:
        s = line.strip()
        if re.match(r"^SCHEDULE\b", s) and expected > 40:
            break
        cm = re.match(r"^CHAPTER\s+([IVX]+)$", s)
        if cm:
            pending = {"n": len(chapters) + 1, "label": "Chapter " + cm.group(1), "title": "", "part": 1}
            chapters.append(pending)
            cur = None
            continue
        if pending is not None and not SECTION.match(line):
            pending["title"] = s
            pending = None
            continue
        m = SECTION.match(line)
        number = int(m.group(1)) if m else 0
        if m and chapters and (number == expected or (m.group(2) and number == expected - 1)):
            pending = None
            cur = {"n": m.group(1) + m.group(2), "chapter": chapters[-1]["n"], "part": 1, "page": page,
                   "_lines": ["Omitted.\u2014Omitted." if m.group(3).startswith("x x x") else m.group(3)]}
            rules.append(cur)
            expected = number + 1
        elif cur is not None:
            cur["_lines"].append(line)
    for rule in rules:
        blocks = base.build_blocks(rule.pop("_lines"))
        rule["heading"] = base.split_heading(rule["n"], blocks).strip(" []")
        rule["blocks"] = blocks
    for c in chapters:
        c["title"] = c["title"].strip(" .").title()
        nums = [r["n"] for r in rules if r["chapter"] == c["n"]]
        c["rules"] = [nums[0], nums[-1]] if nums else None
    chapters = [c for c in chapters if c["rules"]]
    # The source brackets amended text as 1[...]1; keep the brackets, drop the footnote digits.
    def unmark(text):
        return re.sub(r"\]\d\b", "]", re.sub(r"\b\d\[", "[", text))
    for c in chapters:
        c["title"] = unmark(c["title"]).strip("[]")
    for rule in rules:
        rule["heading"] = unmark(rule["heading"])
        for block in rule["blocks"]:
            block["text"] = unmark(block["text"])
    doc = {"id": "ka-shops-act-1961", "parts": [{"n": 1, "label": "Act", "title": ""}],
           "chapters": chapters, "rules": rules, "annexes": []}
    OUT.write_text(json.dumps(doc, ensure_ascii=False, indent=1))
    for c in chapters:
        print(c["label"], "|", c["title"], c["rules"])
    for r in rules:
        print(r["n"].rjust(4), str(len(r["blocks"])).rjust(3), r["heading"][:60], "||", r["blocks"][0]["text"][:60] if r["blocks"] else "")


if __name__ == "__main__":
    main()
