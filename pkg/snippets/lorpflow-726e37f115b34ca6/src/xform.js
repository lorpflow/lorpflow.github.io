// XForm (ODK / KoboToolbox) viewer.
// Renders an XForm definition, evaluates relevant / required / constraint / calculate with the browser's XPath
// engine, and produces an OpenRosa instance XML. Rust syncs the files from Dropbox and calls set_forms().
// Supported: input (text, int, decimal, date, time, dateTime, geopoint, multiline), select, select1, trigger,
// groups (one page per top-level group), inline / itemset choices, CSV lookups (jr://file-csv/...), choice filters
// that compare against other answers. Not supported (a notice is shown): repeats, images/audio, range, rank,
// pulldata(), today()/now() in expressions and other non-XPath-1.0 functions.

import { geo_current } from './geo.js';
import { vault_get, vault_put } from './vault.js';
const NS_JR = 'http://openrosa.org/javarosa';
const CONTROLS = new Set(['input', 'select', 'select1', 'trigger', 'upload', 'range', 'rank']);
const $ = id => document.getElementById(id);
const kids = (el, name) => (el ? [...el.children].filter(c => c.localName === name) : []);
const kid = (el, name) => kids(el, name)[0];
const make = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const emptyDoc = () => new DOMParser().parseFromString('<root/>', 'text/xml');
const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3) | 8).toString(16); }));

// The instance lives in the XForms namespace; XPath name tests need it removed.
function stripNs(el) {
  const s = new XMLSerializer().serializeToString(el).replace(/\sxmlns="[^"]*"/g, '');
  return new DOMParser().parseFromString(s, 'text/xml');
}

function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim() !== ''));
}

// CSV -> <root><item><column>value</column>...</item></root>, as Collect/Enketo expose it.
function csvDoc(text) {
  const [head = [], ...rows] = parseCsv(text);
  const names = head.map(h => h.trim().replace(/[^\w.-]/g, '_').replace(/^([\d.-])/, '_$1'));
  const d = emptyDoc();
  rows.forEach(r => {
    const item = d.createElement('item');
    names.forEach((n, i) => { if (n) { const e = d.createElement(n); e.textContent = (r[i] ?? '').trim(); item.appendChild(e); } });
    d.documentElement.appendChild(item);
  });
  return d;
}

// selected(a, b) is not XPath 1.0: rewrite to a contains() test on space-delimited values.
function rewrite(expr) {
  let out = '', i = 0;
  const re = /selected\s*\(/g;
  while (i < expr.length) {
    re.lastIndex = i;
    const hit = re.exec(expr);
    if (!hit) { out += expr.slice(i); break; }
    if (hit.index > 0 && /[\w-]/.test(expr[hit.index - 1])) { out += expr.slice(i, re.lastIndex); i = re.lastIndex; continue; } // e.g. count-selected(
    out += expr.slice(i, hit.index);
    let j = re.lastIndex, depth = 1, quote = null, comma = -1;
    for (; j < expr.length && depth; j++) {
      const c = expr[j];
      if (quote) { if (c === quote) quote = null; }
      else if (c === "'" || c === '"') quote = c;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (c === ',' && depth === 1 && comma < 0) comma = j;
    }
    if (comma < 0 || depth) return expr; // malformed: leave alone, evaluation will report it
    const a = rewrite(expr.slice(re.lastIndex, comma)), b = rewrite(expr.slice(comma + 1, j - 1));
    out += `contains(concat(' ', normalize-space(${a}), ' '), concat(' ', normalize-space(${b}), ' '))`;
    i = j;
  }
  return out;
}

/** Time as the office sees it: New Zealand local time, e.g. "2026-12-10 08:15 NZDT" and "20261210-0815". */
export function nzTime(d) {
  const f = new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' });
  const p = Object.fromEntries(f.formatToParts(d).map(x => [x.type, x.value]));
  return { stamp: `${p.year}${p.month}${p.day}-${p.hour}${p.minute}`, display: `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} ${p.timeZoneName}` };
}

// ---------- half-filled forms ----------
// The phone can close the app at any moment (the camera or a map app is in front), so what has been typed is saved, encrypted, on every change and put back
// when the form is opened again the same day. { form file: { day, values: { path: text }, page } }
const DRAFTS = 'form_drafts';
let store = { get: () => vault_get(DRAFTS), put: text => vault_put(DRAFTS, text) };
let drafts = {}, draftsLoaded = null, draftsRead = false, saveWarned = false;
/** Tests: where drafts are kept ({ get(), put(text) }). Forgets what is in memory, as a restart of the app does. */
export function _setDraftStore(s) { store = s; drafts = {}; draftsLoaded = null; draftsRead = saveWarned = false; }
const nzDay = () => nzTime(new Date()).stamp.slice(0, 8);

function loadDrafts() {
  return (draftsLoaded ||= (async () => {
    let saved = {};
    try { saved = JSON.parse((await store.get()) || '{}'); } catch { /* none, or not readable: start fresh */ }
    for (const [name, d] of Object.entries(saved)) if (d?.day === nzDay() && !(name in drafts)) drafts[name] = d;
    draftsRead = true;
    if (view && !view.dirty && drafts[view.name]) start();
  })());
}
function persist() {
  const write = () => store.put(JSON.stringify(drafts)); // (the text is taken as things are now, not when the write gets its turn)
  return (draftsRead ? new Promise(done => done(write())) : loadDrafts().then(write)).catch(() => {
    if (saveWarned) return;
    saveWarned = true;
    const b = $('form-root'); b?.prepend(make('p', 'qerr', 'This phone will not save your answers as you go. Finish the form before leaving the app.'));
  });
}
function keepDraft(name, d) {
  if (d) drafts[name] = { day: nzDay(), ...d }; else delete drafts[name];
  persist();
}
/** Rust calls this once a submitted form is safely stored: only now is its draft removed from the phone. */
export function form_saved() { persist(); }

// ---------- tick boxes in two columns ----------
// The choices of a select / select1 question go in one or two columns, whichever reads best: two columns that line up (the second column starts at the same
// place on every row; it need not be the middle of the screen: the first column is only as wide as its longest choice), the split chosen so the list is as short
// as possible; a long label may wrap, and with fewer than 3 choices, or when two columns would be worse, there is one column.
const COL_GAP = 20, MIN_COL = 130; // px

/** widths: each choice's natural one-line width (px); W: room (px). Returns { cols: 1 } or { cols: 2, rows, w1, w2, fits } (rows = choices in the first column). */
export function _columns(widths, W, gap = COL_GAP, minCol = MIN_COL) {
  const n = widths.length, lines = (w, c) => Math.max(1, Math.ceil(w / c)), sum = (a, c) => a.reduce((t, w) => t + lines(w, c), 0);
  const score = (rows, total) => rows + 0.25 * (total - n); // wrapped lines cost a little more than whole rows
  const one = sum(widths, W);
  let best = { cols: 1 }, cost = score(one, one);
  if (n < 3 || W < 2 * minCol + gap) return best;
  const room = W - gap;
  for (let k = Math.ceil(n / 2); k < n; k++) { // k choices in the first column (read top to bottom), the rest in the second
    const a = widths.slice(0, k), b = widths.slice(k);
    let w1 = Math.max(...a), w2 = Math.max(...b);
    const fits = w1 + w2 <= room;
    // when one line each does not fit: both columns shrink in proportion, or one column keeps its natural width and the other takes the rest (its long labels wrap); the best of these
    const f = room / (w1 + w2), tries = fits ? [[w1, w2]] : [[w1 * f, w2 * f], [w1, room - w1], [room - w2, w2]];
    for (const [x1, x2] of tries) {
      if ((x1 < w1 && x1 < minCol) || (x2 < w2 && x2 < minCol)) continue; // a column is never squeezed into a sliver (one that already fits on a line is fine, however short)
      const l1 = sum(a, x1), l2 = sum(b, x2), c = score(Math.max(l1, l2), l1 + l2);
      if (c < cost - 1e-9) { cost = c; best = { cols: 2, rows: k, w1: x1, w2: x2, fits }; }
    }
  }
  return best;
}

function fitColumns(holder) {
  const labels = [...holder.children].filter(c => c.matches('label.opt')), W = holder.clientWidth;
  const clear = () => { holder.classList.remove('cols2'); holder.style.gridTemplateColumns = holder.style.gridTemplateRows = ''; };
  clear();
  if (!W || labels.length < 3) return; // hidden right now (it is laid out when it is shown) or too few to split
  holder.classList.add('measure'); // every choice on one line, as wide as it wants
  const widths = labels.map(l => Math.ceil(l.getBoundingClientRect().width) + 1);
  holder.classList.remove('measure');
  const r = _columns(widths, W);
  if (r.cols !== 2) return;
  holder.classList.add('cols2');
  holder.style.gridTemplateRows = `repeat(${r.rows}, auto)`;
  holder.style.gridTemplateColumns = r.fits ? `${Math.ceil(r.w1)}px minmax(0, 1fr)` : `minmax(0, ${r.w1.toFixed(1)}fr) minmax(0, ${r.w2.toFixed(1)}fr)`;
}

// Choices are laid out again when the room changes (the phone is turned) and when the page they are on is shown for the first time.
function watchColumns(holder) {
  if (typeof ResizeObserver === 'undefined') return;
  new ResizeObserver(() => { if (holder.clientWidth !== holder._fitW) { holder._fitW = holder.clientWidth; fitColumns(holder); } }).observe(holder);
}

// ---------- module state (what Rust talks to) ----------

let files = {};        // file name -> text; Rust has already put the jobs_today.csv built from currentJobs.geojson in (src/jobs_today.rs)
let sel = null;        // selected form file
let view = null;       // the form currently on screen: { el, name, dirty }
let wired = false;
const notesState = new Map(); // job number -> { state: loading | found | opening | none | error, text }: how the Job Notes lookup went (Rust answers through map.js)

const signature = (f, name) => (f[name] || '') + '\u0001' +
  Object.keys(f).filter(n => /\.csv$/i.test(n)).sort().map(n => n + '\u0002' + f[n]).join('\u0001');
const titleOf = xml => /<h:title>([^<]*)<\/h:title>/.exec(xml || '')?.[1] || '';

function wire() {
  loadDrafts();
  if (wired) return; wired = true;
  $('form-pick').addEventListener('change', e => { sel = e.target.value; localStorage.setItem('xform_sel', sel); start(); });
  $('form-update').addEventListener('click', () => { keepDraft(sel, null); start(); }); // "Update now" gives a fresh form
}

export function set_forms(next) {
  wire();
  const prev = files;
  files = Object.assign({}, next);
  const xmls = Object.keys(files).filter(n => /\.xml$/i.test(n)).sort();
  const pick = $('form-pick');
  pick.replaceChildren(...xmls.map(n => { const o = make('option', '', titleOf(files[n]) || n); o.value = n; return o; }));
  $('form-pick-wrap').hidden = xmls.length < 2;
  if (!xmls.length) {
    view = null; sel = null;
    $('form-root').textContent = 'No form yet. Put the form XML (and any CSV files it uses) in the forms folder in Dropbox.';
    return;
  }
  const saved = localStorage.getItem('xform_sel');
  sel = xmls.includes(sel) ? sel : xmls.includes(saved) ? saved : xmls[0];
  pick.value = sel;
  const changed = signature(prev, sel) !== signature(files, sel);
  if (!view || view.name !== sel) start();
  else if (changed) { if (view.dirty) $('form-banner').hidden = false; else start(); } // never wipe answers silently
}

/** H&S button in the job panel: fill this job into the form. 'listed' (it is one of the form's jobs, so just selected), 'other' (not in the list: Other + its number), or null (no form). */
export function form_job(job) {
  if (!sel) return null; // no form synced yet: the Forms tab already says so
  if (!view || !view.el.querySelector('.page')) start(); // no form on screen yet, or the last one was already submitted
  return view ? view.prefillJob(String(job)) : null;
}
if (typeof document !== 'undefined') {
  document.addEventListener('job-hs', e => { // fired by the job panel (map.js)
    if (e.detail?.job) form_job(e.detail.job);
    document.getElementById('nav-form')?.click();
  });
}

// Rust tells (through map.js) how a Job Notes lookup went; the form's "Job Notes Checked" question shows it.
if (typeof document !== 'undefined') {
  document.addEventListener('job-notes-state', e => {
    const d = e.detail || {};
    if (!d.job) return;
    notesState.set(Number(d.job), { state: d.state, text: d.text || '' });
    view?.renderNotes?.();
  });
}

function start() {
  $('form-banner').hidden = true;
  const root = $('form-root');
  root.replaceChildren();
  const csvs = {};
  Object.keys(files).filter(n => /\.csv$/i.test(n)).forEach(n => { csvs[n.toLowerCase()] = files[n]; });
  const name = sel, saved = drafts[name];
  try { view = buildView(files[name], csvs, start, saved?.day === nzDay() ? saved : null, d => keepDraft(name, d)); view.name = name; root.append(view.el); }
  catch (e) { view = null; root.textContent = 'This form could not be shown: ' + e.message; }
}

// ---------- the form ----------

function buildView(xml, csvs, restart, draft, keep) {
  const dom = new DOMParser().parseFromString(xml, 'text/xml');
  if (dom.getElementsByTagName('parsererror').length) throw new Error('the XML could not be read');
  const head = kid(dom.documentElement, 'head'), body = kid(dom.documentElement, 'body'), model = kid(head, 'model');
  if (!model || !body) throw new Error('this is not an XForm');
  const title = kid(head, 'title')?.textContent || 'Form';
  const warnings = new Set(), warn = m => warnings.add(m);
  const X = XPathResult;

  // labels
  const itext = {};
  const trs = kids(kid(model, 'itext'), 'translation');
  const tr = trs.find(t => t.getAttribute('default')) || trs[0];
  kids(tr, 'text').forEach(t => {
    const v = kids(t, 'value').find(v => !v.getAttribute('form'));
    if (v) itext[t.getAttribute('id')] = v.textContent;
  });
  const textOf = (el, tag) => {
    const l = kid(el, tag);
    if (!l) return '';
    const ref = l.getAttribute('ref');
    if (!ref) return l.textContent.trim();
    const m = /^jr:itext\(\s*'([^']*)'\s*\)$/.exec(ref.trim());
    return m ? (itext[m[1]] ?? m[1]) : ref;
  };

  // data
  const insts = kids(model, 'instance');
  if (!insts.length || !insts[0].firstElementChild) throw new Error('the form has no data section');
  const doc = stripNs(insts[0].firstElementChild);
  const formId = doc.documentElement.localName;
  const secondary = {};
  insts.slice(1).forEach(i => {
    const id = i.getAttribute('id'), src = i.getAttribute('src') || '';
    if (/^jr:\/\/file-csv\//.test(src)) {
      const name = decodeURIComponent(src.split('/').pop()).toLowerCase();
      if (csvs[name] == null) warn('Missing file in the Dropbox forms folder: ' + name);
      secondary[id] = csvDoc(csvs[name] || '');
    } else if (src) { warn('Unsupported external data: ' + src); secondary[id] = emptyDoc(); }
    else secondary[id] = i.firstElementChild ? stripNs(i.firstElementChild) : emptyDoc();
  });

  const run = (expr, ctx, type, d = doc) => {
    try { return d.evaluate(rewrite(expr), ctx, null, type, null); }
    catch (e) { warn('Unsupported expression: ' + expr.trim()); return null; }
  };
  const bool = (expr, ctx, dflt) => { const r = run(expr, ctx, X.BOOLEAN_TYPE); return r ? r.booleanValue : dflt; };
  const str = (expr, ctx, d = doc) => { const r = run(expr, ctx, X.STRING_TYPE, d); return r ? r.stringValue : ''; };
  const nodeAt = path => { try { return doc.evaluate(path.trim(), doc, null, X.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue; } catch (e) { return null; } };

  const bindOf = new Map();
  kids(model, 'bind').forEach(b => {
    const node = nodeAt(b.getAttribute('nodeset') || '');
    if (!node) return;
    bindOf.set(node, {
      type: b.getAttribute('type') || 'string', required: b.getAttribute('required'), relevant: b.getAttribute('relevant'),
      constraint: b.getAttribute('constraint'), msg: b.getAttributeNS(NS_JR, 'constraintMsg'), calculate: b.getAttribute('calculate'),
      preload: b.getAttributeNS(NS_JR, 'preload'), pp: b.getAttributeNS(NS_JR, 'preloadParams'),
    });
  });

  const now = new Date(), pad = n => String(n).padStart(2, '0');
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  let deviceId = localStorage.getItem('xform_device');
  if (!deviceId) { deviceId = 'collect:' + uuid().slice(0, 16); localStorage.setItem('xform_device', deviceId); }
  bindOf.forEach((b, n) => {
    if (b.preload === 'timestamp') n.textContent = now.toISOString();
    else if (b.preload === 'date') n.textContent = today;
    else if (b.preload === 'property' && b.pp === 'deviceid') n.textContent = deviceId;
    else if (b.preload === 'uid') n.textContent = 'uuid:' + uuid();
  });

  // answers saved before the app was closed
  const pathOf = n => { const p = []; for (let x = n; x && x !== doc.documentElement; x = x.parentNode) p.unshift(x.localName); return p.join('/'); };
  let restored = 0;
  for (const [path, v] of Object.entries(draft?.values || {})) {
    const n = nodeAt('/' + formId + '/' + path);
    if (n && !n.children.length) { n.textContent = v; restored++; }
  }
  // (choice lists may depend on calculated answers: work those out before the questions are drawn)
  if (restored) bindOf.forEach((b, n) => { if (b.calculate) n.textContent = str(b.calculate, n); });

  // relevance (a node is relevant only if all its ancestors are)
  const relevantIn = (n, memo) => {
    if (memo.has(n)) return memo.get(n);
    const p = n.parentNode;
    const b = bindOf.get(n);
    const r = (p && p.nodeType === 1 ? relevantIn(p, memo) : true) && (!b?.relevant || bool(b.relevant, n, true));
    memo.set(n, r);
    return r;
  };

  // choices
  const lit = s => (s.includes("'") ? `"${s}"` : `'${s}'`);
  function itemsOf(c) {
    const out = kids(c, 'item').map(i => ({ value: kid(i, 'value')?.textContent ?? '', label: textOf(i, 'label') }));
    const set = kid(c, 'itemset');
    if (!set) return out;
    const m = /^\s*instance\(\s*'([^']+)'\s*\)([\s\S]*)$/.exec(set.getAttribute('nodeset') || '');
    const d = m && secondary[m[1]];
    if (!d) { warn('Unsupported choice list'); return out; }
    // answers referenced inside a choice filter are replaced by their current values
    const path = m[2].replace(new RegExp('/' + formId + '(?:/[\\w.-]+)+', 'g'), p => lit(str(p, doc)));
    const snap = run(path, d, X.ORDERED_NODE_SNAPSHOT_TYPE, d);
    if (!snap) return out;
    const valRef = kid(set, 'value')?.getAttribute('ref') || 'name';
    const lab = kid(set, 'label'), lref = (lab?.getAttribute('ref') || '').trim();
    const im = /^jr:itext\(([\s\S]+)\)$/.exec(lref);
    for (let k = 0; k < snap.snapshotLength; k++) {
      const it = snap.snapshotItem(k);
      let label;
      if (im) { const a = im[1].trim(); const id = /^'.*'$/.test(a) ? a.slice(1, -1) : str(a, it, d); label = itext[id] ?? id; }
      else label = lref ? str(lref, it, d) : (lab?.textContent || '');
      out.push({ value: str(valRef, it, d), label });
    }
    return out;
  }

  // controls
  const state = { dirty: restored > 0 };
  const controls = [], groups = [];
  let uid = 0;
  const typeErr = (t, v) => (t === 'int' && !/^-?\d+$/.test(v) ? 'Enter a whole number'
    : t === 'decimal' && !/^-?(\d+\.?\d*|\.\d+)$/.test(v) ? 'Enter a number' : '');

  function buildControl(c) {
    const kind = c.localName, node = nodeAt(c.getAttribute('ref') || '');
    if (!node) { warn('A question points at missing data: ' + (c.getAttribute('ref') || '?')); return make('span'); }
    const b = bindOf.get(node) || {}, id = 'q' + (++uid);
    const req = b.required && /^\s*true\(\)\s*$/.test(b.required);
    const wrap = make('div', 'q');
    const lab = make(kind === 'input' ? 'label' : 'div', 'ql', textOf(c, 'label') + (req ? ' *' : ''));
    if (kind === 'input') lab.htmlFor = id;
    wrap.append(lab);
    const hint = textOf(c, 'hint');
    if (hint) wrap.append(make('p', 'hint', hint));
    const err = make('p', 'qerr'); err.setAttribute('role', 'alert');
    const ctl = { kind, node, bind: b, wrap, err, rebuild: null };
    const set = v => { node.textContent = v; state.dirty = true; refresh(); remember(); };

    if (kind === 'input') {
      const t = b.type || 'string';
      if (t === 'geopoint') {
        const out = make('p', 'hint', node.textContent ? 'Recorded: ' + node.textContent : 'Not recorded yet');
        const btn = make('button', '', 'Record my location'); btn.type = 'button'; btn.id = id;
        btn.onclick = () => {
          btn.disabled = true; out.textContent = 'Locating…';
          geo_current(20000, 10000).then(([lat, lon, alt, acc]) => { // the live position if it is under 10 s old
            const v = [lat, lon, Number.isFinite(alt) ? alt : 0, acc].join(' ');
            set(v); out.textContent = 'Recorded: ' + v; btn.disabled = false;
          }, e => { out.textContent = 'Could not get location: ' + e; btn.disabled = false; });
        };
        wrap.append(btn, out);
      } else if (!['string', 'int', 'decimal', 'date', 'time', 'dateTime'].includes(t)) {
        warn('Unsupported answer type: ' + t); wrap.append(make('p', 'hint', 'This question type is not supported here.'));
      } else {
        const multi = t === 'string' && /multiline/.test(c.getAttribute('appearance') || '');
        const inp = document.createElement(multi ? 'textarea' : 'input'); inp.id = id;
        if (!multi) inp.type = { date: 'date', time: 'time', dateTime: 'datetime-local' }[t] || 'text';
        if (t === 'int') inp.inputMode = 'numeric';
        if (t === 'decimal') inp.inputMode = 'decimal';
        const local = iso => { const d = new Date(iso), p = n => String(n).padStart(2, '0'); return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
        inp.value = t === 'dateTime' && node.textContent ? local(node.textContent) : node.textContent;
        inp.addEventListener('input', () => set(t === 'dateTime' && inp.value ? new Date(inp.value).toISOString() : inp.value));
        wrap.append(inp);
      }
    } else if (kind === 'select' || kind === 'select1') {
      const multi = kind === 'select', holder = make('div', 'opts'); wrap.append(holder);
      watchColumns(holder);
      let key = '';
      const draw = () => {
        const items = itemsOf(c); key = JSON.stringify(items);
        const cur = node.textContent.trim().split(/\s+/).filter(Boolean);
        const keep = cur.filter(v => items.some(i => i.value === v));
        if (keep.length !== cur.length) node.textContent = keep.join(' ');
        holder.replaceChildren();
        if (!items.length) { holder.append(make('p', 'hint', 'No options available.')); return; }
        if (!multi && items.length > 6) {
          const s = make('select'); s.id = id; s.append(new Option('Choose…', ''));
          items.forEach(i => s.append(new Option(i.label, i.value)));
          s.value = node.textContent; s.onchange = () => set(s.value); holder.append(s);
        } else items.forEach(i => {
          const l = make('label', 'opt'), inp = document.createElement('input');
          inp.type = multi ? 'checkbox' : 'radio'; inp.name = id; inp.value = i.value; inp.checked = keep.includes(i.value);
          inp.onchange = () => set(multi ? [...holder.querySelectorAll('input:checked')].map(x => x.value).join(' ') : i.value);
          l.append(inp, ' ' + i.label); holder.append(l);
        });
        holder._fitW = holder.clientWidth; fitColumns(holder); // (does nothing while the page is hidden: the observer does it when it is shown)
      };
      draw();
      if (/\[/.test(kid(c, 'itemset')?.getAttribute('nodeset') || '')) ctl.rebuild = () => { if (JSON.stringify(itemsOf(c)) !== key) draw(); };
    } else if (kind === 'trigger') {
      const l = make('label', 'opt'), inp = document.createElement('input');
      inp.type = 'checkbox'; inp.id = id; inp.checked = node.textContent === 'OK';
      inp.onchange = () => set(inp.checked ? 'OK' : '');
      l.append(inp, ' OK'); wrap.append(l);
    } else {
      warn('Unsupported question type: ' + kind); wrap.append(make('p', 'hint', 'This question type is not supported here.'));
    }
    wrap.append(err);
    controls.push(ctl);
    return wrap;
  }

  function buildGroup(g, top) {
    const sec = make(top ? 'section' : 'fieldset', top ? 'page' : 'grp');
    const l = textOf(g, 'label');
    if (l) sec.append(make(top ? 'h2' : 'legend', '', l));
    const node = g.getAttribute('ref') ? nodeAt(g.getAttribute('ref')) : null;
    if (node) groups.push({ node, el: sec });
    [...g.children].forEach(ch => {
      if (ch.localName === 'group') sec.append(buildGroup(ch, false));
      else if (CONTROLS.has(ch.localName)) sec.append(buildControl(ch));
      else if (ch.localName === 'repeat') { warn('Repeating sections are not supported'); }
    });
    return sec;
  }

  const pages = [];
  let loose = null;
  [...body.children].forEach(ch => {
    if (ch.localName === 'group') { loose = null; pages.push(buildGroup(ch, true)); }
    else if (CONTROLS.has(ch.localName)) { if (!loose) { loose = make('section', 'page'); pages.push(loose); } loose.append(buildControl(ch)); }
  });
  if (!pages.length) throw new Error('the form has no questions');

  // validation
  function problem(ctl) {
    if (!relevantIn(ctl.node, new Map())) return '';
    const v = ctl.node.textContent.trim(), b = ctl.bind;
    if (v === '') return b.required && bool(b.required, ctl.node, false) ? 'This question is required' : '';
    const te = typeErr(b.type, v);
    if (te) return te;
    if (b.constraint && !bool(b.constraint, ctl.node, true)) return b.msg || 'This answer is not allowed';
    return '';
  }
  function check(scope) {
    let first = null;
    controls.filter(c => scope.contains(c.wrap)).forEach(c => {
      const m = problem(c);
      c.err.textContent = m; c.wrap.classList.toggle('bad', !!m);
      if (m && !first) first = c;
    });
    return first;
  }

  // The job panel's H&S button: select this job in the job question, or "other" plus its number when the job is not in the list.
  // Only the job answers change; anything else already typed stays. Returns 'listed', 'other', or null if this form has no such question.
  function prefillJob(job) {
    const by = n => controls.find(c => c.node.localName === n);
    const sel = by('Job_Number_Select'), num = by('Job_Number'), none = by('NoJob');
    if (!sel) return null;
    none?.wrap.querySelectorAll('input:checked').forEach(i => { i.checked = false; i.onchange?.(); }); // "No job number" would hide the job question
    const pick = v => {
      const dd = sel.wrap.querySelector('select');
      if (dd) { if (![...dd.options].some(o => o.value === v)) return false; dd.value = v; dd.onchange(); return true; }
      const r = [...sel.wrap.querySelectorAll('input[type=radio]')].find(i => i.value === v);
      if (!r) return false;
      r.checked = true; r.onchange(); return true;
    };
    let result = 'listed';
    if (!pick(job)) {
      if (!pick('other')) return null;
      const inp = num?.wrap.querySelector('input');
      if (inp) { inp.value = job; inp.dispatchEvent(new CustomEvent('input')); }
      result = 'other';
    }
    const pg = pages.findIndex(p => p.contains(sel.wrap));
    if (pg >= 0 && !pages[pg].hidden) show(pg);
    return result;
  }

  // "Job Notes Checked": under the tick box, whether the chosen job has Job Notes (looked up from the job number in the first question,
  // "Other" included) and a button to open them, as in the job panel on the map.
  const byName = n => controls.find(c => c.node.localName === n);
  const notesCtl = byName('Job_Notes_Checked');
  const notesBox = notesCtl && make('div', 'jobnotes');
  if (notesBox) { const tick = notesCtl.wrap.querySelector('label.opt'); if (tick) tick.after(notesBox); else notesCtl.wrap.append(notesBox); }
  let notesJob = 0, notesTimer = null;
  const jobNow = () => {
    const shown = c => (c && !c.wrap.hidden ? c.node.textContent.trim() : '');
    const pick = shown(byName('Job_Number_Select')), raw = pick && pick.toLowerCase() !== 'other' ? pick : shown(byName('Job_Number'));
    return /^[1-9]\d{4,8}$/.test(raw) ? Number(raw) : 0; // a typed number counts once it has 5 digits, so half-typed numbers are not looked up
  };
  const ask = ev => document.dispatchEvent(new CustomEvent('job-notes-' + ev, { detail: { job: notesJob }, bubbles: true })); // Rust listens on window
  function renderNotes() {
    if (!notesBox) return;
    const n = notesJob ? (notesState.get(notesJob) || { state: 'loading', text: '' }) : null;
    const say = (t, cls) => make('p', 'hint' + (cls ? ' ' + cls : ''), t);
    const btn = (label, cls, onclick, off) => { const b = make('button', cls, label); b.type = 'button'; b.onclick = onclick; b.disabled = !!off; return b; };
    const row = [];
    if (!n) row.push(say('Choose the job above to look for its Job Notes.'));
    else if (n.state === 'found') { row.push(btn('Open Job Notes', 'primary', () => ask('open'))); if (!/^job notes\.docx$/i.test(n.text)) row.push(say(n.text)); }
    else if (n.state === 'opening') row.push(btn('Opening…', 'primary', null, true));
    else if (n.state === 'loading') row.push(say('Looking for Job Notes…'));
    else if (n.state === 'none') row.push(say(n.text));
    else { row.push(say(n.text || 'Could not look for Job Notes', 'err'), btn('Try again', '', () => { notesState.set(notesJob, { state: 'loading', text: '' }); renderNotes(); ask('find'); })); }
    notesBox.replaceChildren(...row);
  }
  function updateNotes() {
    if (!notesBox) return;
    const j = jobNow();
    if (j === notesJob) return;
    notesJob = j;
    clearTimeout(notesTimer);
    if (j) {
      if (!notesState.has(j)) notesState.set(j, { state: 'loading', text: '' }); // a saved answer shows at once while the lookup checks it
      notesTimer = setTimeout(() => { if (el.isConnected && notesJob === j) ask('find'); }, 300);
      notesTimer.unref?.();
    }
    renderNotes();
  }

  // paging
  let cur = 0;
  const nav = make('div', 'nav'), back = make('button', '', 'Back'), next = make('button', 'primary', 'Next'), prog = make('span', 'prog');
  back.type = next.type = 'button';
  const visible = () => pages.map((_, i) => i).filter(i => !pages[i].hidden);
  function updateNav() {
    const v = visible(), pos = v.indexOf(cur);
    back.hidden = pos <= 0;
    next.textContent = pos === v.length - 1 ? 'Submit' : 'Next';
    prog.textContent = `Page ${pos + 1} of ${v.length}`;
  }
  function show(i) { cur = i; pages.forEach((p, k) => p.classList.toggle('on', k === i)); updateNav(); }

  // what has been answered (and when the form was started), for the draft
  function remember() {
    if (!state.dirty) return;
    const values = {};
    controls.forEach(c => { const v = c.node.textContent; if (v !== '' && !c.bind.calculate) values[pathOf(c.node)] = v; });
    const answered = Object.keys(values).length > 0;
    bindOf.forEach((b, n) => { if (b.preload === 'timestamp' && b.pp !== 'end') values[pathOf(n)] = n.textContent; });
    keep?.(answered ? { values, page: cur } : null);
  }

  function refresh() {
    const memo = new Map();
    bindOf.forEach((b, n) => { if (b.calculate) n.textContent = str(b.calculate, n); });
    groups.forEach(g => { g.el.hidden = !relevantIn(g.node, memo); });
    controls.forEach(c => { c.wrap.hidden = !relevantIn(c.node, memo); if (c.rebuild && !c.wrap.hidden) c.rebuild(); });
    updateNav();
    updateNotes();
  }

  function submit() {
    let first = null;
    pages.forEach((p, i) => { if (p.hidden) return; const bad = check(p); if (bad && !first) first = { i, bad }; });
    if (first) { show(first.i); first.bad.wrap.scrollIntoView?.({ block: 'center' }); return; }
    const memo = new Map();
    bindOf.forEach((b, n) => {
      if (b.preload === 'timestamp' && b.pp === 'end') n.textContent = new Date().toISOString();
      if (!relevantIn(n, memo)) { n.textContent = ''; } // answers that no longer apply are not submitted
    });
    const instanceId = (nodeAt('/' + formId + '/meta/instanceID')?.textContent || 'uuid:' + uuid());
    const xmlOut = '<?xml version="1.0"?>\n' + new XMLSerializer().serializeToString(doc.documentElement);
    const answers = []; // every filled-in value in form order, keyed by its path, like a KoboToolbox submission
    (function walk(node, path) {
      for (const c of node.children) {
        const p = path ? path + '/' + c.localName : c.localName;
        if (c.children.length) walk(c, p); else { const v = c.textContent.trim(); if (v) answers.push([p, v]); }
      }
    })(doc.documentElement, '');
    const t = nzTime(new Date());
    document.dispatchEvent(new CustomEvent('xform-submit', {
      detail: { json: JSON.stringify({ form_id: formId, form_title: title, instance_id: instanceId, time_display: t.display, time_stamp: t.stamp, answers, xml: xmlOut }) },
    }));
    delete drafts[view?.name]; // the next form starts empty; the saved copy stays until Rust says this one is stored (form_saved)
    // Rust makes the PDF and sends everything in the background (its progress shows in the status line at the top): a fresh form is ready now
    restart();
    globalThis.scrollTo?.(0, 0);
  }
  next.onclick = () => {
    const v = visible(), pos = v.indexOf(cur), bad = check(pages[cur]);
    if (bad) { bad.wrap.scrollIntoView?.({ block: 'center' }); return; }
    if (pos < v.length - 1) { show(v[pos + 1]); remember(); } else submit();
  };
  back.onclick = () => { const v = visible(); show(v[v.indexOf(cur) - 1]); remember(); };

  const el = make('div', 'xform');
  nav.append(back, prog, next);
  el.append(make('p', 'ftitle', title), ...pages, nav);
  refresh();
  renderNotes(); // (shows the prompt until a job is chosen)
  if (warnings.size) {
    const d = make('details', 'qerr'); d.append(make('summary', '', 'Part of this form may not behave as designed'));
    warnings.forEach(w => d.append(make('p', 'hint', w)));
    el.insertBefore(d, pages[0]);
  }
  show(visible()[0] ?? 0);
  if (restored) {
    if (visible().includes(draft.page)) show(draft.page);
    const note = make('div', 'banner'), again = make('button', '', 'Start again');
    again.type = 'button';
    again.onclick = () => { keep?.(null); restart(); };
    note.append(make('span', '', 'Your unfinished answers were put back.'), again);
    el.insertBefore(note, el.children[1]);
  }
  return Object.defineProperty({ el, prefillJob, renderNotes }, 'dirty', { get: () => state.dirty });
}

/** An object URL for generated bytes (used to open the PDF that was just made). */
export function blob_url(bytes, mime) { return URL.createObjectURL(new Blob([bytes], { type: mime })); }

/** Milliseconds since 1970 -> "2026-12-10 08:15 NZDT" (used for email dates in the document viewer). */
