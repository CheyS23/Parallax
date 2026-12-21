"""Import the Copyright Rules, 2013 from the official ipindia.gov.in page.

Usage:
    python tools/import_copyright_rules_2013.py /path/to/saved/chapter-rules-copyright.html
    python tools/import_copyright_rules_2013.py /path/to/saved/chapter.html copyright-act-1957

Source: https://ipindia.gov.in/pages/copyright/chapter-rules-copyright
        https://ipindia.gov.in/pages/copyright/chapter (the Copyright Act, 1957)

The page holds each chapter as a block of HTML in which a rule starts with a
bold "N. Heading." The wording is copied as it stands, including the square
brackets that mark amended text. Footnote reference numbers are dropped.
"""
import html
import json
import re
import sys
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "data" / "copyright-rules-2013.json"
MARKER = re.compile(r"^\[?\((\d{1,2}|[a-z]{1,4})\)")
FOOTNOTE = re.compile(r"^(?:\d{1,2}\s*\.?\s*)?(?:Subs\.|Ins\.|Sub-? ?clause \(\w+\) omitted|Clause \(\w+\) omitted|Omitted by|Added by|Published in|Vide |Came into force|Rule \d+[A-Z]? (?:was )?omitted|The words? )", re.I)
ROMANS = {"i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii"}


def clean(fragment):
    fragment = re.sub(r"<sup>.*?</sup>", "", fragment, flags=re.S)
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", fragment))).strip()


def main():
    if len(sys.argv) not in (2, 3):
        sys.exit(__doc__)
    # A second argument imports the Copyright Act page, which has the same layout, under that id.
    doc_id = sys.argv[2] if len(sys.argv) == 3 else "copyright-rules-2013"
    out = OUT.with_name(doc_id + ".json")
    page = Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace")
    data = page[page.index("const CHAPTERS"):]
    chapters, rules = [], []
    state = {"next": 1}
    for cm in re.finditer(r"id:'([^']+)',\s*title:'([^']*)',\s*sections:\[(.*?)\n\s*\]\s*\}", data, re.S):
        chapter_id, body = cm.group(1), cm.group(3)
        for sm in re.finditer(r"title:'([^']*)',\s*content:`(.*?)`\s*\}", body, re.S):
            if not re.match(r"[IVXL]+$", chapter_id):
                continue  # schedules and forms are handled separately on the page
            chapter = {"n": len(chapters) + 1, "label": "Chapter " + chapter_id,
                       "title": sm.group(1).title(), "part": 1}
            cur, prev = None, None
            # The markup is inconsistent between chapters, so work from lines of text.
            flat = re.sub(r"\s+", " ", re.sub(r"(?s)<!--.*?-->", "", sm.group(2)))
            flat = re.sub(r"(?i)<(?:/?p|br|/?blockquote|/?tr|/?div|/?li)\b[^>]*>", "\n", flat)
            for para in flat.split("\n"):
                text = clean(para)
                if FOOTNOTE.match(text):
                    continue
                # A rule starts with its number in sequence; amended rules open with a bracket.
                start = re.match(r"^\[?\s*(\d{1,3})([A-Z]?)\s*\.\s*(\S.*)$", text)
                number = int(start.group(1)) if start else 0
                titled = bool(start and re.match(r"[A-Z][^.;:]{2,140}?\s*\.?\s*[—–-]", start.group(3)))
                if start and (number == state["next"] or (start.group(2) and number == state["next"] - 1)
                              or (titled and state["next"] < number <= state["next"] + 12)):
                    rest = start.group(3)
                    cut = re.search(r"\s*\.?\s*:?\s*[—–]\s*|\.\s*:?-\s*|:-\s*|\.\s+(?=\(1\)|\[)", rest) if not rest.startswith("(") and titled or re.match(r"[A-Z][^.]{2,140}\.\s*[—–-]", rest) else None
                    if cut and cut.start() > 150:
                        cut = None
                    heading, text = (rest[:cut.start()], rest[cut.end():]) if cut else ("", rest)
                    cur = {"n": start.group(1) + start.group(2), "heading": heading.strip(" .[]") or "Rule " + start.group(1) + start.group(2),
                           "chapter": chapter["n"], "part": 1, "blocks": []}
                    rules.append(cur)
                    state["next"] = number + 1
                    prev = None
                if cur is None or not text:
                    continue
                m = MARKER.match(text)
                level = 0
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
                cur["blocks"].append({"t": "p", "text": text, "level": level})
            nums = [r["n"] for r in rules if r["chapter"] == chapter["n"]]
            if nums:
                chapter["rules"] = [nums[0], nums[-1]]
                chapters.append(chapter)
    # A few headings end with ":-" instead of a dash; move them out of the body.
    for rule in rules:
        first = rule["blocks"][0] if rule["blocks"] else None
        m = first and rule["heading"].startswith("Rule ") and re.match(r"([A-Z][^.(]{3,220}?)\s*[:.]\s*-\s*(.*)$", first["text"])
        if not m and first and rule["heading"].startswith("Rule "):
            # Headings with a full stop inside them, such as "..., etc., to be published.\u2014"
            m = re.match(r"([A-Z].{3,220}?)\s*(?:\.\s*[\u2014\u2013]|[.:]?\s*-\s*(?=\(1\)|[A-Z]))\s*(.*)$", first["text"])
        if m:
            rule["heading"], first["text"] = m.group(1), m.group(2)
            first["level"] = 1 if first["text"].startswith("(1)") else 0
    if "-act-" in doc_id:
        for rule in rules:
            rule["heading"] = re.sub(r"^Rule (?=\d)", "Section ", rule["heading"])
    doc = {"id": doc_id, "parts": [{"n": 1, "label": "Act" if "-act-" in doc_id else "Rules", "title": ""}],
           "chapters": chapters, "rules": rules, "annexes": []}
    out.write_text(json.dumps(doc, ensure_ascii=False, indent=1))
    print("chapters", len(chapters), "rules", len(rules))
    print("numbers", [r["n"] for r in rules])
    for c in chapters:
        print(c["label"], "|", c["title"], c["rules"])


if __name__ == "__main__":
    main()
