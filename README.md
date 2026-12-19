# Statute Redundancy Explorer

Load two Acts and see overlapping or duplicate provisions side by side.

The explorer splits each Act into numbered sections, scores every section of one Act against every section of the other, and labels each pair as a near-duplicate, a substantial overlap or related. Shared wording is highlighted in a side-by-side view.

It grew out of statutory analysis of state business, welfare fund and cess legislation, where the same boards, contributions and recovery clauses recur across Acts.

## Use

Open `index.html` in a browser. There is no server and nothing to install; the text you load stays on your machine.

- Paste the text of each Act, or choose a `.txt`, `.pdf` or `.docx` file. Reading PDF and Word files fetches a reader library from a CDN the first time.
- "Load sample Acts" fills in two short illustrative Acts written for the demo. They are not real legislation.
- Adjust the minimum similarity, show only the best match per section, or export the pairs as CSV.

## How it scores

- **Similarity:** cosine similarity of TF-IDF weighted words across all sections of both Acts.
- **Shared wording:** the share of three-word phrases in the shorter section that also appear in the other.

The score is a text measure. It finds candidates for review; whether two provisions are legally redundant is a judgment for the reader.
