/* Redundancy check: scores every section of one Act against every section of another.
   Scoring carried over from the original Statute Redundancy Explorer:
   - similarity: cosine similarity of TF-IDF weighted words across all sections of both texts
   - shared wording: share of three-word phrases in the shorter section that also appear in the other
   The score is a text measure. It finds candidates for review, not legal conclusions.
   - substance: the same cosine measure over legal concepts instead of words, so provisions that
     use different words for the same idea still match
   It also flags possible conflicts between matching provisions (see below). */
(function () {
  'use strict';
  const STOP = new Set('a an and are as at be been being but by for from had has have if in into is it its no nor not of on or other so such than that the their them then there thereof thereto these they this those to under upon was were which who whom will with within without any all may shall'.split(' '));
  const CLASSES = {
    dup: { label: 'Near-duplicate', note: 'Near-identical wording. Candidate for consolidation or a cross-reference.' },
    ov: { label: 'Substantial overlap', note: 'Same subject with partly shared wording. Check for inconsistent duties, rates or definitions.' },
    mean: { label: 'Similar in substance', note: 'Different wording, but the two provisions deal with the same legal subject. Matched on legal concepts (for example fine, penalty and punishable are treated as one idea), not on shared phrases.' },
    rel: { label: 'Related', note: 'Similar subject matter in different words. Review manually.' },
  };
  const words = (t) => t.toLowerCase().match(/[a-z0-9]+/g) || [];
  const SEM = 0.42;  // concept similarity at which two provisions count as similar in substance

  /* Possible conflicts: clauses in two matching provisions that say nearly the same thing
     but differ in a figure or time limit, in shall/may, or in a negative. A wording check only:
     the difference may be deliberate, and it cannot see conflicts expressed in different words. */
  const KINDS = {
    limit: 'Same subject, different time limit',
    jail: 'Same subject, different term of imprisonment',
    fine: 'Same subject, different fine or penalty',
    age: 'Same subject, different age',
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

  /* Meaning, not wording. Each word is reduced to a legal concept: plurals and endings are folded,
     and words that drafters use for the same idea are treated as one. Two provisions that share
     concepts score as similar in substance even when they share no phrases. */
  const GROUPS = [
    'penalty penal fine punish punishable punishment imprisonment imprison offence offender contravene contravention violate violation conviction convict',
    'appeal appellate appellant revision',
    'court tribunal forum bench judge magistrate adjudicate adjudicating adjudication',
    'employee worker workman workmen labourer staff',
    'employer occupier management',
    'wage salary remuneration emolument pay',
    'marriage marry married matrimonial wedlock solemnize solemnise spouse husband wife',
    'divorce dissolution dissolve',
    'child minor infant children',
    'guardian guardianship custody ward',
    'inherit inheritance succession succeed devolve devolution heir intestate intestacy',
    'will testament testator bequest bequeath legacy legatee',
    'contract agreement',
    'compensation damages indemnify indemnity reparation restitution',
    'licence license permit authorisation authorization',
    'register registration registrar',
    'cancel cancellation revoke revocation suspend suspension rescind withdraw withdrawal',
    'prohibit prohibition forbid restrain restriction restrict bar',
    'notice intimation notify notification inform',
    'inspect inspection inspector search seizure seize',
    'rule regulation byelaw',
    'complaint petition plaint application',
    'consent assent',
    'fraud fraudulent deceit cheat cheating misrepresentation dishonest dishonestly',
    'bribe gratification corrupt corruption',
    'death die deceased dead',
    'insure insurer insurance assurance',
    'company corporation corporate firm',
    'transfer assign assignment conveyance convey',
    'sale sell sold purchase buyer seller',
    'tax duty cess levy',
    'exempt exemption exclude exclusion',
    'audit auditor account',
    'debt loan borrow creditor debtor',
    'lease tenancy tenant landlord rent',
    'mortgage charge pledge security hypothecation',
    'maintenance alimony',
    'adopt adoption adoptive',
    'trademark mark',
    'infringe infringement piracy',
    'pollution pollutant effluent emission discharge',
    'limitation barred',
    'arbitration arbitrator arbitral conciliation mediation',
    'liquidation winding insolvency bankruptcy insolvent bankrupt',
    'delegate delegation',
  ];
  const stem = (w) => {
    if (w.length > 4) {
      if (w.endsWith('ies')) w = w.slice(0, -3) + 'y';
      else if (/(s|x|ch|sh)es$/.test(w)) w = w.slice(0, -2);
      else if (w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
    }
    if (w.length > 6 && w.endsWith('ing')) w = w.slice(0, -3);
    else if (w.length > 5 && w.endsWith('ed')) w = w.slice(0, -2);
    return w;
  };
  const CONCEPT = new Map();
  for (const g of GROUPS) { const ws = g.split(' '); for (const w of ws) CONCEPT.set(stem(w), '#' + ws[0]); }
  const concept = (w) => { const t = stem(w); return CONCEPT.get(t) || t; };

  /* Conflicts in substance: two provisions on the same subject that set a different time limit,
     term of imprisonment, fine or age, however each is worded. */
  const UN = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  const MULT = { hundred: 100, thousand: 1e3, lakh: 1e5, lakhs: 1e5, crore: 1e7, crores: 1e7 };
  const UNIT = { hour: 1 / 24, hours: 1 / 24, day: 1, days: 1, week: 7, weeks: 7, month: 30, months: 30, year: 365, years: 365 };
  function readNumber(t, i) {  // [value, index after it] or null
    const start = i;
    let v;
    if (/^\d/.test(t[i])) { v = Number(t[i].replace(/,/g, '')); i++; while (MULT[t[i]]) { v *= MULT[t[i]]; i++; } }
    else {
      let total = 0, cur = 0;
      for (;;) {
        const w = t[i];
        if (UN[w]) cur += UN[w];
        else if (w === 'hundred' && i > start) cur *= 100;
        else if (MULT[w] && w !== 'hundred' && i > start) { total += (cur || 1) * MULT[w]; cur = 0; }
        else break;
        i++;
      }
      v = total + cur;
    }
    return i > start && v > 0 ? [v, i] : null;
  }
  function termsOf(d) {
    if (d.terms) return d.terms;
    d.terms = [];
    for (const clause of d.body.split(/[.;]\s+|\n+/)) {
      const low = clause.toLowerCase();
      const t = low.match(/[a-z]+|\d[\d,]*\d|\d/g) || [];
      for (let i = 0; i < t.length;) {
        const n = readNumber(t, i);
        if (!n) { i++; continue; }
        const [v, j] = n, used = t.slice(i, j).join(',').split(',');
        let kind = '', val = v;
        if (UNIT[t[j]]) {
          val = v * UNIT[t[j]]; used.push(t[j]);
          if (/imprisonment/.test(low)) kind = 'jail';
          else if (UNIT[t[j]] === 365 && /\bage\b/.test(low)) kind = 'age';
          else if (/within|not later than|expiry|expiration|period of|limitation/.test(low)) kind = 'limit';
        } else if ((t[j] === 'rupees' || t[i - 1] === 'rupees' || t[i - 1] === 'rs') && /\bfine\b|penalty/.test(low)) kind = 'fine';
        if (kind) d.terms.push({ kind, val, text: clause.trim(), used: new Set(used) });
        i = j;
      }
    }
    return d.terms;
  }
  function substance(a, b) {
    const out = [];
    for (const kind of ['limit', 'jail', 'fine', 'age']) {
      const ta = termsOf(a).filter((x) => x.kind === kind), tb = termsOf(b).filter((x) => x.kind === kind);
      // only when each side sets exactly one such figure, so like is compared with like
      if (!ta.length || !tb.length || new Set(ta.map((x) => x.val)).size !== 1 || new Set(tb.map((x) => x.val)).size !== 1) continue;
      if (ta[0].val === tb[0].val) continue;
      out.push({ kind, a: ta[0].text, b: tb[0].text, da: ta[0].used, db: tb[0].used });
    }
    return out;
  }

  // A and B are lists of {num, heading, body}. With same = true, B is A and each pair is counted once.
  function analyse(A, B, same) {
    const docs = same ? A : [...A, ...B];
    const df = new Map(), cdf = new Map();
    for (const d of docs) {
      const w = words(d.body);
      d.tri = new Set();
      for (let i = 0; i + 2 < w.length; i++) d.tri.add(w[i] + ' ' + w[i + 1] + ' ' + w[i + 2]);
      d.tf = new Map();
      for (const x of words(d.heading + ' ' + d.body)) {
        if (!STOP.has(x) && x.length > 1 && !/^\d+$/.test(x)) d.tf.set(x, (d.tf.get(x) || 0) + 1);
      }
      for (const x of d.tf.keys()) df.set(x, (df.get(x) || 0) + 1);
      d.cv = new Map();
      for (const x of words(d.heading + ' ' + d.body)) {
        if (!STOP.has(x) && x.length > 1 && !/^\d+$/.test(x)) { const c = concept(x); d.cv.set(c, (d.cv.get(c) || 0) + 1); }
      }
      for (const x of d.cv.keys()) cdf.set(x, (cdf.get(x) || 0) + 1);
      d.hc = new Set(words(d.heading).filter((x) => !STOP.has(x) && x.length > 1).map(concept));
    }
    for (const d of docs) {
      let n = 0;
      for (const [x, c] of d.tf) {
        const v = (1 + Math.log(c)) * (Math.log((docs.length + 1) / (df.get(x) + 1)) + 1);
        d.tf.set(x, v);
        n += v * v;
      }
      d.norm = Math.sqrt(n) || 1;
      let cn = 0;
      for (const [x, c] of d.cv) {
        const v = (1 + Math.log(c)) * (Math.log((docs.length + 1) / (cdf.get(x) + 1)) + 1);
        d.cv.set(x, v);
        cn += v * v;
      }
      d.cnorm = Math.sqrt(cn) || 1;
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
        let cdot = 0;
        const [cs, cl] = a.cv.size < b.cv.size ? [a, b] : [b, a];
        for (const [x, v] of cs.cv) { const u = cl.cv.get(x); if (u) cdot += v * u; }
        const sem = cdot / (a.cnorm * b.cnorm);
        if (cos < 0.2 && sem < 0.35) continue;
        let shared = 0;
        const [ts, tl] = a.tri.size < b.tri.size ? [a.tri, b.tri] : [b.tri, a.tri];
        for (const t of ts) if (tl.has(t)) shared++;
        const cont = ts.size ? shared / ts.size : 0;
        const cls = (cont >= 0.7 || cos >= 0.85) ? 'dup' : (cos >= 0.55 || cont >= 0.3) ? 'ov' : sem >= SEM ? 'mean' : 'rel';
        const conf = (cos >= 0.4 || cont >= 0.2) ? conflicts(a, b) : [];
        // same subject (by concept and by heading), whatever the wording: compare the terms each one sets
        if (!conf.some((c) => c.kind === 'figure')) {
          let inter = 0;
          for (const x of a.hc) if (b.hc.has(x)) inter++;
          if (inter && inter / (a.hc.size + b.hc.size - inter) >= 0.3) conf.push(...substance(a, b));
        }
        if (cos < 0.2 && sem < SEM && !conf.length) continue;
        pairs.push({ i, j, cos, sem, cont, cls, score: cls === 'mean' ? Math.max(cos, sem) : cos, conf });
      }
    }
    pairs.sort((p, q) => q.score - p.score);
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

  window.ParallaxCompare = { analyse, highlight, markDiff, CLASSES, KINDS };
})();
