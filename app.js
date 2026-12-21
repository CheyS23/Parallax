/* Parallax: library, reader, search, bookmarks and the Ask AI panel. */
(function () {
  'use strict';

  const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII',
    'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX', 'XXI', 'XXII', 'XXIII', 'XXIV', 'XXV', 'XXVI',
    'XXVII', 'XXVIII', 'XXIX', 'XXX'];

  const state = {
    library: [],      // catalogue entries
    docs: {},         // id -> parsed instrument
    current: null,    // id of the instrument on screen
    chats: {},        // id -> [{role, content}]
    busy: false,
    query: '',        // last search
    askDoc: null,     // instrument the Ask AI panel answers from
  };

  const $ = (sel) => document.querySelector(sel);
  const main = $('#main');
  const toc = $('#toc');
  // True when the page runs as a published Claude artifact, false on the local server.
  const hosted = !!(window.claude && window.claude.use);
  // On a plain static site (GitHub Pages) there is no Claude connection, so the Ask AI controls are hidden.
  if (!hosted && !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) document.documentElement.classList.add('no-ai');

  /* ---------- helpers ---------- */

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function romanToInt(s) {
    const vals = { I: 1, V: 5, X: 10 };
    s = s.replace(/[l1]/g, 'I').toUpperCase();
    let total = 0;
    for (let i = 0; i < s.length; i++) {
      const v = vals[s[i]], next = vals[s[i + 1]];
      if (!v) return 0;
      total += next > v ? -v : v;
    }
    return total;
  }

  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { el.hidden = true; }, 2200);
  }

  async function copy(text, done) {
    try {
      await navigator.clipboard.writeText(text);
      toast(done);
    } catch (e) {
      toast('Could not copy. Select the text and copy it by hand.');
    }
  }

  function meta(id) { return state.library.find((m) => m.id === id); }

  async function loadDoc(id) {
    if (!state.docs[id]) {
      const m = meta(id);
      if (!m) return null;
      const res = await fetch('data/' + m.file);
      state.docs[id] = await res.json();
    }
    return state.docs[id];
  }

  const saved = {
    all() {
      try { return JSON.parse(localStorage.getItem('rulebook.saved') || '{}'); } catch (e) { return {}; }
    },
    has(id, n) { return (this.all()[id] || []).includes(n); },
    toggle(id, n) {
      const all = this.all();
      const list = all[id] || [];
      const i = list.indexOf(n);
      if (i >= 0) list.splice(i, 1); else list.push(n);
      all[id] = list.sort((a, b) => a - b);
      try { localStorage.setItem('rulebook.saved', JSON.stringify(all)); } catch (e) { toast('This browser will not keep saved rules.'); }
      return i < 0;
    },
  };

  /* ---------- cross-references ---------- */

  // An Act has sections and a set of rules has rules; everything else about them is the same.
  function words(m) {
    return m && m.kind === 'act'
      ? { unit: 'Section', units: 'sections', these: 'this Act', lower: 'section' }
      : { unit: 'Rule', units: 'rules', these: 'these rules', lower: 'rule' };
  }
  function madeUnder(m, short) {
    if (m.kind === 'act') return esc(m.citation || '');
    return 'Made under the ' + esc(short ? m.parentAct.split(',')[0] : m.parentAct);
  }

  // Rule numbers are 34 in some sets and "24B" in others, so always look them up by label.
  function findRule(doc, n) {
    const want = String(n).trim().toUpperCase();
    return doc.rules.find((r) => String(r.n).toUpperCase() === want);
  }

  // Turn "rule 24", "rules 56 and 74 (b)", "Schedule-I", "Form XIV" into links.
  function linkify(text, id, doc) {
    let html = esc(text);
    const word = meta(id).kind === 'act' ? '[Ss]ections?' : '[Rr]ules?';
    html = html.replace(
      new RegExp('\\b(' + word + '[\\s-]*)' + /(\d{1,3}[A-Z]?(?:\s*\([0-9a-z]{1,4}\))*(?:\s*(?:,|and|or|to)\s*\d{1,3}[A-Z]?(?:\s*\([0-9a-z]{1,4}\))*)*)(?!\s*-\s*[A-Z])(?!\s+of\s+the\s+(?!said)[A-Z])/.source, 'g'),
      (whole, lead, nums) => lead + nums.replace(/(\([^)]*\))|(\d{1,3}[A-Z]?)/g, (m, paren, n) => {
        if (paren) return paren;
        const hit = findRule(doc, n);
        return hit ? `<a class="xref" href="#${id}-r-${hit.n}">${n}</a>` : n;
      }));
    html = html.replace(/\b(Schedule|SCHEDULE|Form|FORM)(\s*-?\s*)([IVXl1]{1,6})\b(?![a-z])/g, (whole, word, gap, num) => {
      const kind = word.toLowerCase();
      const n = romanToInt(num);
      const annex = doc.annexes.find((a) => a.kind === kind && a.n === n);
      return annex ? `<a class="xref" href="#${id}-a-${annex.id}">${word}${gap}${num}</a>` : whole;
    });
    return html;
  }

  /* ---------- views ---------- */

  function statusBadge(m) {
    const label = m.status === 'in-force' ? 'In force' : m.status === 'partly' ? 'Partly in force' : m.status === 'repealed' ? 'Repealed: not in force' : 'Status not verified';
    return `<span class="badge status ${esc(m.status)}">${label}</span>`;
  }

  // Central law first, then the States in alphabetical order.
  function byPlace(list) {
    const places = [...new Set(list.map((m) => m.jurisdiction))].sort((x, y) =>
      (/Central/.test(y) - /Central/.test(x)) || x.localeCompare(y));
    return places.map((place) => ({ place, items: list.filter((m) => m.jurisdiction === place) }));
  }
  function placeId(place) { return 'place-' + place.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, ''); }

  // Narrow the Acts or Rules list to one State and to names containing what has been typed.
  function applyFinder() {
    const pick = $('#placePick');
    if (!pick) return;
    const area = $('#areaPick').value;
    const words = $('#nameFind').value.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const section of document.querySelectorAll('.place')) {
      const inPlace = !pick.value || section.id === pick.value;
      let any = false;
      for (const group of section.querySelectorAll('.area-group')) {
        let some = false;
        for (const card of group.querySelectorAll('.card')) {
          const ok = inPlace && (!area || card.dataset.area === area) &&
            words.every((w) => (' ' + card.dataset.name).includes(' ' + w));
          card.hidden = !ok;
          if (ok) { some = true; shown += 1; }
        }
        group.hidden = !some;
        any = any || some;
      }
      section.hidden = !any;
    }
    const active = !!(pick.value || area || words.length);
    const results = $('#homeResults');
    if (results) {  // on the home page the list only appears once something is chosen or typed
      results.hidden = !active;
      $('#homeDefault').hidden = active;
      $('#finderEmpty').hidden = !active || shown > 0;
    } else {
      $('#finderEmpty').hidden = shown > 0;
    }
    $('#finderCount').textContent = active && shown ? 'Showing ' + shown : '';
  }

  // The finder: State, area of law, and a name box that narrows the list as you type.
  function finderHtml(list, placeholder, big) {
    const areas = [...new Set(list.map((m) => m.subject))].sort();
    return `<form class="finder ${big ? 'big' : ''}" id="finder" role="search" onsubmit="return false">
        <label>State
          <select id="placePick">
            <option value="">Central and all States</option>
            ${byPlace(list).map((g) => `<option value="${placeId(g.place)}">${esc(g.place)} (${g.items.length})</option>`).join('')}
          </select></label>
        <label>Area of law
          <select id="areaPick">
            <option value="">All areas of law</option>
            ${areas.map((x) => `<option value="${esc(x)}">${esc(x)} (${list.filter((m) => m.subject === x).length})</option>`).join('')}
          </select></label>
        <label class="grow">Name
           <input id="nameFind" type="search" data-combo="nameList" autocomplete="off" placeholder="${placeholder}"><button type="button" class="combo-arrow" data-combo-for="nameFind" aria-label="Show the full list" tabindex="-1">▾</button>
          <datalist id="nameList">${list.slice().sort((p, q) => p.title.localeCompare(q.title)).map((m) => `<option value="${esc(m.title)}"></option>`).join('')}</datalist></label>
      </form>
      <p class="muted small" id="finderCount" aria-live="polite"></p>`;
  }

  // One State's entries, under a heading for each area of law.
  function placeSections(list, showKind) {
    const row = (m) => `<a class="card row" href="#${m.id}" data-area="${esc(m.subject)}" data-name="${esc((m.title + ' ' + m.short + ' ' + m.subject + ' ' + m.year).toLowerCase())}">
        ${showKind ? `<span class="tag">${m.kind === 'act' ? 'Act' : 'Rules'}</span>` : ''}
        <span class="row-title">${esc(m.title)}</span>
        <span class="muted small">${esc(m.kind === 'act' ? (m.citation || '') : 'Under the ' + m.parentAct.split(',')[0])}</span>
        ${statusBadge(m)}</a>`;
    return byPlace(list).map((g) => {
      const areas = [...new Set(g.items.map((m) => m.subject))].sort();
      return `<section class="place" id="${placeId(g.place)}">
        <h2 class="section-title">${esc(g.place)} <span class="count">${g.items.length}</span></h2>
        ${areas.map((x) => `<div class="area-group"><h3 class="area-h">${esc(x)}</h3>
          <div class="cards tight">${g.items.filter((m) => m.subject === x).sort((p, q) => p.title.localeCompare(q.title)).map(row).join('')}</div></div>`).join('')}
      </section>`;
    }).join('');
  }

  // "6 Acts", "1 Act · 1 set of rules": only what is there, in the right number.
  function countLine(list) {
    const a = list.filter((m) => m.kind === 'act').length, r = list.length - a;
    return [a ? a + (a === 1 ? ' Act' : ' Acts') : '', r ? r + (r === 1 ? ' set of rules' : ' sets of rules') : ''].filter(Boolean).join(' · ');
  }

  // The last few entries opened in this browser, newest first, for "Continue reading" on the home page.
  function recentIds() {
    try { return JSON.parse(localStorage.getItem('rulebook.recent') || '[]'); } catch (e) { return []; }
  }
  function noteOpened(id) {
    try { localStorage.setItem('rulebook.recent', JSON.stringify([id, ...recentIds().filter((x) => x !== id)].slice(0, 5))); } catch (e) { /* no storage here */ }
  }

  function viewLibrary(kind) {
    state.current = null;
    renderToc();
    const acts = state.library.filter((m) => m.kind === 'act');
    const rules = state.library.filter((m) => m.kind !== 'act');
    const area = (list) => {
      const noun = kind === 'act' ? 'Act' : 'set of rules';
      return finderHtml(list, 'Start typing the name of ' + (kind === 'act' ? 'an Act' : 'a set of rules')) +
        `<p class="muted" id="finderEmpty" hidden>No ${noun} matches that. Try fewer letters, another State or another area of law.</p>` +
        placeSections(list, false);
    };
    const tabs = `<nav class="tabs" aria-label="Library areas">
        <a href="#acts" class="${kind === 'act' ? 'on' : ''}">Acts <span>${acts.length}</span></a>
        <a href="#rules" class="${kind === 'rules' ? 'on' : ''}">Rules <span>${rules.length}</span></a>
      </nav>`;
    if (!kind) {
      document.title = 'Parallax';
      const tile = (href, name, list, blurb) => `<a class="card area" href="${href}">
          <h2>${name} <span class="count">${list.length}</span></h2>
          <p class="muted">${blurb}</p>
          <p class="muted small">${byPlace(list).map((g) => esc(g.place) + ' (' + g.items.length + ')').join(' · ')}</p></a>`;
      const everything = byPlace(state.library);
      const chip = (m) => `<a class="chip-link" href="#${m.id}">${esc(m.short || m.title)}</a>`;
      const recent = recentIds().map(meta).filter(Boolean);
      const popular = ['contract-act-1872', 'bns-2023', 'companies-act-2013', 'consumer-protection-act-2019', 'hindu-marriage-act-1955',
        'transfer-of-property-act-1882', 'it-act-2000', 'code-on-wages-2019', 'rti-act-2005', 'tm-act-1999'].map(meta).filter(Boolean);
      main.innerHTML = `
        <section class="hero home">
          <p class="eyebrow">Welcome to Parallax</p>
          <h1>See where Indian laws overlap and conflict.</h1>
          <p>A selection of ${state.library.length} Acts and sets of rules, mostly central, not a complete collection. Read any of them section by section, or <a href="#compare">check one against the rest</a> for overlapping and possibly conflicting provisions. See <a href="#cases">real conflicts the courts have had to resolve</a>. To open one, pick a State or an area of law, or start typing a name<span class="ai-only">; you can also ask the AI assistant a question in plain language</span>.</p>
          <p><a class="btn primary" href="#tour">Take the three-minute tour</a></p>
          ${finderHtml(state.library, 'Click for the full list, or start typing a name such as Contract', true)}
          <p class="muted" id="finderEmpty" hidden>Nothing in the library matches that yet. Try fewer letters, another State or another area of law.</p>
        </section>
        <div id="homeResults" hidden>${placeSections(state.library, true)}</div>
        <div id="homeDefault">
          ${recent.length ? `<h2 class="section-title">Continue reading</h2><div class="chips-row">${recent.map(chip).join('')}</div>` : ''}
          <h2 class="section-title">Often opened</h2>
          <div class="chips-row">${popular.map(chip).join('')}</div>
          <h2 class="section-title">Browse</h2>
          <div class="cards two">
            ${tile('#acts', 'Acts', acts, 'Legislation passed by Parliament and the State legislatures.')}
            ${tile('#rules', 'Rules', rules, 'Rules and regulations made by governments under those Acts.')}
          </div>
          <h2 class="section-title">By area of law</h2>
          <div class="cards three">
            ${[...new Set(state.library.map((m) => m.subject))].sort().map((x) => `<button type="button" class="card state" data-area-pick="${esc(x)}">
              <strong>${esc(x)}</strong>
              <span class="muted small">${countLine(state.library.filter((m) => m.subject === x))}</span></button>`).join('')}
          </div>
          <h2 class="section-title">By State</h2>
          <div class="cards three">
            ${everything.map((g) => `<button type="button" class="card state" data-pick="${placeId(g.place)}">
              <strong>${esc(g.place)}</strong>
              <span class="muted small">${countLine(g.items)}</span></button>`).join('')}
          </div>
          <h2 class="section-title">What you can do here</h2>
          <div class="cards three">
            <div class="card plain"><strong>Read</strong><p class="muted">Every Act and set of rules is laid out chapter by chapter, with links between provisions.</p></div>
            <div class="card plain"><strong>Compare</strong><p class="muted">Check two Acts for duplicate, overlapping or possibly conflicting provisions, side by side.</p>
              <a class="btn" href="#compare">Compare two Acts</a></div>
            <div class="card plain"><strong>Documented conflicts</strong><p class="muted">Seven real cases where two or more Acts collided and a court had to choose, with the provisions on each side.</p>
              <a class="btn" href="#cases">See the cases</a></div>
            <div class="card plain"><strong>Search</strong><p class="muted">The search bar at the top looks through the full text of everything in the library.</p></div>
            <div class="card plain"><strong>Ask AI</strong><p class="muted">Ask a question about any Act or rules. The answer cites the provisions it relies on.</p>
              <button type="button" class="btn" data-act="ask">Ask a question</button></div>
          </div>
          <p class="muted small footnote">This is a growing library, not yet the whole statute book. Open any entry to see where its text came from and how current it is.</p>
        </div>`;
      return;
    }
    document.title = (kind === 'act' ? 'Acts' : 'Rules') + ' · Parallax';
    main.innerHTML = `
      <nav class="crumbs"><a href="#library">Home</a></nav>
      <header class="chapter-head"><h1>${kind === 'act' ? 'Acts' : 'Rules'}</h1>
        <p class="muted">${kind === 'act' ? 'A selection of Acts by State and area of law, not a complete list. Central Acts apply across India.' : 'A selection of rules and regulations by State and area of law, each made under a parent Act. Not a complete list.'}</p></header>
      ${tabs}
      ${area(kind === 'act' ? acts : rules)}`;
  }

  async function viewOverview(id) {
    const doc = await loadDoc(id);
    if (!doc) return viewNotFound();
    const m = meta(id);
    state.current = id;
    renderToc(null);
    document.title = m.short + ' · Parallax';
    const amendments = (m.amendments || []).map((a) =>
      `<li>${a.url ? `<a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.label)}</a>` : esc(a.label)}</li>`).join('');
    const contents = doc.parts.map((p) => `
      <div class="part">
        <h3 class="part-h">${esc(p.label)} <span>${esc(p.title)}</span></h3>
        <ol class="chapters">
          ${doc.chapters.filter((c) => c.part === p.n).map((c) => `
            <li><a href="#${id}-c-${c.n}"><span class="ch-no">${esc(c.label)}</span>
              <span class="ch-title">${esc(c.title)}</span>
              <span class="ch-range">${c.rules[0] === c.rules[1] ? words(m).unit + ' ' + c.rules[0] : words(m).unit + 's ' + c.rules[0] + '–' + c.rules[1]}</span></a></li>`).join('')}
        </ol>
      </div>`).join('');
    const annexList = (kind) => doc.annexes.filter((a) => a.kind === kind).map((a) =>
      `<li><a href="#${id}-a-${a.id}"><span class="ch-no">${esc(a.label)}</span><span class="ch-title">${esc(a.title)}</span></a></li>`).join('');
    main.innerHTML = `
      <nav class="crumbs"><a href="#library">Home</a><a href="#${m.kind === 'act' ? 'acts' : 'rules'}">${m.kind === 'act' ? 'Acts' : 'Rules'}</a><span>${esc(m.jurisdiction)}</span></nav>
      <header class="doc-head">
        <div class="card-top"><span class="tag">${esc(m.subject)}</span></div>
        <h1>${esc(m.title)}</h1>
        <p class="muted">${madeUnder(m)}.</p>
        <p class="status-line ${esc(m.status)}">${statusBadge(m)} <span>${esc(m.statusLine || (m.status === 'in-force' ? 'Listed as a current ' + (m.kind === 'act' ? 'Act' : 'set of rules') + ' by the official source. Individual sections may have been amended since; see the note below.' : ''))}</span></p>
        <div class="doc-actions">
          <a class="btn primary" href="#${id}-c-1">Start reading</a>
          <button class="btn" type="button" data-act="ask">Ask AI about ${words(m).these}</button>
          <a class="btn" href="${esc(m.sourceUrl)}" target="_blank" rel="noopener">Official source</a>
        </div>
      </header>
      <section class="notice">
        <h2>How current is this text?</h2>
        <p><strong>${esc(m.textVersion)}</strong> ${esc(m.statusNote)}</p>
        ${amendments ? `<p>Amending notifications to check against:</p><ul>${amendments}</ul>` : ''}
        <p class="small">Source: <a href="${esc(m.sourceUrl)}" target="_blank" rel="noopener">${esc(m.sourceName)}</a>, retrieved ${esc(m.retrieved)}. ${esc(m.editorialNote)}</p>
      </section>
      <section class="contents">
        <h2 class="section-title">Contents <span class="count">${doc.rules.length} ${words(m).units}</span></h2>
        ${contents}
        ${annexList('schedule') ? `<div class="part"><h3>Schedules</h3><ol class="chapters">${annexList('schedule')}</ol></div>` : ''}
        ${annexList('form') ? `<div class="part"><h3>Forms</h3><ol class="chapters">${annexList('form')}</ol></div>` : ''}
      </section>`;
  }

  function ruleHtml(rule, id, doc, m) {
    const blocks = rule.blocks.map((b) => b.t === 'pre'
      ? `<pre class="table">${esc(b.text)}</pre>`
      : `<p class="lvl-${b.level || 0}">${linkify(b.text, id, doc)}</p>`).join('');
    const isSaved = saved.has(id, rule.n);
    return `
      <article class="rule" id="rule-${rule.n}" data-rule="${rule.n}">
        <h3><a class="rule-no" href="#${id}-r-${rule.n}" title="Link to this ${words(m).lower}">${rule.n}.</a> ${esc(rule.heading)}</h3>
        ${blocks}
        <div class="rule-actions">
          ${hosted ? '' : '<button type="button" data-act="link">Copy link</button>'}
          <button type="button" data-act="cite">Copy with citation</button>
          <button type="button" data-act="save" aria-pressed="${isSaved}">${isSaved ? 'Saved' : 'Save'}</button>
          <button type="button" data-act="ask-rule">Ask AI about this ${words(m).lower}</button>
          ${rule.page ? `<a href="${esc(m.sourceUrl)}#page=${rule.page}" target="_blank" rel="noopener">Official PDF, page ${rule.page}</a>`
            : `<a href="${esc(m.sourceUrl)}" target="_blank" rel="noopener">Official source</a>`}
        </div>
      </article>`;
  }

  async function viewChapter(id, chapterNo, focusRule) {
    const doc = await loadDoc(id);
    const chapter = doc && doc.chapters.find((c) => c.n === chapterNo);
    if (!chapter) return viewNotFound();
    const m = meta(id);
    state.current = id;
    renderToc(chapterNo, focusRule);
    const part = doc.parts.find((p) => p.n === chapter.part);
    const rules = doc.rules.filter((r) => r.chapter === chapterNo);
    document.title = (focusRule ? words(m).unit + ' ' + focusRule : chapter.label) + ' · ' + m.short;
    const prev = doc.chapters.find((c) => c.n === chapterNo - 1);
    const next = doc.chapters.find((c) => c.n === chapterNo + 1);
    main.innerHTML = `
      <nav class="crumbs"><a href="#library">Home</a><a href="#${id}">${esc(m.short)}</a><span>${esc(part.title ? part.label + ': ' + part.title : part.label)}</span>${statusBadge(m)}</nav>
      <header class="chapter-head">
        <p class="eyebrow">${esc(chapter.label)}</p>
        <h1>${esc(chapter.title)}</h1>
      </header>
      ${rules.map((r) => ruleHtml(r, id, doc, m)).join('')}
      <nav class="pager">
        ${prev ? `<a href="#${id}-c-${prev.n}"><span>Previous</span>${esc(prev.label)}: ${esc(prev.title)}</a>` : '<span></span>'}
        ${next ? `<a class="next" href="#${id}-c-${next.n}"><span>Next</span>${esc(next.label)}: ${esc(next.title)}</a>` : '<span></span>'}
      </nav>`;
    if (focusRule) {
      const el = document.getElementById('rule-' + focusRule);
      if (el) {
        el.classList.add('focus');
        el.scrollIntoView({ block: 'start' });
        return;
      }
    }
    window.scrollTo(0, 0);
  }

  async function viewAnnex(id, annexId) {
    const doc = await loadDoc(id);
    const annex = doc && doc.annexes.find((a) => a.id === annexId);
    if (!annex) return viewNotFound();
    const m = meta(id);
    state.current = id;
    renderToc('annex:' + annexId);
    document.title = annex.label + ' · ' + m.short;
    const forms = annex.id === 'schedule-13'
      ? `<ol class="chapters">${doc.annexes.filter((a) => a.kind === 'form').map((a) =>
        `<li><a href="#${id}-a-${a.id}"><span class="ch-no">${esc(a.label)}</span><span class="ch-title">${esc(a.title)}</span></a></li>`).join('')}</ol>`
      : '';
    main.innerHTML = `
      <nav class="crumbs"><a href="#library">Home</a><a href="#${id}">${esc(m.short)}</a><span>${annex.kind === 'form' ? 'Forms' : 'Schedules'}</span>${statusBadge(m)}</nav>
      <header class="chapter-head">
        <p class="eyebrow">${esc(annex.label)}</p>
        <h1>${esc(annex.title)}</h1>
        ${annex.see ? `<p class="muted">${linkify(annex.see, id, doc)}</p>` : ''}
      </header>
      <p class="notice small">Shown as plain text extracted from the official PDF, so tables and form layouts are approximate. Use the
        <a href="${esc(m.sourceUrl)}#page=${annex.page}" target="_blank" rel="noopener">official PDF, page ${annex.page}</a> for the exact layout.</p>
      ${forms}
      ${annex.text ? `<pre class="annex">${esc(annex.text)}</pre>` : ''}`;
    window.scrollTo(0, 0);
  }

  // ---- Documented conflicts: cases where courts had to decide between two Acts ----
  let casesData = null;
  async function viewCases() {
    state.current = null;
    renderToc();
    document.title = 'Documented conflicts · Parallax';
    if (!casesData) casesData = (await (await fetch('data/cases.json')).json()).cases;
    const ref = (id, n) => { const m = meta(id); return `<a href="#${id}-r-${encodeURIComponent(n)}">${words(m).unit.toLowerCase()} ${esc(n)}</a>`; };
    main.innerHTML = `
      <nav class="crumbs"><a href="#library">Home</a></nav>
      <header class="chapter-head"><h1>Documented conflicts</h1>
        <p class="muted">Real cases where two or more Acts in this library pulled in different directions and a court had to decide between them. Each one links to the provisions involved, so you can read both sides and run the comparison yourself.</p></header>
      <div class="case-list">${casesData.map((c) => `<article class="case" id="case-${c.id}">
          <div class="case-kinds">${c.kind.map((k) => `<span class="cmp-badge ${k === 'In letter' ? 'conf' : 'mean'}">Conflict ${esc(k.toLowerCase())}</span>`).join(' ')}</div>
          <h2>${esc(c.title)}</h2>
          <ul class="case-acts">${c.acts.map(([id, ns]) => `<li><a href="#${id}"><b>${esc(meta(id).short)}</b></a> ${statusBadge(meta(id))} <span class="muted">${ns.map((n) => ref(id, n)).join(', ')}</span></li>`).join('')}</ul>
          <h3>What the Acts say</h3><p>${esc(c.conflict)}</p>
          <h3>The problem it caused</h3><p>${esc(c.problem)}</p>
          <h3>How it was dealt with</h3><p>${esc(c.outcome)}</p>
          ${comparePairs(c)}
          <p class="case-foot">
            <a class="btn" href="${esc(c.source[1])}" target="_blank" rel="noopener">Source: ${esc(c.source[0])}</a></p>
        </article>`).join('')}</div>
      <p class="muted small">These summaries are a starting point, not legal advice. Each rests on the source linked under it; read the judgment itself and check for later decisions before relying on any of them. The automatic check on the Compare page works on wording and stated terms, so it will not find every conflict of this kind on its own.</p>`;
  }

  // Comparisons for a documented conflict: one button when it involves two Acts,
  // otherwise a named link for every pair, with the main pair first.
  function comparePairs(c) {
    const ids = c.acts.map(([id]) => id);
    const name = (id) => esc(meta(id).short.replace(/,\s*\d{4}$/, ''));
    if (ids.length <= 2) return `<p class="case-foot"><a class="btn primary" href="#compare~${ids[0]}~${ids[1]}">Compare these two Acts</a></p>`;
    const pairs = [];
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) pairs.push([ids[i], ids[j]]);
    const main = (p) => (c.compare && p[0] === c.compare[0] && p[1] === c.compare[1] ? 0 : 1);
    pairs.sort((a, b) => main(a) - main(b));
    return `<h3>Compare any two of these ${ids.length} Acts</h3>
      <ul class="case-pairs">${pairs.map((p) => `<li><a class="btn${main(p) ? '' : ' primary'}" href="#compare~${p[0]}~${p[1]}">${name(p[0])} <span aria-hidden="true">/</span> ${name(p[1])}</a></li>`).join('')}</ul>`;
  }

  // ---- Tour: a three-minute run-through of what the site does ----
  function viewTour() {
    state.current = null;
    renderToc();
    document.title = 'Three-minute tour · Parallax';
    const steps = [
      ['Start with a real problem', '#cases', 'Open the documented conflicts',
        'Seven cases where two or more Acts collided and a court had to choose. Look at "Two Acts each say they override every other law": the real estate Act and the Insolvency Code each claim to prevail over the other.'],
      ['Watch the tool find that clash', '#compare~rera-2016~insolvency-code-2016', 'Compare the two Acts',
        'In the list on the left, find section 89 against section 238. The tool pairs the two override clauses as near-duplicates on its own, with the shared wording highlighted.'],
      ['Check one Act against the whole library', '#compare~code-on-wages-2019~all', 'Scan the Code on Wages',
        'It reads the Code on Wages against the other 78 texts in a few seconds. The other three labour codes come out on top: four codes passed together that repeat each other.'],
      ['Find a conflict in substance', '#compare~water-act-1974~air-act-1981', 'Compare the Water Act and Air Act',
        'Tick "Only possible conflicts". Two Acts on the same subject, largely copied from one another, set different fines and different appeal periods for the same kind of failure.'],
      ['Read the law itself', '#contract-act-1872-r-73', 'Open section 73 of the Contract Act',
        'Every provision can be read in full, with a label showing whether the Act is in force and a link to the official source it came from.'],
    ];
    main.innerHTML = `
      <nav class="crumbs"><a href="#library">Home</a></nav>
      <header class="chapter-head"><h1>A three-minute tour</h1>
        <p class="muted">Five steps that show what Parallax is for: finding where Indian laws repeat or contradict each other, so there can be fewer of them and less room for confusion. Each step opens the real page; use the browser's back button to return here.</p></header>
      <ol class="tour">${steps.map(([t, href, btn, note], i) => `<li class="tour-step">
          <span class="tour-n">${i + 1}</span>
          <div><h2>${esc(t)}</h2><p>${esc(note)}</p><a class="btn primary" href="${href}">${esc(btn)}</a></div></li>`).join('')}</ol>
      <section class="notice"><h2>What it does not do</h2>
        <p>The library is a selection of ${state.library.length} texts, not the whole statute book. The checks work on wording, legal concepts and stated terms such as time limits and fines, so they produce a shortlist for a lawyer to review. They do not decide whether two provisions truly conflict, and they miss conflicts that turn on reasoning alone.</p></section>`;
  }

  function viewNotFound() {
    main.innerHTML = '<section class="hero"><h1>Not found</h1><p>That page does not exist. <a href="#library">Go to the library</a>.</p></section>';
  }

  async function viewSaved() {
    state.current = null;
    renderToc();
    document.title = 'Saved · Parallax';
    const all = saved.all();
    let html = '';
    for (const m of state.library) {
      const nums = all[m.id] || [];
      if (!nums.length) continue;
      const doc = await loadDoc(m.id);
      html += `<h2 class="section-title">${esc(m.short)}</h2><ul class="results">` + nums.map((n) => {
        const r = findRule(doc, n);
        if (!r) return '';
        return `<li><a href="#${m.id}-r-${n}"><strong>${words(m).unit} ${n}. ${esc(r.heading)}</strong>
          <span class="snippet">${esc((r.blocks[0] || { text: '' }).text.slice(0, 180))}</span></a></li>`;
      }).join('') + '</ul>';
    }
    main.innerHTML = `<header class="chapter-head"><h1>Saved</h1></header>` +
      (html || '<p class="muted">Nothing saved yet. Use the Save button under any section or rule. Saved provisions are kept in this browser only.</p>');
  }

  /* ---------- search ---------- */

  function snippet(text, terms) {
    const lower = text.toLowerCase();
    let at = -1;
    for (const t of terms) {
      const i = lower.indexOf(t);
      if (i >= 0 && (at < 0 || i < at)) at = i;
    }
    const start = Math.max(0, at - 70);
    let out = (start > 0 ? '…' : '') + text.slice(start, start + 230) + (start + 230 < text.length ? '…' : '');
    out = esc(out);
    for (const t of terms) {
      out = out.replace(new RegExp('(' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi'), '<mark>$1</mark>');
    }
    return out;
  }

  // Rules and annexes of one instrument that match the query, best first.
  // strict: every word must appear. Otherwise any word counts, and more words rank higher.
  function searchDoc(doc, query, strict) {
    const terms = query.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1 || /\d/.test(t));
    const phrase = query.toLowerCase().trim();
    const hits = [];
    if (!terms.length) return hits;
    const consider = (heading, body, base) => {
      const h = heading.toLowerCase(), lower = body.toLowerCase();
      const found = terms.filter((t) => h.includes(t) || lower.includes(t));
      if (!found.length || (strict && found.length < terms.length)) return;
      let score = found.length * 10;
      for (const t of found) {
        if (h.includes(t)) score += 6;
        score += Math.min(lower.split(t).length - 1, 5);
      }
      if (terms.length > 1 && (h.includes(phrase) || lower.includes(phrase))) score += 8;
      hits.push(Object.assign({ score, text: body, terms: found }, base));
    };
    for (const r of doc.rules) {
      consider(r.heading, r.blocks.map((b) => b.text).join(' '), { kind: 'rule', n: r.n, title: `${words(meta(doc.id)).unit} ${r.n}. ${r.heading}` });
    }
    for (const a of doc.annexes) {
      consider(a.title, a.text.replace(/\s+/g, ' '), { kind: 'annex', id: a.id, title: `${a.label}. ${a.title}` });
    }
    return hits.sort((x, y) => y.score - x.score);
  }

  async function viewSearch(query) {
    state.current = null;
    renderToc();
    $('#q').value = query;
    document.title = 'Search: ' + query + ' · Parallax';
    await Promise.all(state.library.map((x) => loadDoc(x.id)));
    const hits = [];
    let direct = '';
    for (const m of state.library) {
      const doc = await loadDoc(m.id);
      const num = /^(?:rule\s*)?(\d{1,3}[a-z]?)$/i.exec(query.trim());
      const r = num && findRule(doc, num[1]);
      if (r) {
        direct += `<a class="direct" href="#${m.id}-r-${r.n}">Go to ${words(m).unit} ${r.n}. ${esc(r.heading)}<span>${esc(m.short)}</span></a>`;
      }
      for (const h of searchDoc(doc, query, true)) {
        h.href = h.kind === 'rule' ? `#${m.id}-r-${h.n}` : `#${m.id}-a-${h.id}`;
        h.where = m.short;
        hits.push(h);
      }
    }
    hits.sort((a, b) => b.score - a.score);
    const list = hits.slice(0, 80).map((h) => `
      <li><a href="${h.href}"><strong>${esc(h.title)}</strong><span class="where">${esc(h.where)}</span>
        <span class="snippet">${snippet(h.text, h.terms)}</span></a></li>`).join('');
    main.innerHTML = `
      <header class="chapter-head"><h1>Search</h1>
        <p class="muted">${hits.length} ${hits.length === 1 ? 'result' : 'results'} for “${esc(query)}” across ${state.library.length === 1 ? 'the library' : 'all ' + state.library.length + ' Acts and sets of rules'}${hits.length > 80 ? ', showing the first 80' : ''}</p></header>
      ${direct}
      ${list ? `<ul class="results">${list}</ul>` : (direct ? '' : '<p class="muted">No provision contains all of those words. Try fewer words, or ask the AI assistant in plain language.</p>')}`;
    window.scrollTo(0, 0);
  }

  /* ---------- contents sidebar ---------- */

  function renderToc(active, focusRule) {
    const id = state.current;
    const doc = id && state.docs[id];
    document.body.classList.toggle('has-toc', !!doc);
    if (!doc) { toc.innerHTML = ''; return; }
    const m = meta(id);
    const parts = doc.parts.map((p) => `
      <div class="toc-part">${esc(p.title ? p.label + ' · ' + p.title : p.label)}</div>
      ${doc.chapters.filter((c) => c.part === p.n).map((c) => {
        const open = c.n === active;
        const rules = open ? `<ul class="toc-rules">${doc.rules.filter((r) => r.chapter === c.n).map((r) =>
          `<li><a href="#${id}-r-${r.n}" class="${String(r.n) === String(focusRule) ? 'on' : ''}"><span>${r.n}.</span> ${esc(r.heading)}</a></li>`).join('')}</ul>` : '';
        return `<a class="toc-ch ${open ? 'on' : ''}" href="#${id}-c-${c.n}"><span>${esc((/^(?:Chapter|Part)\s+(\S+)$/.exec(c.label) || ['', ''])[1])}</span>${esc(c.title)}</a>${rules}`;
      }).join('')}`).join('');
    const annexes = (kind, title) => !doc.annexes.some((a) => a.kind === kind) ? '' : `
      <div class="toc-part">${title}</div>
      ${doc.annexes.filter((a) => a.kind === kind).map((a) =>
        `<a class="toc-ch ${active === 'annex:' + a.id ? 'on' : ''}" href="#${id}-a-${a.id}"><span>${ROMAN[a.n]}</span>${esc(a.title)}</a>`).join('')}`;
    toc.innerHTML = `
      <a class="toc-title" href="#${id}">${esc(m.short)}</a>
      <details class="toc-body" open><summary>Contents</summary>
        ${parts}${annexes('schedule', 'Schedules')}${annexes('form', 'Forms')}
      </details>`;
    if (window.matchMedia('(max-width: 900px)').matches) toc.querySelector('details').open = false;
    const on = toc.querySelector('.toc-ch.on');
    if (on) on.scrollIntoView({ block: 'nearest' });
  }

  /* ---------- Ask AI ---------- */

  const askEl = $('#ask');

  function askDocId() { return state.askDoc || state.current || (state.library[0] && state.library[0].id); }

  // Minimal Markdown: paragraphs, bullet and numbered lists, bold, and [Rule 34] citations.
  function renderAnswer(text, id) {
    const doc = state.docs[id];
    const inline = (s) => {
      let html = esc(s).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      html = html.replace(/\[(Rule|Section|Schedule|Form)\s+([^\]\s]+)[^\]]*\]/g, (whole, kind, ref) => {
        if (kind === 'Rule' || kind === 'Section') {
          const hit = doc && findRule(doc, (/^\d+[A-Z]?/.exec(ref) || [''])[0]);
          return hit ? `<a class="cite" href="#${id}-r-${hit.n}">${whole.slice(1, -1)}</a>` : whole;
        }
        const n = romanToInt(ref.replace(/[^IVXl1]/g, ''));
        const annex = doc && doc.annexes.find((a) => a.kind === kind.toLowerCase() && a.n === n);
        return annex ? `<a class="cite" href="#${id}-a-${annex.id}">${whole.slice(1, -1)}</a>` : whole;
      });
      return html;
    };
    const out = [];
    let list = null;
    for (const line of text.split('\n')) {
      const bullet = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
      if (bullet) {
        const tag = /^\s*\d/.test(line) ? 'ol' : 'ul';
        if (!list || list.tag !== tag) { list = { tag, items: [] }; out.push(list); }
        list.items.push(inline(bullet[1]));
      } else if (line.trim()) {
        list = null;
        out.push('<p>' + inline(line.replace(/^#+\s*/, '')) + '</p>');
      } else {
        list = null;
      }
    }
    return out.map((o) => typeof o === 'string' ? o : `<${o.tag}>${o.items.map((i) => '<li>' + i + '</li>').join('')}</${o.tag}>`).join('');
  }

  function renderChat() {
    const id = askDocId();
    const m = meta(id);
    const log = $('#askLog');
    const pick = $('#askPick');
    const option = (x) => `<option value="${x.id}" ${x.id === id ? 'selected' : ''}>${esc(x.short)} (${esc(x.jurisdiction)})</option>`;
    pick.innerHTML = `<optgroup label="Acts">${state.library.filter((x) => x.kind === 'act').map(option).join('')}</optgroup>` +
      `<optgroup label="Rules">${state.library.filter((x) => x.kind !== 'act').map(option).join('')}</optgroup>`;
    const chat = state.chats[id] || [];
    if (!chat.length) {
      const examples = (m && m.examples) || ['What does ' + words(m).these.replace('these rules', 'this set of rules') + ' cover?', 'Who does it apply to?', 'What are the penalties?'];
      log.innerHTML = `<div class="ask-empty"><p>Ask in plain language. The answer cites the provisions it relies on, and each citation opens that provision.</p>
        ${examples.map((q) => `<button type="button" class="example">${esc(q)}</button>`).join('')}</div>`;
      return;
    }
    log.innerHTML = chat.map((msg) => msg.role === 'user'
      ? `<div class="msg user">${esc(msg.content)}</div>`
      : `<div class="msg bot ${msg.error ? 'error' : ''}">${msg.content ? renderAnswer(msg.content, id) : (msg.error ? '' : '<span class="thinking">Reading the text…</span>')}${msg.error ? `<p class="err">${esc(msg.error)}</p>` : ''}${msg.help || ''}</div>`).join('');
    log.scrollTop = log.scrollHeight;
  }

  const CREDENTIALS_HELP = `<div class="help"><p>The reader and search work without this. To turn on AI answers, stop the server, give it Claude API credentials, and start it again:</p>
    <pre>export ANTHROPIC_API_KEY=your-key\n.venv/bin/python server.py</pre>
    <p>Keys are created in the Claude Console (platform.claude.com). The README has the details.</p></div>`;

  async function openAsk(prefill) {
    if (state.current) state.askDoc = state.current;
    const id = askDocId();
    if (!id) return;
    await loadDoc(id);
    askEl.hidden = false;
    document.body.classList.add('ask-open');
    renderChat();
    const input = $('#askInput');
    if (prefill) input.value = prefill;
    input.focus();
  }

  function closeAsk() {
    askEl.hidden = true;
    document.body.classList.remove('ask-open');
  }

  async function sendQuestion(question) {
    const id = askDocId();
    if (!question.trim() || state.busy || !id) return;
    const chat = state.chats[id] = state.chats[id] || [];
    chat.push({ role: 'user', content: question.trim() });
    const reply = { role: 'assistant', content: '' };
    chat.push(reply);
    state.busy = true;
    $('#askSend').disabled = true;
    renderChat();
    const history = chat.slice(0, -1).filter((msg) => msg.content && !msg.error)
      .map((msg) => ({ role: msg.role, content: msg.content }));
    try {
      await loadDoc(id);
      if (hosted) await askHosted(id, history, reply);
      else await askServer(id, history, reply);
      if (!reply.content && !reply.error) reply.error = 'No answer came back. Try again.';
    } catch (e) {
      reply.error = e.message || 'Something went wrong. Try again.';
    }
    state.busy = false;
    $('#askSend').disabled = false;
    renderChat();
  }

  // Local server: the server sends the whole text to the Claude API and streams the answer.
  async function askServer(id, history, reply) {
    const res = await fetch('api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instrument: id, messages: history }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'The server returned an error.');
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.type === 'text') reply.content += event.text;
        if (event.type === 'error') {
          reply.error = event.message;
          if (event.code === 'credentials') reply.help = CREDENTIALS_HELP;
        }
      }
      renderChat();
    }
  }

  function ruleText(rule, unit) {
    return `${unit || 'Rule'} ${rule.n}. ${rule.heading}\n` + rule.blocks.map((b) => b.text).join('\n');
  }

  // Published page: Claude answers through the page, reading the rules with these tools.
  function aiTools(doc) {
    const w = words(meta(doc.id));
    return [
      {
        name: 'search_rules',
        description: 'Search the full text of ' + w.these + ' and any schedules by keyword. Returns the best matches with a short excerpt. Use a few distinctive words, not a sentence, and try synonyms if the first search misses.',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        execute: (input) => {
          const hits = searchDoc(doc, String(input.query || ''), false).slice(0, 8);
          if (!hits.length) return 'No matches.';
          return hits.map((h) => {
            const at = Math.max(0, h.text.toLowerCase().indexOf(h.terms[0]) - 80);
            return `${h.title}\n  ${h.text.slice(at, at + 260)}`;
          }).join('\n\n');
        },
      },
      {
        name: 'read_rules',
        description: 'Read the complete text of up to 6 ' + w.units + ', by number, such as "34" or "24B".',
        inputSchema: { type: 'object', properties: { rules: { type: 'array', items: { type: 'string' } } }, required: ['rules'] },
        execute: (input) => {
          const out = [];
          for (const n of (input.rules || []).slice(0, 6)) {
            const rule = findRule(doc, n);
            out.push(rule ? ruleText(rule, w.unit).slice(0, 9000) : `There is no ${w.lower} ${n}.`);
          }
          return out.join('\n\n') || 'Give at least one rule number.';
        },
      },
      {
        name: 'read_schedule',
        description: 'Read the text of one schedule or form, for example "Schedule VI" or "Form XIV". Tables are plain text and may be hard to read.',
        inputSchema: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'] },
        execute: (input) => {
          const want = String(input.label || '').toLowerCase().replace(/\s+/g, ' ').trim();
          const annex = doc.annexes.find((a) => a.label.toLowerCase() === want);
          if (!annex) return 'No such schedule or form. Available: ' + doc.annexes.map((a) => a.label).join(', ');
          return `${annex.label}. ${annex.title} ${annex.see}\n${annex.text.slice(0, 12000)}`;
        },
      },
    ];
  }

  function aiBrief(id) {
    const w = words(meta(id));
    const m = meta(id), doc = state.docs[id];
    const contents = [];
    for (const c of doc.chapters) {
      contents.push(`${c.label}. ${c.title}`);
      for (const r of doc.rules) if (r.chapter === c.n) contents.push(`  ${w.unit} ${r.n}. ${r.heading}`);
    }
    for (const a of doc.annexes) contents.push(`${a.label}. ${a.title} ${a.see}`);
    return `You answer questions inside Parallax, a reader for Indian Acts and rules. The person asking has this open: ${m.title} (${m.kind === 'act' ? 'an Act, ' + m.citation + ', ' + m.jurisdiction : 'rules made under the ' + m.parentAct}). In what follows, "the text" means that instrument and nothing else. They are typically a lawyer, a compliance officer or a law student, and they will check what you say against the text, so every statement about what the text requires has to be traceable to a specific provision.

Below is the table of contents. You do not have the text itself in front of you: use the tools to search it and to read its ${w.units} in full. Read the complete text of every ${w.lower} you rely on before you answer, because headings and search excerpts leave out conditions and exceptions. Answer from that text and nothing else. If the text does not answer the question, say so plainly and point to the nearest relevant provision if there is one. Do not fill gaps from your general knowledge of Indian law; if a fact from outside the text is needed to make sense of the answer, give it in one sentence, marked as coming from outside ${w.these} and as something to verify.

Cite the provision for each point in square brackets, in exactly these forms, because the reader turns them into links: [${w.unit} 34], [${w.unit} 39(1)(b)], [Schedule VI], [Form XIV]. Put one provision in each pair of brackets. When you quote, quote exactly, including any misprint in the original, and keep quotations short.

About the text: ${m.textVersion} ${m.statusNote} Say this in a short closing sentence only when the answer turns on something amendments commonly change, such as a fee, a monetary limit, a threshold number or a form. The source has misprints; where one affects the meaning, point it out instead of silently correcting it.

Write for someone who wants the answer first: lead with it in a sentence or two, then give the supporting provisions. Use plain paragraphs, with a short bulleted list when the text itself sets out a list of requirements. You can use **bold** and bullet lists; do not use headings or tables. The reader already shows a notice that this is not legal advice, so do not add disclaimers of your own.

TABLE OF CONTENTS
${contents.join('\n')}

The conversation follows.`;
  }

  let sampler;
  async function askHosted(id, history, reply) {
    if (sampler === undefined) sampler = await window.claude.use('sample');
    if (!sampler) throw new Error('AI answers are not available in this view of the page.');
    // Each call is memoryless, so the brief travels with the first message every time.
    const messages = history.map((msg, i) => i === 0 ? { role: msg.role, content: aiBrief(id) + '\n\n' + msg.content } : msg);
    try {
      const res = await sampler(messages, {
        tools: aiTools(state.docs[id]),
        cache: false,
        onText: (t) => { reply.content = t.text === 'Thinking...' ? '' : t.text; renderChat(); },
      });
      reply.content = res.text || '';
      if (res.truncated) reply.error = 'The answer was cut off because it ran too long.';
    } catch (e) {
      if (e && e.text) reply.content = e.text;
      const code = e && e.code;
      throw new Error(code === 'not_granted' ? 'AI answers need your permission to ask Claude from this page. Ask again and allow it.'
        : code === 'rate_limited' ? 'You have reached a usage limit for now. Try again in a little while.'
        : (e && e.message) || 'Claude could not answer just now. Try again.');
    }
  }

  /* ---------- routing and events ---------- */

  // Routes are plain names so they survive in a published page's address:
  // ---- Compare: redundancy check between two Acts or sets of rules (or within one) ----
  const cmp = { key: '', A: [], B: [], pairs: [], sel: 0, thr: 55, best: true, conf: false, ai: {} };

  // Asks Claude to read one matched pair for meaning: the wording scores cannot judge substance.
  async function reviewPair() {
    const p = cmpVisible()[cmp.sel], out = $('#cmpAiOut'), btn = $('#cmpAiBtn');
    if (!p || !out) return;
    const [idA, idB] = cmp.key.split('~'), a = cmp.A[p.i], b = cmp.B[p.j], k = p.i + '~' + p.j;
    const show = (t) => { const o = $('#cmpAiOut'); if (o && cmpVisible()[cmp.sel] === p) o.textContent = t; };
    btn.disabled = true; show('Reading both provisions…');
    try {
      if (sampler === undefined) sampler = await window.claude.use('sample');
      if (!sampler) throw new Error('AI review is not available in this view of the page.');
      const part = (m, x) => `${m.title}, ${words(m).unit} ${x.num} (${x.heading}):\n${x.body.slice(0, 6000)}`;
      const res = await sampler([{ role: 'user', content: `You are helping a lawyer review Indian legislation for consolidation. Compare these two provisions for substance, not wording.\n\nFIRST PROVISION\n${part(meta(idA), a)}\n\nSECOND PROVISION\n${part(meta(idB), b)}\n\nAnswer in plain text with no markdown, under 180 words, in three short labelled parts. "Same ground:" what, if anything, both provisions cover in substance, even where worded differently. "Differences or conflicts:" any point where they set different duties, conditions, time limits, penalties or outcomes for the same situation, and whether that looks like a true conflict or a deliberate difference because the Acts apply to different people or situations. "View:" one sentence on whether this pair is a candidate for consolidation, harmonisation or neither. Rely only on the text given, and say so if it is not enough to tell.` }],
        { cache: false, onText: (t) => { if (t.text && t.text !== 'Thinking...') show(t.text); } });
      cmp.ai[k] = res.text || '';
      show(cmp.ai[k] || 'Claude gave no answer. Try again.');
    } catch (e) {
      const code = e && e.code;
      show(code === 'not_granted' ? 'AI review needs your permission to ask Claude from this page. Click again and allow it.'
        : code === 'rate_limited' ? 'You have reached a usage limit for now. Try again in a little while.'
        : (e && e.message) || 'Claude could not answer just now. Try again.');
    }
    const again = $('#cmpAiBtn'); if (again) again.disabled = false;
  }

  function sectionsOf(doc) {
    return doc.rules.map((r) => ({ num: String(r.n), heading: r.heading || '', body: r.blocks.map((b) => b.text).join('\n') }))
      .filter((x) => x.body.length > 0 && !x.body.startsWith('[India Code gives') && !/^\W*(repealed|omitted)\b/i.test(x.heading));
  }

  function cmpVisible() {
    if (cmp.conf) return cmp.pairs.filter((p) => p.conf.length);  // every flagged pair, whatever its similarity
    let ps = cmp.pairs.filter((p) => p.score * 100 >= cmp.thr);
    if (cmp.best) { const seen = new Set(); ps = ps.filter((p) => !seen.has(p.i) && seen.add(p.i)); }
    return ps;
  }

  function renderCompareResults() {
    const box = $('#cmpResults');
    if (!box || !cmp.key) return;
    const [idA, idB] = cmp.key.split('~');
    const mA = meta(idA), mB = meta(idB), same = idA === idB;
    const C = window.ParallaxCompare, ps = cmpVisible();
    const count = (c) => ps.filter((p) => p.cls === c).length;
    const covered = new Set(ps.map((p) => p.i)).size;
    const stats = [
      ...(same ? [[cmp.A.length, 'Provisions checked']]
        : [[cmp.A.length, 'Provisions in ' + esc(mA.short)], [cmp.B.length, 'Provisions in ' + esc(mB.short)]]),
      [count('dup'), 'Near-duplicate pairs'], [count('ov'), 'Substantial overlaps'], [count('mean'), 'Similar in substance'], [count('rel'), 'Related pairs'],
      [cmp.pairs.filter((p) => p.conf.length).length, 'Possible conflicts'],
      [Math.round(100 * covered / Math.max(1, cmp.A.length)) + '%', same ? 'of provisions resemble another one' : 'of ' + esc(mA.short) + ' has a match in ' + esc(mB.short)],
    ].map(([v, l]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join('');
    if (!ps.length) {
      box.innerHTML = `<div class="cmp-stats">${stats}</div><p class="muted">${cmp.conf ? 'No possible conflicts found between these two. Untick the filter to see all matches.' : 'No pairs at this similarity level. Lower the minimum similarity.'}</p>`;
      return;
    }
    if (cmp.sel >= ps.length) cmp.sel = 0;
    const shown = ps.slice(0, 300);
    const p = ps[cmp.sel], a = cmp.A[p.i], b = cmp.B[p.j];
    const side = (m, x, other) => `<div><div class="muted small">${esc(m.short || m.title)} ${statusBadge(m)}</div>
        <h3><a href="#${m.id}-r-${encodeURIComponent(x.num)}">${words(m).unit} ${esc(x.num)}. ${esc(x.heading)}</a></h3>
        <div class="cmp-body">${C.highlight(x.body, other.tri, esc)}</div></div>`;
    box.innerHTML = `<div class="cmp-stats">${stats}</div>
      <div class="cmp-grid">
        <div class="cmp-list" id="cmpList">${shown.map((q, idx) => `<button type="button" class="cmp-pair ${idx === cmp.sel ? 'sel' : ''}" data-cmp="${idx}">
            <span class="cmp-top"><span><span class="cmp-badge ${q.cls}">${C.CLASSES[q.cls].label}</span>${q.conf.length ? ' <span class="cmp-badge conf">Possible conflict</span>' : ''}</span><b>${Math.round(q.score * 100)}%</b></span>
            <span class="cmp-t"><i>${esc(cmp.A[q.i].num)}</i> ${esc(cmp.A[q.i].heading)}</span>
            <span class="cmp-t"><i>${esc(cmp.B[q.j].num)}</i> ${esc(cmp.B[q.j].heading)}</span></button>`).join('')}
          ${ps.length > shown.length ? `<p class="muted small">Showing the top ${shown.length} of ${ps.length} pairs. Raise the minimum similarity to narrow the list.</p>` : ''}</div>
        <div class="cmp-detail">
          <div class="cmp-top"><span class="cmp-badge ${p.cls}">${C.CLASSES[p.cls].label}</span>
            <span><b>${Math.round(p.cos * 100)}%</b> wording · <b>${Math.round(p.sem * 100)}%</b> substance · <b>${Math.round(p.cont * 100)}%</b> shared phrases</span></div>
          <p class="muted small">${C.CLASSES[p.cls].note} Highlighted text appears in both provisions.</p>
          ${p.conf.length ? `<div class="cmp-conf"><h4>Possible conflict: differences to check</h4>
            <p class="muted small">These clauses say nearly the same thing but differ in the words shown in bold. The difference may be deliberate; read both provisions in full.</p>
            ${p.conf.map((c) => `<div class="cmp-conf-item"><span class="cmp-kind">${esc(C.KINDS[c.kind])}</span>
              <p><i>${esc(a.num)}</i> ${C.markDiff(c.a, c.da, esc)}</p><p><i>${esc(b.num)}</i> ${C.markDiff(c.b, c.db, esc)}</p></div>`).join('')}</div>` : ''}
          ${hosted ? `<div class="cmp-ai"><button type="button" class="btn" id="cmpAiBtn">Ask AI whether these overlap or conflict in substance</button>
            <div id="cmpAiOut" class="cmp-ai-out">${cmp.ai[p.i + '~' + p.j] ? esc(cmp.ai[p.i + '~' + p.j]) : ''}</div></div>` : ''}
          <div class="cmp-side">${side(mA, a, b)}${side(mB, b, a)}</div>
        </div>
      </div>`;
  }

  // ---- Scan: one text against every other text in the library ----
  const scan = { id: '', rows: [], total: 0, conf: false };
  const scanSections = {};

  async function runScan(id) {
    const box = $('#cmpResults'), here = '#compare~' + id + '~all';
    if (scan.id !== id) {
      await Promise.all(state.library.map((x) => loadDoc(x.id)));
      const secs = (x) => scanSections[x] || (scanSections[x] = sectionsOf(state.docs[x]));
      const A = secs(id), others = state.library.filter((m) => m.id !== id), rows = [];
      for (let k = 0; k < others.length; k++) {
        if (location.hash !== here) return;  // the reader moved on
        box.innerHTML = `<p class="muted">Checking ${k + 1} of ${others.length}: ${esc(others[k].short)}…</p>`;
        await new Promise((r) => setTimeout(r, 0));
        const pairs = window.ParallaxCompare.analyse(A, secs(others[k].id), false);
        // Same counting as the side-by-side view at its starting settings: best match for each provision, 55% or more.
        const seen = new Set();
        const best = pairs.filter((p) => p.score >= 0.55 && !seen.has(p.i) && seen.add(p.i));
        const dup = best.filter((p) => p.cls === 'dup').length, ov = best.filter((p) => p.cls === 'ov').length, mean = best.filter((p) => p.cls === 'mean').length;
        const conf = pairs.filter((p) => p.conf.length).length;
        if (dup + ov + mean + conf) rows.push({ m: others[k], dup, ov, mean, conf, share: best.length / Math.max(1, A.length) });
      }
      rows.sort((p, q) => (q.dup + q.ov + q.mean) - (p.dup + p.ov + p.mean) || q.conf - p.conf || q.dup - p.dup);
      scan.id = id; scan.rows = rows; scan.total = others.length; scan.count = A.length;
    }
    if (location.hash === here) renderScan();
  }

  function renderScan() {
    const box = $('#cmpResults');
    if (!box || !scan.id) return;
    const mA = meta(scan.id), rows = scan.conf ? scan.rows.filter((r) => r.conf) : scan.rows;
    const sum = (f) => scan.rows.reduce((n, r) => n + r[f], 0);
    const n = (v, one, many) => v + ' ' + (v === 1 ? one : many);
    const stats = [
      [scan.total, 'Other texts checked'],
      [scan.rows.filter((r) => r.dup + r.ov + r.mean).length, 'Texts with overlapping provisions'],
      [scan.rows.filter((r) => r.conf).length, 'Texts with possible conflicts'],
      [sum('dup'), 'Near-duplicate provisions found'],
      [sum('mean'), 'Similar in substance, worded differently'],
      [sum('conf'), 'Possible conflicts found'],
    ].map(([v, l]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join('');
    box.innerHTML = `<div class="cmp-stats">${stats}</div>
      <h2 class="scan-h">${rows.length ? `Texts that may overlap with ${esc(mA.short)} ${statusBadge(mA)}` : (scan.conf ? 'No possible conflicts found. Untick the filter to see overlaps.' : `Nothing in the library overlaps with ${esc(mA.short)} at this level.`)}</h2>
      ${rows.length ? '<p class="muted small">Most overlap first. Open one to read the matching provisions side by side.</p>' : ''}
      <div class="scan-list">${rows.map((r) => `<a class="scan-row" href="#compare~${scan.id}~${r.m.id}">
          <span class="scan-name"><b>${esc(r.m.title)}</b><span class="muted small">${statusBadge(r.m)} ${esc(r.m.subject)} · ${esc(r.m.jurisdiction)}</span></span>
          <span class="scan-badges">
            ${r.dup ? `<span class="cmp-badge dup">${n(r.dup, 'near-duplicate', 'near-duplicates')}</span>` : ''}
            ${r.ov ? `<span class="cmp-badge ov">${n(r.ov, 'overlap', 'overlaps')}</span>` : ''}
            ${r.mean ? `<span class="cmp-badge mean">${r.mean} similar in substance</span>` : ''}
            ${r.conf ? `<span class="cmp-badge conf">${n(r.conf, 'possible conflict', 'possible conflicts')}</span>` : ''}
          </span>
          <span class="scan-share"><b>${Math.round(100 * r.share)}%</b><span class="muted small">of its ${scan.count} provisions matched</span></span></a>`).join('')}</div>`;
  }

  async function viewCompare(ids) {
    state.current = null;
    renderToc();
    document.title = 'Compare · Parallax';
    const scanAll = ids.length === 2 && ids[1] === 'all' && !!meta(ids[0]);
    const valid = scanAll || (ids.length === 2 && ids.every((id) => meta(id)));
    const areas = [...new Set(state.library.map((m) => m.subject))].sort();
    const options = (picked) => areas.map((x) => `<optgroup label="${esc(x)}">${state.library.filter((m) => m.subject === x)
      .sort((p, q) => p.title.localeCompare(q.title))
      .map((m) => `<option value="${m.id}" ${m.id === picked ? 'selected' : ''}>${esc(m.title)}${m.jurisdiction === 'India (Central)' ? '' : ' (' + esc(m.jurisdiction) + ')'}</option>`).join('')}</optgroup>`).join('');
    main.innerHTML = `
      <nav class="crumbs"><a href="#library">Home</a></nav>
      <header class="chapter-head"><h1>Compare</h1>
        <p class="muted">Type the name of an Act or set of rules and Parallax checks it against every other text in the library, listing the ones with overlapping or possibly conflicting provisions. You can also pick two to compare side by side, or the same one twice to look inside a single text.</p></header>
      <form class="finder" id="cmpForm" onsubmit="return false">
        <label class="grow">Act or rules to check<input id="cmpType" data-combo="cmpNames" autocomplete="off" placeholder="Start typing, for example Hindu Marriage" value="${valid ? esc(meta(ids[0]).title) : ''}"><button type="button" class="combo-arrow" data-combo-for="cmpType" aria-label="Show the full list" tabindex="-1">▾</button>
          <datalist id="cmpNames">${state.library.slice().sort((p, q) => p.title.localeCompare(q.title)).map((m) => `<option value="${esc(m.title)}"></option>`).join('')}</datalist></label>
        <label class="grow">Check against<select id="cmpB"><option value="all" ${!valid || scanAll ? 'selected' : ''}>Every other text in the library</option>${options(valid && !scanAll ? ids[1] : '')}</select></label>
        <button type="submit" class="btn primary" id="cmpGo">Find overlaps</button>
      </form>
      ${scanAll ? `<div class="cmp-controls">
          <label><input type="checkbox" id="scanConf" ${scan.conf ? 'checked' : ''}> Only texts with possible conflicts</label>
        </div>
        <div id="cmpResults"><p class="muted">Loading the library…</p></div>
        <p class="muted small">The score measures wording, not law. Formal provisions such as short titles, powers to make rules and protection of action taken in good faith match across many Acts; the texts at the top of the list share the most. Provisions are matched on wording and on legal concepts, so differently worded provisions on the same subject can be found. A possible conflict means matching clauses differ in a figure, shall or may, or a negative, or that two provisions on the same subject set a different time limit, term of imprisonment, fine or age. The difference may be deliberate, and a conflict that turns on reasoning rather than a stated term can still be missed.</p>`
      : valid ? `<div class="cmp-controls">
          <label>Minimum similarity <input type="range" id="cmpThr" min="20" max="95" step="5" value="${cmp.thr}"> <span id="cmpThrV">${cmp.thr}%</span></label>
          <label><input type="checkbox" id="cmpBest" ${cmp.best ? 'checked' : ''}> Best match only for each provision</label>
          <label><input type="checkbox" id="cmpConf" ${cmp.conf ? 'checked' : ''}> Only possible conflicts</label>
        </div>
        <div id="cmpResults"><p class="muted">Comparing…</p></div>
        <p class="muted small">The score measures wording, not law. It finds candidates for review; whether two provisions are legally redundant or in conflict is a judgment for the reader. Provisions are matched on wording and on legal concepts, so differently worded provisions on the same subject can be found. A possible conflict means matching clauses differ in a figure, shall or may, or a negative, or that two provisions on the same subject set a different time limit, term of imprisonment, fine or age. The difference may be deliberate, and a conflict that turns on reasoning rather than a stated term can still be missed.</p>`
      : `${hosted ? '' : '<p class="muted small">Text not in the library? <a href="paste.html">Paste or upload two Acts</a> to compare them instead.</p>'}
        <p class="muted">Want proof that this happens? See <a href="#cases">seven documented conflicts</a> between Acts in the library.</p>
        <p class="muted" id="cmpMsg">Or start with an example:</p>
        <div class="chips-row">
          <a class="chip-link" href="#compare~hindu-marriage-act-1955~special-marriage-act-1954">Hindu Marriage Act and Special Marriage Act</a>
          <a class="chip-link" href="#compare~tm-act-1999~gi-act-1999">Trade Marks Act and Geographical Indications Act</a>
          <a class="chip-link" href="#compare~water-act-1974~air-act-1981">Water Act and Air Act</a>
          <a class="chip-link" href="#compare~code-on-wages-2019~social-security-code-2020">Code on Wages and Social Security Code</a>
          <a class="chip-link" href="#compare~contract-act-1872~contract-act-1872">Repetition inside the Contract Act</a>
        </div>`}`;
    if (!valid) return;
    if (scanAll) return runScan(ids[0]);
    const key = ids.join('~');
    if (cmp.key !== key) {
      const [dA, dB] = await Promise.all(ids.map(loadDoc));
      await new Promise((r) => setTimeout(r, 30));  // let "Comparing…" paint before the scoring runs
      const same = ids[0] === ids[1];
      cmp.A = sectionsOf(dA);
      cmp.B = same ? cmp.A : sectionsOf(dB);
      cmp.pairs = window.ParallaxCompare.analyse(cmp.A, cmp.B, same);
      cmp.key = key; cmp.sel = 0; cmp.ai = {};
    }
    if (location.hash === '#compare~' + key) renderCompareResults();
  }

  main.addEventListener('submit', (e) => {
    if (e.target.id !== 'cmpForm') return;
    const typed = $('#cmpType').value.trim().toLowerCase(), b = $('#cmpB').value;
    const near = typed ? state.library.filter((m) => m.title.toLowerCase().includes(typed) || m.short.toLowerCase().includes(typed)) : [];
    const exact = state.library.find((m) => m.title.toLowerCase() === typed);
    if (!exact && near.length > 1) { toast('Several texts match. Pick one of the suggestions.'); return; }
    if (typed && !exact && !near.length) { toast('No Act or rules in the library has that name.'); return; }
    const a = exact ? exact.id : near.length ? near[0].id : '';
    if (!a || !b) { const msg = $('#cmpMsg'); if (msg) msg.textContent = 'Type or choose the name of an Act first.'; else toast('Type or choose the name of an Act first.'); return; }
    location.hash = '#compare~' + a + '~' + b;
  });
  main.addEventListener('input', (e) => {
    if (e.target.id === 'scanConf') { scan.conf = e.target.checked; renderScan(); }
    if (e.target.id === 'cmpThr') { cmp.thr = Number(e.target.value); $('#cmpThrV').textContent = cmp.thr + '%'; cmp.sel = 0; renderCompareResults(); }
    if (e.target.id === 'cmpConf') { cmp.conf = e.target.checked; cmp.sel = 0; renderCompareResults(); }
    if (e.target.id === 'cmpBest') { cmp.best = e.target.checked; cmp.sel = 0; renderCompareResults(); }
  });
  main.addEventListener('click', (e) => {
    if (e.target.id === 'cmpAiBtn') return void reviewPair();
    const pair = e.target.closest('[data-cmp]');
    if (!pair) return;
    cmp.sel = Number(pair.dataset.cmp);
    const top = $('#cmpList').scrollTop;
    renderCompareResults();
    $('#cmpList').scrollTop = top;
  });

  // #library, #saved, #search, #<id>, #<id>-c-3, #<id>-r-34, #<id>-a-schedule-6
  async function route() {
    const hash = location.hash.replace(/^#/, '');
    if (hash !== 'search') $('#q').value = '';
    try {
      if (!hash || hash === 'library') return viewLibrary();
      if (hash === 'saved') return await viewSaved();
      if (hash === 'acts') return viewLibrary('act');
      if (hash === 'rules') return viewLibrary('rules');
      if (hash === 'cases') return await viewCases();
      if (hash === 'tour') return viewTour();
      if (hash === 'compare' || hash.startsWith('compare~')) return await viewCompare(hash.split('~').slice(1));
      if (hash === 'search') return state.query ? await viewSearch(state.query) : viewLibrary();
      const m = state.library.filter((x) => hash === x.id || hash.startsWith(x.id + '-'))
        .sort((x, y) => y.id.length - x.id.length)[0];
      if (!m) return viewNotFound();
      const id = m.id;
      noteOpened(id);
      const rest = hash.slice(id.length + 1);
      if (!rest) return await viewOverview(id);
      const part = /^(c|r|a)-(.+)$/.exec(rest);
      if (!part) return viewNotFound();
      if (part[1] === 'c') return await viewChapter(id, Number(part[2]));
      if (part[1] === 'a') return await viewAnnex(id, part[2]);
      const doc = await loadDoc(id);
      const rule = findRule(doc, part[2]);
      return rule ? await viewChapter(id, rule.chapter, rule.n) : viewNotFound();
    } finally {
      if (!askEl.hidden) renderChat();
    }
  }

  $('#searchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#q').value.trim();
    if (!q) return;
    state.query = q;
    if (location.hash === '#search') route(); else location.hash = '#search';
  });

  $('#askBtn').addEventListener('click', () => (askEl.hidden ? openAsk() : closeAsk()));
  $('#askClose').addEventListener('click', closeAsk);
  $('#askPick').addEventListener('change', async (e) => { state.askDoc = e.target.value; await loadDoc(state.askDoc); renderChat(); });
  $('#askClear').addEventListener('click', () => { state.chats[askDocId()] = []; renderChat(); });
  $('#askForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#askInput');
    const q = input.value;
    input.value = '';
    sendQuestion(q);
  });
  $('#askInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#askForm').requestSubmit(); }
  });
  $('#askLog').addEventListener('click', (e) => {
    const example = e.target.closest('.example');
    if (example) sendQuestion(example.textContent);
  });

  // ---- Dropdown of names under a text box (drawn in the page, so it opens the same in every browser) ----
  let combo = null;  // { input, box, at }
  function comboClose() { if (combo) { combo.box.remove(); combo = null; } }
  function comboOpen(input, all) {
    if (!combo || combo.input !== input) {
      comboClose();
      const box = document.createElement('div');
      box.className = 'combo';
      box.setAttribute('role', 'listbox');
      input.parentElement.appendChild(box);
      combo = { input, box, at: -1 };
    }
    const typed = all ? [] : input.value.toLowerCase().split(/\s+/).filter(Boolean);
    const names = [...document.querySelectorAll('#' + input.dataset.combo + ' option')].map((o) => o.value)
      .filter((t) => typed.every((w) => t.toLowerCase().includes(w)));
    combo.at = -1;
    combo.box.innerHTML = names.length
      ? names.map((t) => `<button type="button" class="combo-item" role="option" tabindex="-1" data-name="${esc(t)}">${esc(t)}</button>`).join('')
      : '<p class="combo-none">Nothing in the library has that name.</p>';
  }
  function comboPick(name) {
    const input = combo.input;
    comboClose();
    input.value = name;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    comboClose();  // the input event reopens it; a picked name needs no list
  }
  document.addEventListener('focusin', (e) => { if (e.target.dataset && e.target.dataset.combo) comboOpen(e.target); });
  document.addEventListener('click', (e) => {
    const arrow = e.target.closest('.combo-arrow');
    if (arrow) {  // the arrow shows every name, or closes the list if it is open
      const input = document.getElementById(arrow.dataset.comboFor);
      if (combo && combo.input === input && combo.fromArrow) return comboClose();
      input.focus();
      comboOpen(input, true);
      combo.fromArrow = true;
      return;
    }
    if (e.target.dataset && e.target.dataset.combo) return comboOpen(e.target);
    if (combo && !e.target.closest('.combo')) comboClose();
  });
  document.addEventListener('input', (e) => { if (e.target.dataset && e.target.dataset.combo) comboOpen(e.target); });
  document.addEventListener('mousedown', (e) => {
    const item = e.target.closest('.combo-item');
    if (item && combo) { e.preventDefault(); comboPick(item.dataset.name); }
  });
  document.addEventListener('keydown', (e) => {
    if (!combo || e.target !== combo.input) return;
    const items = [...combo.box.querySelectorAll('.combo-item')];
    if (e.key === 'Escape') return comboClose();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      combo.at = (combo.at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach((b, k) => b.classList.toggle('on', k === combo.at));
      items[combo.at].scrollIntoView({ block: 'nearest' });
    }
    if (e.key === 'Enter' && combo.at >= 0 && items[combo.at]) { e.preventDefault(); comboPick(items[combo.at].dataset.name); }
    if (e.key === 'Tab') comboClose();
  });
  window.addEventListener('hashchange', comboClose);

  main.addEventListener('input', (e) => {
    if (!e.target.closest('#finder')) return;
    if (e.target.id === 'nameFind') {  // a name picked from the dropdown opens that text
      const typed = e.target.value.trim().toLowerCase();
      const hit = typed && state.library.find((m) => m.title.toLowerCase() === typed);
      if (hit) { location.hash = '#' + hit.id; return; }
    }
    applyFinder();
  });
  main.addEventListener('change', (e) => { if (e.target.closest('#finder')) applyFinder(); });
  main.addEventListener('click', (e) => {
    const state_ = e.target.closest('[data-pick]');
    if (state_) { $('#placePick').value = state_.dataset.pick; applyFinder(); $('#placePick').focus(); return; }
    const area_ = e.target.closest('[data-area-pick]');
    if (area_) { $('#areaPick').value = area_.dataset.areaPick; applyFinder(); $('#areaPick').focus(); return; }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const id = state.current;
    if (act === 'ask') return openAsk();
    const article = btn.closest('.rule');
    if (!article) return;
    const rule = findRule(state.docs[id], article.dataset.rule);
    const n = rule.n;
    const m = meta(id);
    const url = hosted ? '' : location.origin + location.pathname + `#${id}-r-${n}`;
    const unit = words(m).unit;
    if (act === 'link') copy(url, 'Link to ' + unit + ' ' + n + ' copied');
    if (act === 'cite') {
      const text = `${n}. ${rule.heading}.\u2014${rule.blocks.map((b) => b.text).join('\n')}\n\n` +
        `${unit} ${n}, ${m.title}. ${m.textVersion}` + (url ? '\n' + url : '');
      copy(text, unit + ' ' + n + ' copied with its citation');
    }
    if (act === 'save') {
      const on = saved.toggle(id, n);
      btn.textContent = on ? 'Saved' : 'Save';
      btn.setAttribute('aria-pressed', on);
      toast(on ? unit + ' ' + n + ' saved' : unit + ' ' + n + ' removed from saved');
    }
    if (act === 'ask-rule') openAsk(`About ${unit} ${n} (${rule.heading}): `);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
      e.preventDefault();
      $('#q').focus();
    }
    if (e.key === 'Escape' && !askEl.hidden) closeAsk();
  });

  window.addEventListener('hashchange', route);

  fetch('data/library.json').then((r) => r.json()).then((lib) => {
    state.library = lib.instruments;
    route();
  }).catch(() => {
    main.innerHTML = '<section class="hero"><h1>Could not load the library</h1><p>Reload the page to try again.</p></section>';
  });
})();
