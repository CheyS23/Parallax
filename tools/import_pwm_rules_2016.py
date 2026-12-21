"""Import the Plastic Waste Management Rules, 2016 (as originally notified).

Usage:
    python tools/import_pwm_rules_2016.py /path/to/pwm_rules_2016.pdf

Source: Gazette notification G.S.R. 320(E) dated 18 March 2016, in the copy
hosted by the High Court of Tripura:
    https://www.thc.nic.in/Central%20Governmental%20Rules/Plastic%20Waste%20Management%20Rules,%202016.pdf

That PDF is a compilation. Pages 1 to 22 are the Rules as first notified; the
later pages are amended versions and amending notifications, which this
importer leaves out.
"""
import json
import re
import sys
from pathlib import Path

import import_tn_bocw_2006 as base

OUT = Path(__file__).resolve().parent.parent / "data" / "pwm-rules-2016.json"
LAST_PAGE = 22


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    # This PDF justifies its lines with wide gaps, which would be mistaken for table columns.
    base.is_table_line = lambda line: False
    pages = base.page_texts(sys.argv[1])[:LAST_PAGE]
    lines = base.clean_lines(pages)
    end = next(i for i, (_, l) in enumerate(lines) if re.match(r"^\s*Schedule\s*-\s*I\s*$", l, re.I))

    rules, cur, expected = [], None, 1
    for page, line in lines[:end]:
        m = base.RULE_HEAD.match(line)
        if m and m.group(1).isdigit() and int(m.group(1)) == expected and re.match(r"[A-Z]", m.group(2)):
            cur = {"n": expected, "chapter": 1, "part": 1, "page": page, "_lines": [m.group(2)]}
            rules.append(cur)
            expected += 1
        elif cur is not None:
            cur["_lines"].append(line)
    for rule in rules:
        blocks = base.build_blocks(rule.pop("_lines"))
        rule["heading"] = base.split_heading(rule["n"], blocks)
        rule["blocks"] = blocks

    doc = {
        "id": "pwm-rules-2016",
        "parts": [{"n": 1, "label": "Rules", "title": ""}],
        "chapters": [{"n": 1, "label": "Rules", "title": "Plastic Waste Management Rules, 2016",
                      "part": 1, "rules": [1, len(rules)]}],
        "rules": rules,
        "annexes": base.parse_annexes(lines[end:], pages),
    }
    for annex in doc["annexes"]:
        if not re.search(r"[A-Za-z]{3}", annex["title"]):
            annex["title"] = annex["label"]
    OUT.write_text(json.dumps(doc, ensure_ascii=False, indent=1))
    print("rules", len(rules), [(r["n"], r["heading"][:50], len(r["blocks"])) for r in rules])
    print([(a["label"], a["title"][:50], a["page"]) for a in doc["annexes"]])


if __name__ == "__main__":
    main()
