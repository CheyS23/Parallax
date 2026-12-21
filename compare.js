/* Redundancy check: scores every section of one Act against every section of another.
   Scoring carried over from the original Statute Redundancy Explorer:
   - similarity: cosine similarity of TF-IDF weighted words across all sections of both texts
   - shared wording: share of three-word phrases in the shorter section that also appear in the other
   The score is a text measure. It finds candidates for review, not legal conclusions.
   It also flags possible conflicts between matching provisions (see below). */
(function () {
  'use strict';
  const STOP = new Set('a an and are as at be been being but by for from had has have if in into is it its no nor not of on or other so such than that the their them then there thereof thereto these they this those to under upon was were which who whom will with within without any all may shall'.split(' '));
  const CLASSES = {
    dup: { label: 'Near-duplicate', note: 'Near-identical wording. Candidate for consolidation or a cross-reference.' },
    ov: { label: 'Substantial overlap', note: 'Same subject with partly shared wording. Check for inconsistent duties, rates or definitions.' },
    rel: { label: 'Related', note: 'Similar subject matter in different words. Review manually.' },
  };
  const words = (t) => t.toLowerCase().match(/[a-z0-9]+/g) || [];

  /* Possible conflicts: clauses in two matching provisions that say nearly the same thing
     but differ in a figure or time limit, in shall/may, or in a negative. A wording check only:
     the difference may be deliberate, and it cannot see conflicts expressed in different words. */
  const KINDS = {
    figure: 'Different figure or time limit',
    duty: '"Shall" in one, "may" in the other',
    neg: 'Negative wording in one only',
  };
  const NUMW = new Set('one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand lakh lakhs crore crores half twice thrice double'.split(' '));
  const isNum = (t) => /^\d+$/.test(t) || NUMW.has(t);
  const OBL = new Set(['shall', 'must']), PERM = new Set(['may']), NEG = new Set(['not', 'no', 'never', 'nor', 'neither']);
  // Cross-references, list markers and years differ between any two Acts and say nothing about substance.
  const stripRefs = (t) => t
    .replace(/\b(sub-?sections?|sections?|sub-?clauses?|clauses?|sub-?rules?|rules?|chapters?|articles?|schedules?|parts?|forms?|act|ordinance)\s+(no\.?\s*)?[\dA-Z()]+(\s*(,|and|or|to)\s*[\d(][\dA-Z()]*)*/gi, ' ')
    .replace(/\(\w{1,4}\)/g, ' ').replace(/\b(1[89]|20)\d\d\b/g, ' ').replace(/\b\d+\s+of\b/gi, ' ');
  function clausesOf(d) {
    if (!d.cl) {
      d.cl = d.body.split(/[.;:]\s+|\n+|\u2014|\u2013/).map((t) => t.trim())
        .map((t) => ({ text: t, toks: words(stripRefs(t)) })).filter((c) => c.toks.length >= 6);
      for (const c of d.cl) c.set = new Set(c.toks);
    }
    return d.cl;
  }
  function surplus(x, y) {  // words x has more often than y
    const n = new Map();
    for (const t of y) n.set(t, (n.get(t) || 0) + 1);
    const out = [];
    for (const t of x) { const c = n.get(t) || 0; if (c) n.set(t, c - 1); else out.push(t); }
    return out;
  }
  function conflicts(a, b) {
    const A = clausesOf(a), B = clausesOf(b), found = [], used = new Set();
    for (const ca of A) {
      let best = null, bestJ = 0.6;
      for (const cb of B) {
        if (used.has(cb) || cb === ca) continue;
        let inter = 0;
        for (const t of ca.set) if (cb.set.has(t)) inter++;
        const j = inter / (ca.set.size + cb.set.size - inter);
        if (j > bestJ) { bestJ = j; best = cb; }
      }
      if (!best) continue;
      const da = surplus(ca.toks, best.toks), db = surplus(best.toks, ca.toks);
      if (!da.length && !db.length) continue;
      if (da.length + db.length > 10) continue;
      const has = (list, set) => list.some((t) => set.has(t));
      let kind = '';
      if (da.some(isNum) && db.some(isNum)) kind = 'figure';
      // shall/may and negatives only count when almost nothing else differs, or rephrasing sets them off
      else if (da.length + db.length <= 4 && ((has(da, OBL) && has(db, PERM)) || (has(da, PERM) && has(db, OBL)))) kind = 'duty';
      else if (da.length + db.length <= 3 && has(da, NEG) !== has(db, NEG)) kind = 'neg';
      if (!kind) continue;
      used.add(best);
      found.push({ kind, a: ca.text, b: best.text, da: new Set(da), db: new Set(db) });
      if (found.length >= 6) break;
    }
    return found;
  }
  // Clause text with the words that differ from the other clause in bold.
  function markDiff(text, diff, esc) {
    let out = '', pos = 0;
    for (const m of text.matchAll(/[A-Za-z0-9]+/g)) {
      out += esc(text.slice(pos, m.index));
      out += diff.has(m[0].toLowerCase()) ? '<strong class="cmp-diff">' + esc(m[0]) + '</strong>' : esc(m[0]);
      pos = m.index + m[0].length;
    }
    return out + esc(text.slice(pos));
  }

  // A and B are lists of {num, heading, body}. With same = true, B is A and each pair is counted once.
  function analyse(A, B, same) {
    const docs = same ? A : [...A, ...B];
    const df = new Map();
    for (const d of docs) {
      const w = words(d.body);
      d.tri = new Set();
      for (let i = 0; i + 2 < w.length; i++) d.tri.add(w[i] + ' ' + w[i + 1] + ' ' + w[i + 2]);
      d.tf = new Map();
      for (const x of words(d.heading + ' ' + d.body)) {
        if (!STOP.has(x) && x.length > 1 && !/^\d+$/.test(x)) d.tf.set(x, (d.tf.get(x) || 0) + 1);
      }
      for (const x of d.tf.keys()) df.set(x, (df.get(x) || 0) + 1);
    }
    for (const d of docs) {
      let n = 0;
      for (const [x, c] of d.tf) {
        const v = (1 + Math.log(c)) * (Math.log((docs.length + 1) / (df.get(x) + 1)) + 1);
        d.tf.set(x, v);
        n += v * v;
      }
      d.norm = Math.sqrt(n) || 1;
    }
    const pairs = [];
    for (let i = 0; i < A.length; i++) {
      const a = A[i];
      if (a.tf.size < 3) continue;
      for (let j = same ? i + 1 : 0; j < B.length; j++) {
        const b = B[j];
        if (b.tf.size < 3) continue;
        let dot = 0;
        const [s, l] = a.tf.size < b.tf.size ? [a, b] : [b, a];
        for (const [x, v] of s.tf) { const u = l.tf.get(x); if (u) dot += v * u; }
        const cos = dot / (a.norm * b.norm);
        if (cos < 0.2) continue;
        let shared = 0;
        const [ts, tl] = a.tri.size < b.tri.size ? [a.tri, b.tri] : [b.tri, a.tri];
        for (const t of ts) if (tl.has(t)) shared++;
        const cont = ts.size ? shared / ts.size : 0;
        const cls = (cont >= 0.7 || cos >= 0.85) ? 'dup' : (cos >= 0.55 || cont >= 0.3) ? 'ov' : 'rel';
        pairs.push({ i, j, cos, cont, cls, conf: (cos >= 0.4 || cont >= 0.2) ? conflicts(a, b) : [] });
      }
    }
    pairs.sort((p, q) => q.cos - p.cos);
    return pairs;
  }

  // Wraps in <mark> every run of words in text that also appears, as three-word phrases, in the other section.
  function highlight(text, otherTri, esc) {
    const toks = [...text.matchAll(/[A-Za-z0-9]+/g)];
    const on = new Array(toks.length).fill(false);
    for (let i = 0; i + 2 < toks.length; i++) {
      if (otherTri.has((toks[i][0] + ' ' + toks[i + 1][0] + ' ' + toks[i + 2][0]).toLowerCase())) on[i] = on[i + 1] = on[i + 2] = true;
    }
    let out = '', pos = 0, i = 0;
    while (i < toks.length) {
      if (!on[i]) { i++; continue; }
      let j = i;
      while (j + 1 < toks.length && on[j + 1]) j++;
      const s = toks[i].index, e = toks[j].index + toks[j][0].length;
      out += esc(text.slice(pos, s)) + '<mark>' + esc(text.slice(s, e)) + '</mark>';
      pos = e; i = j + 1;
    }
    return out + esc(text.slice(pos));
  }

  window.ConcordCompare = { analyse, highlight, markDiff, CLASSES, KINDS };
})();
