"""Import Acts from India Code (indiacode.gov.in), the official repository of Indian legislation.

Usage:
    python tools/import_indiacode.py tools/indiacode_batch.json /path/to/cache-dir

The batch file lists the Acts to import: title, the id to save under, the State
("CENTRAL" for Acts of Parliament) and the area of law. India Code holds each
section as a record with its number, heading, text and footnotes, so the
wording is copied as it stands. Footnotes are left out; the square brackets that
mark amended text stay. Each Act is saved to data/<id>.json and its catalogue
entry is written to data/indiacode_catalogue.json for merging into the library.
"""
import html
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"
API = "https://indiacode.gov.in/server/api/discover/search/objects?"
MARKER = re.compile(r"^\[?\((\d{1,2}[A-Z]?|[a-z]{1,4})\)")
ROMANS = {"i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii", "xiii", "xiv", "xv"}
GROUP = 25  # sections per reading page when India Code records no chapters


def get(params, cache):
    url = API + urllib.parse.urlencode(params, safe=",")
    path = cache / (re.sub(r"[^A-Za-z0-9]+", "_", url[len(API):])[:180] + ".json")
    if not path.exists():
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=90) as res:
            path.write_bytes(res.read())
        time.sleep(0.3)  # be gentle with the server
    result = json.loads(path.read_text())["_embedded"]["searchResult"]
    return result


def records(params, cache):
    out, page = [], 0
    while True:
        result = get(dict(params, size=100, page=page), cache)
        out += [o["_embedded"]["indexableObject"] for o in result.get("_embedded", {}).get("objects", [])]
        page += 1
        if page >= result["page"]["totalPages"]:
            return out


def field(record, key, default=""):
    values = record["metadata"].get(key)
    return values[0]["value"] if values else default


def norm(title):
    return re.sub(r"[^a-z0-9]+", " ", re.sub(r"^the\s+", "", title.lower())).strip()


def blocks_of(body):
    body = re.sub(r"(?s)<sup>.*?</sup>", "", body)
    body = re.sub(r"(?i)</t[dh]>", " | ", body)
    body = re.sub(r"(?i)<(?:br|hr|/?p|/?div|/?tr|/?table|/?li|/?center|/?blockquote)\b[^>]*>", "\n", body)
    blocks, prev = [], None
    for line in body.split("\n"):
        text = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", line))).strip(" |")
        if not text:
            continue
        level, m = 0, MARKER.match(text)
        if m and " | " not in text:
            inner = m.group(1)
            follows = len(inner) == 1 and prev and ord(inner) == ord(prev) + 1
            if inner[0].isdigit():
                level, prev = 1, None
            elif inner in ROMANS and not follows:
                level = 3
            else:
                level = 2
                prev = inner if len(inner) == 1 else prev
        blocks.append({"t": "p", "text": text, "level": level})
    return blocks


def number_key(n):
    m = re.match(r"(\d+)([A-Z]*)", n)
    return (int(m.group(1)), m.group(2)) if m else (10 ** 6, n)


def order_of(record):
    try:
        return float(field(record, "dc.identifier.order_number", "0") or 0)
    except ValueError:
        return 0.0


def import_act(entry, cache):
    state = entry.get("state", "CENTRAL")
    found = [r for r in records({"query": 'dc.title:"%s"' % entry["title"], "f.identifier_collection": "ACT,equals", "dsoType": "ITEM"}, cache)
             if norm(r["name"]) == norm(entry["title"]) and field(r, "dc.identifier.state_name").upper() == state.upper()]
    if not found:
        return None, "not found on India Code"
    act = found[0]
    act_id = field(act, "dc.identifier.act_id")
    sections = records({"f.act_id": act_id + ",equals", "f.identifier_collection": "SECTION,equals"}, cache)
    seen, rules = set(), []
    for s in sorted(sections, key=lambda r: (order_of(r), number_key(field(r, "dc.identifier.section_number")))):
        n = field(s, "dc.identifier.section_number").strip().replace(" ", "").upper().rstrip(".")
        if not re.match(r"\d+[A-Z]*$", n) or n in seen:
            continue
        seen.add(n)
        blocks = blocks_of(field(s, "dc.identifier.section_page_note"))
        if not blocks:  # some sections, often ones not yet brought into force, have a heading but no text there
            blocks = [{"t": "p", "text": "[India Code gives the heading of this section but not its text. See the official source.]", "level": 0}]
        rules.append({"n": n, "heading": re.sub(r"\s+", " ", html.unescape(s["name"])).strip(" .") or "Section " + n,
                      "blocks": blocks, "part": 1, "_chapter": field(s, "dc.identifier.chapter_name") or field(s, "dc.identifier.chapter")})
    if len(rules) < 3:
        return None, "India Code has no section text for it (%d sections)" % len(rules)
    chapters = []
    named = [r for r in rules if r["_chapter"]]
    for i, rule in enumerate(rules):
        name = rule.pop("_chapter")
        if len(named) > len(rules) / 2:
            if not chapters or chapters[-1]["_name"] != name:
                chapters.append({"n": len(chapters) + 1, "label": "Chapter " + str(len(chapters) + 1), "title": name or "", "part": 1, "_name": name})
        elif i % GROUP == 0:
            chapters.append({"n": len(chapters) + 1, "label": "Sections", "title": "", "part": 1, "_name": None})
        rule["chapter"] = chapters[-1]["n"]
    for c in chapters:
        nums = [r["n"] for r in rules if r["chapter"] == c["n"]]
        c["rules"] = [nums[0], nums[-1]]
        if c.pop("_name") is None:
            c["label"], c["title"] = "Sections", "%s to %s" % (nums[0], nums[-1])
    doc = {"id": entry["id"], "parts": [{"n": 1, "label": "Act", "title": ""}], "chapters": chapters, "rules": rules, "annexes": []}
    (DATA / (entry["id"] + ".json")).write_text(json.dumps(doc, ensure_ascii=False, indent=1))
    year = field(act, "dc.date.act_year")
    place = "India (Central)" if state.upper() == "CENTRAL" else state
    title = re.sub(r"^The\s+", "", act["name"]).strip()
    catalogue = {
        "id": entry["id"], "file": entry["id"] + ".json", "kind": "act", "title": title, "short": title,
        "jurisdiction": place, "year": int(year) if year.isdigit() else year, "subject": entry["subject"],
        "department": field(act, "dc.identifier.department_name") or field(act, "dc.identifier.ministry_name"),
        "citation": ("Act %s of %s" % (field(act, "dc.identifier.act_number"), year)) if place == "India (Central)" else ("%s Act %s of %s" % (place, field(act, "dc.identifier.act_number"), year)),
        "sourceName": "India Code, Legislative Department, Government of India (indiacode.gov.in)",
        "sourceUrl": "https://indiacode.gov.in/handle/" + act["handle"], "retrieved": time.strftime("%Y-%m-%d"),
        "textVersion": "As published section by section on India Code on the retrieval date.",
        "status": "repealed" if field(act, "dc.identifier.repealed") == "true" else "in-force",
        "statusNote": "India Code publishes the text with amendments worked in and marks them with square brackets. The text here has not been checked against the amending Acts. Schedules to the Act are not included.",
        "amendments": [], "editorialNote": "The wording is copied from India Code's section records as it stands. Footnotes recording each amendment are left out." + ("" if len(named) > len(rules) / 2 else " India Code does not record this Act's chapters section by section, so the sections are shown in groups of %d." % GROUP),
    }
    if entry.get("examples"):
        catalogue["examples"] = entry["examples"]
    return catalogue, "%d sections, %d reading pages, %d empty" % (len(rules), len(chapters), sum(1 for r in rules if r["blocks"][0]["text"].startswith("[India Code gives")))


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    cache = Path(sys.argv[2])
    cache.mkdir(parents=True, exist_ok=True)
    out = []
    for entry in json.loads(Path(sys.argv[1]).read_text()):
        try:
            catalogue, note = import_act(entry, cache)
        except Exception as err:  # one bad Act should not stop the batch
            catalogue, note = None, "failed: %r" % err
        print(("OK   " if catalogue else "SKIP ") + entry["id"] + ": " + note, flush=True)
        if catalogue:
            out.append(catalogue)
    (DATA / "indiacode_catalogue.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
