# Parallax

Parallax finds where Indian laws overlap and conflict. Type the name of one Act and it is read against a library of 79 Acts and sets of rules, showing which provisions are duplicated elsewhere, which overlap, and which set different terms for the same thing.

**Live site:** https://cheys23.github.io/Parallax/ (runs in a browser, nothing to install)

Indian statutes repeat and contradict each other, and courts spend years deciding which one wins. The aim is to give a drafter or researcher a shortlist of provisions to consolidate or harmonise, in place of reading every Act against every other by hand.

**Status:** a project in progress. The site works and can be tried now; the library, the checks and the list of documented conflicts are still being extended.

## Try it

- **[Three-minute tour](https://cheys23.github.io/Parallax/#tour)**: five steps through the live site, from a real conflict between two Acts to the tool finding it.
- **[Documented conflicts](https://cheys23.github.io/Parallax/#cases)**: seven cases where two or more Acts collided and a court had to choose.
- **[Scan one Act against the library](https://cheys23.github.io/Parallax/#compare~code-on-wages-2019~all)**: the Code on Wages against the other 78 texts.

## What it does

- **Library:** 73 Acts and 6 sets of rules, found by State, by area of law (family, commercial, insurance, property, labour, criminal and more) or by typing a name.
- **Find overlaps:** type the name of one Act and the site checks it against every other text in the library, ranking the ones with overlapping or possibly conflicting provisions.
- **Matching in substance:** provisions are also matched on legal concepts (fine, penalty and punishable count as one idea), so differently worded provisions on the same subject are found, and two provisions on the same subject that set a different time limit, term of imprisonment, fine or age are flagged as possible conflicts.
- **In force or not:** every Act and set of rules carries a status label.
- **Documented conflicts:** seven real cases where two or more Acts in the library collided and a court had to choose between them, each linked to the provisions on both sides and to its source.
- **Reader:** each text laid out section by section, with links between provisions, bookmarks and full-text search across the library.
- **Compare:** pick two Acts or sets of rules and see matching provisions labelled as near-duplicate, substantial overlap or related, with shared wording highlighted. Pick the same text twice to look inside a single text.
- **Possible conflicts:** within matching provisions, Compare flags clauses that say nearly the same thing but differ in a figure, a time limit, shall or may, or a negative. For example, the Code on Wages allows removal-of-difficulties orders for three years and the Code on Social Security for two.
- **Paste or upload:** [`paste.html`](paste.html) is the original explorer. Paste text or load a `.txt`, `.pdf` or `.docx` file for Acts that are not in the library. Nothing is uploaded; reading PDF and Word files fetches a reader library from a CDN the first time.

The work grew out of statutory analysis of state business, welfare fund and cess legislation, where the same boards, contributions and recovery clauses recur across Acts.

## How it scores

- **Similarity:** cosine similarity of TF-IDF weighted words across all sections of both texts.
- **Shared wording:** the share of three-word phrases in the shorter section that also appear in the other.
- **Similar in substance:** the same similarity measure over legal concepts in place of words, so that fine, penalty and punishable count as one idea. This finds provisions on the same subject that are worded differently.
- **Possible conflict in wording:** each provision is split into clauses; a clause is paired with the closest clause on the other side (at least 60% of words in common), and the pair is flagged when the few words that differ include a number on both sides, shall against may, or a negative on one side only. Cross-references, list markers and years are ignored.
- **Possible conflict in substance:** where two provisions are on the same subject and each states one time limit, prison term, fine or age, the pair is flagged when those differ.

These are text measures. They find candidates for review; whether two provisions are legally redundant or in conflict is a judgment for the reader. A flagged difference may be deliberate, and a conflict that turns on legal reasoning, as most of the documented ones do, will not be found.

## Sources and limits

- Most Acts come from [India Code](https://www.indiacode.gov.in), the Government of India's repository. Intellectual property Acts and rules come from the IP India and Copyright Office sites. Each entry links to its source.
- The library is a selection, not the whole statute book, and State legislation is thin: India Code holds most State Acts as PDFs only.
- The text has not been checked against later amendments. Use the official source before relying on any provision.
- Acts imported from India Code are shown in reading pages of 25 sections because the source does not record chapters per section. Schedules are not included.
- The Karnataka Shops and Commercial Establishments Act text comes from PRS Legislative Research, not an official site.

## Run it

The quickest way is the [live site](https://cheys23.github.io/Parallax/). To run a copy on your own computer you need Git and Python 3:

    git clone https://github.com/CheyS23/Parallax.git
    cd Parallax
    python3 -m http.server 8000

Then open http://127.0.0.1:8000. There is no build step; any static file server works.

### AI answers (optional, local only)

The live site has no AI assistant. `server.py` adds an Ask AI panel that answers from the text and cites the provision. It calls the Claude API, so it needs your own credentials:

    python3 -m venv .venv
    .venv/bin/pip install -r requirements.txt
    export ANTHROPIC_API_KEY=your-key
    .venv/bin/python server.py

Then open http://127.0.0.1:8765.

## How the text is prepared

The scripts in `tools/` read each source and write one JSON file per Act or set of rules into `data/`. `tools/import_indiacode.py` imports a batch of Acts from India Code (`tools/indiacode_batch.json` lists them). `data/library.json` is the catalogue and holds each entry's source, version and status notes.
