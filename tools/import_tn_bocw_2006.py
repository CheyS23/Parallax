"""Import the Tamil Nadu BOCW Rules, 2006 from the official PDF into structured JSON.

Usage:
    python tools/import_tn_bocw_2006.py /path/to/labemp_rules_2006.pdf

Source PDF (Government of Tamil Nadu):
    https://cms.tn.gov.in/cms_migrated/document/rules_regulations/labemp_rules_2006.pdf

The wording of every rule is kept exactly as it appears in the PDF, including
its misprints. Only the structure is normalised: rule numbers, chapter numbers
and part numbers, which the PDF sometimes misprints ("!72." for rule 172,
"CHAPTER-111" for Chapter III, "PARTY." for Part V).
"""
import json
import re
import sys
from pathlib import Path

import pypdf

OUT = Path(__file__).resolve().parent.parent / "data" / "tn-bocw-rules-2006.json"

ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII",
         "XIII", "XIV", "XV", "XVI", "XVII", "XVIII", "XIX", "XX", "XXI", "XXII", "XXIII",
         "XXIV", "XXV", "XXVI", "XXVII", "XXVIII", "XXIX", "XXX", "XXXI", "XXXII"]

# Headings the PDF prints without the word CHAPTER / PART, keyed by the title line.
UNMARKED_CHAPTERS = {"Runways and Ramps."}
UNMARKED_PARTS = {"PARTY."}

# Rule headings the generic splitter gets wrong, fixed by hand after review.
HEADING_OVERRIDES = {}

# Annex titles the PDF does not print as a clear first line.
ANNEX_TITLES = {
    "schedule-13": "Forms",
    "form-2": "Certificate of Registration",
    "form-25": "Annual Return of Employer to be sent to the Registering Officer",
    "form-8": "Certificate of test and Examination of wire-ropes before being taken into use",
}


def page_texts(pdf_path):
    reader = pypdf.PdfReader(pdf_path)
    pages = []
    for page in reader.pages:
        plain = page.extract_text() or ""
        try:
            layout = page.extract_text(extraction_mode="layout") or ""
        except Exception:
            layout = ""
        # Rotated (landscape) pages lose most of their text in layout mode.
        rotated = len(layout.strip()) < 0.6 * len(plain.strip())
        pages.append({"text": plain if rotated else layout, "rotated": rotated})
    return pages


PAGE_NO = re.compile(r"^\s*[-.]?\s*\d{1,3}\s*-?\s*$")


def clean_lines(pages):
    """Return [(page_number, line)] without the printed page numbers."""
    out = []
    for i, page in enumerate(pages, start=1):
        lines = page["text"].split("\n")
        # Printed page numbers sit in the first few lines of each page ("-67-").
        head = 0
        while head < len(lines) and head < 6 and (not lines[head].strip() or PAGE_NO.match(lines[head])):
            head += 1
        tail = len(lines)
        while tail > head and (not lines[tail - 1].strip() or PAGE_NO.match(lines[tail - 1])):
            tail -= 1
        if out and out[-1][1] != "":
            pass
        for line in lines[head:tail]:
            out.append((i, line.rstrip()))
    return out


def norm_num(s):
    return s.replace("!", "1").replace("l", "1").replace("I", "1").replace("O", "0")


RULE_HEAD = re.compile(r"^\s*([0-9!lIO]{1,3})\s*[.,:]\s*,?\s*(\S.*)$")
MARKER = re.compile(r"^(\((?:\d{1,2}|[a-z]{1,4}|[IVXl]{1,4})\))")
STARTS_PARA = re.compile(r"^(Provided|Explanation|Note\b|NOTE\b|TABLE\b|Table\b)")
SEPARATOR = re.compile(r"\s*[.:,]?\s*[-\u2013\u2014]{1,2}\s*(?=[A-Z(]|$)|\s*[.:]\s*[-\u2013\u2014]{1,2}\s*|\s+[-\u2013\u2014]{1,2}\s+")
BODY_START = re.compile(r"\.?\s+(?=(?:The employer shall|An employer shall|Every employer|\([1lI]\)\s|\(a\)\s))")
ROMANS = {"i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii", "xiii", "xiv", "xv"}


def is_table_line(line):
    s = line.strip()
    if not s or MARKER.match(s):
        return False
    return len(re.findall(r"\S\s{4,}\S", s)) >= 2


def squeeze(s):
    return re.sub(r"\s+", " ", s).strip()


def build_blocks(lines):
    """Reflow wrapped lines into paragraphs; keep tables as preformatted text."""
    blocks = []
    cur = None
    blank = False
    for line in lines:
        s = line.strip()
        if not s:
            blank = True
            continue
        if is_table_line(line):
            if cur and cur["t"] == "pre":
                cur["text"] += "\n" + line.rstrip()
            else:
                cur = {"t": "pre", "text": line.rstrip()}
                blocks.append(cur)
            blank = False
            continue
        new_para = (
            cur is None
            or cur["t"] == "pre"
            or MARKER.match(s)
            or STARTS_PARA.match(s)
            or (blank and re.search(r"[.;:\u2014-]$", cur["text"]))
        )
        if new_para:
            cur = {"t": "p", "text": s}
            blocks.append(cur)
        else:
            cur["text"] += " " + s
        blank = False

    prev_letter = None
    for b in blocks:
        if b["t"] == "pre":
            b["text"] = dedent(b["text"])
            continue
        b["text"] = squeeze(b["text"])
        m = MARKER.match(b["text"])
        level = 0
        if m:
            inner = m.group(1)[1:-1]
            if inner.isdigit() or inner in ("l", "I"):
                level = 1
                prev_letter = None
            elif inner.lower() in ROMANS and not (
                len(inner) == 1 and prev_letter and ord(inner) == ord(prev_letter) + 1
            ) and not (inner == "i" and prev_letter is None and False):
                level = 3
            else:
                level = 2
                prev_letter = inner if len(inner) == 1 else prev_letter
        b["level"] = level
    return blocks


def dedent(text):
    lines = text.split("\n")
    pad = min(len(l) - len(l.lstrip()) for l in lines if l.strip())
    return "\n".join(l[pad:] for l in lines)


def split_heading(n, blocks):
    """Split 'Heading.- body text' in the first block into heading and body."""
    if n in HEADING_OVERRIDES:
        heading = HEADING_OVERRIDES[n]
        first = blocks[0]["text"]
        idx = first.find(heading)
        rest = first[idx + len(heading):] if idx >= 0 else first
        rest = re.sub(r"^\s*[.:,]?\s*[-\u2013\u2014]*\s*", "", rest)
    else:
        first = blocks[0]["text"]
        found = [m for m in (SEPARATOR.search(first), BODY_START.search(first)) if m]
        if found:
            m = min(found, key=lambda m: m.start())
            heading, rest = first[:m.start()], first[m.end():]
        else:
            heading, rest = first, ""
    heading = squeeze(heading).strip(" .,:;-")
    rest = rest.strip()
    if rest:
        blocks[0]["text"] = rest
        m = MARKER.match(rest)
        blocks[0]["level"] = 1 if (m and norm_num(m.group(1)[1:-1]).isdigit()) else 0
    else:
        blocks.pop(0)
    return heading


def parse(pdf_path):
    pages = page_texts(pdf_path)
    lines = clean_lines(pages)

    # The rules end where Schedule I begins.
    end = next(i for i, (_, l) in enumerate(lines)
               if re.match(r"^\s*SCHEDULE\s*[-\u2013]?\s*[I1l]\s*\.?\s*$", l, re.I))

    parts, chapters, rules = [], [], []
    cur_rule = None
    expected = 1
    pending_title = None  # ("part"|"chapter", object) waiting for its title line(s)

    def close_rule():
        nonlocal cur_rule
        if cur_rule:
            blocks = build_blocks(cur_rule.pop("_lines"))
            cur_rule["heading"] = split_heading(cur_rule["n"], blocks)
            cur_rule["blocks"] = blocks
            rules.append(cur_rule)
            cur_rule = None

    def start_part(title=None):
        nonlocal pending_title
        close_rule()
        p = {"n": len(parts) + 1, "label": "Part " + ROMAN[len(parts) + 1], "title": title or ""}
        parts.append(p)
        pending_title = None if title else ("part", p)

    def start_chapter(title=None):
        nonlocal pending_title
        close_rule()
        c = {"n": len(chapters) + 1, "label": "Chapter " + ROMAN[len(chapters) + 1],
             "title": title or "", "part": parts[-1]["n"] if parts else None}
        chapters.append(c)
        pending_title = None if title else ("chapter", c)

    for page, line in lines[:end]:
        s = line.strip()
        if not parts and not re.match(r"^PART\b", s):
            continue  # notification preamble
        if s in UNMARKED_PARTS or re.match(r"^PART\b", s):
            start_part()
            continue
        if re.match(r"^CHAPTER\b", s):
            start_chapter()
            continue
        if s in UNMARKED_CHAPTERS:
            start_chapter(s.strip(" ."))
            continue
        m = RULE_HEAD.match(line)
        if m and norm_num(m.group(1)).isdigit() and int(norm_num(m.group(1))) == expected \
                and re.match(r"[A-Z,]", m.group(2)):
            close_rule()
            pending_title = None
            cur_rule = {"n": expected, "chapter": chapters[-1]["n"], "part": parts[-1]["n"],
                        "page": page, "_lines": [m.group(2)]}
            expected += 1
            continue
        if pending_title and s:
            kind, obj = pending_title
            obj["title"] = squeeze(obj["title"] + " " + s)
            continue
        if cur_rule is not None:
            cur_rule["_lines"].append(line)
    close_rule()

    for c in chapters:
        c["title"] = c["title"].strip(" .-\u2022")
        nums = [r["n"] for r in rules if r["chapter"] == c["n"]]
        c["rules"] = [nums[0], nums[-1]] if nums else None
    for p in parts:
        p["title"] = p["title"].strip(" .-\u2022")
    # Chapter I has no title of its own in the PDF; Part I's title sits above it.
    if chapters and not chapters[0]["title"]:
        chapters[0]["title"] = parts[0]["title"]

    annexes = parse_annexes(lines[end:], pages)
    return {"parts": parts, "chapters": chapters, "rules": rules, "annexes": annexes,
            "pageCount": len(pages)}


ANNEX_HEAD = re.compile(r"^\s*(SCHEDULE|SCHEDUI\.E|FORM)\s*[-\u2013]?\s*([IVXl1]+)\s*[.,]?\s*$", re.I)


def roman_to_int(s):
    s = s.replace("l", "I").replace("1", "I")
    vals = {"I": 1, "V": 5, "X": 10}
    total = 0
    for a, b in zip(s, s[1:] + " "):
        v = vals[a]
        total += -v if b in vals and vals[b] > v else v
    return total


def parse_annexes(lines, pages):
    annexes = []
    cur = None
    counters = {"SCHEDULE": 0, "FORM": 0}
    for page, line in lines:
        m = ANNEX_HEAD.match(line)
        if m:
            kind = "FORM" if m.group(1).upper() == "FORM" else "SCHEDULE"
            n = roman_to_int(m.group(2))
            # Accept only the next number or a small jump, so stray matches are ignored.
            if counters[kind] < n <= counters[kind] + 3:
                counters[kind] = n
                cur = {"kind": kind.lower(), "n": n,
                       "label": ("Schedule " if kind == "SCHEDULE" else "Form ") + ROMAN[n],
                       "id": ("schedule-" if kind == "SCHEDULE" else "form-") + str(n),
                       "page": page, "_lines": []}
                annexes.append(cur)
                continue
        if cur is not None:
            cur["_lines"].append(line)
    for a in annexes:
        body = a.pop("_lines")
        while body and not body[0].strip():
            body.pop(0)
        while body and not body[-1].strip():
            body.pop()
        is_ref = re.compile(r"^[\[\({]+\s*See\b", re.I)
        head = [l.strip() for l in body if l.strip()][:6]
        ref = next((l for l in head if is_ref.match(l)), "")
        a["see"] = squeeze(ref).strip(" .")
        named = [l for l in head if not is_ref.match(l)]
        title = named[0] if named else ""
        if len(title) >= 62 and len(named) > 1:
            title += " " + named[1]  # the title wrapped onto a second line
        title = re.split(r"\.\s*-|:-|\s-\s|\.\s", squeeze(title))[0]
        a["title"] = ANNEX_TITLES.get(a["id"]) or title.strip(" .()") or a["label"]
        text = "\n".join(body)
        text = re.sub(r"\n{3,}", "\n\n", text)
        a["text"] = dedent(text) if text.strip() else ""
    return annexes


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    data = parse(sys.argv[1])
    doc = {
        "id": "tn-bocw-rules-2006",
        **data,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(doc, ensure_ascii=False, indent=1))
    rules = doc["rules"]
    print("parts", len(doc["parts"]), "chapters", len(doc["chapters"]),
          "rules", len(rules), "annexes", len(doc["annexes"]))
    print("wrote", OUT, OUT.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
