/* Redundancy check: scores every section of one Act against every section of another.
   Scoring carried over from the Statute Redundancy Explorer:
   - similarity: cosine similarity of TF-IDF weighted words across all sections of both texts
   - shared wording: share of three-word phrases in the shorter section that also appear in the other
   The score is a text measure. It finds candidates for review, not legal conclusions. */
(function () {
  'use strict';
  const STOP = new Set('a an and are as at be been being but by for from had has have if in into is it its no nor not of on or other so such than that the their them then there thereof thereto these they this those to under upon was were which who whom will with within without any all may shall'.split(' '));
  const CLASSES = {
    dup: { label: 'Near-duplicate', note: 'Near-identical wording. Candidate for consolidation or a cross-reference.' },
    ov: { label: 'Substantial overlap', note: 'Same subject with partly shared wording. Check for inconsistent duties, rates or definitions.' },
    rel: { label: 'Related', note: 'Similar subject matter in different words. Review manually.' },
  };
  const words = (t) => t.toLowerCase().match(/[a-z0-9]+/g) || [];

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
        pairs.push({ i, j, cos, cont, cls });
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

  window.RulebookCompare = { analyse, highlight, CLASSES };
})();
