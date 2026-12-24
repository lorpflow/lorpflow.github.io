// The sheet editor opened by the button on the Schedule tab. It reads the live Google Sheet and writes VALUES ONLY
// (values:batchUpdate), so borders, background colours and formats are never touched. Online only, on purpose.
import { ServiceAccount, SheetsClient, sheetIdFromUrl, quoteSheet, a1 } from './sheets.js';

const $ = id => document.getElementById(id);
const FIELDS = 'sheets(merges,data(columnMetadata.pixelSize,rowData.values(formattedValue,userEnteredValue,effectiveValue,effectiveFormat(backgroundColor,numberFormat.type,textFormat(bold,foregroundColor)))))';
let api, id, tabs, tab, data, sel, clip, busy, undos = [];

const at = (d, r, c) => d.cells[r]?.[c] || {};
const val = v => Object.values(v.userEnteredValue || {})[0] ?? ''; // what is in a cell: used to notice changes, and to undo
const isFormula = v => v.userEnteredValue?.formulaValue !== undefined;
const kind = v => v.effectiveFormat?.numberFormat?.type || '';
const merged = (d, r, c) => d.merges.find(m => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2);
const covered = (d, r, c) => { const m = merged(d, r, c); return !!m && (m.r1 !== r || m.c1 !== c); };
const name = s => a1('', s.r1 + 1, s.c1 + 1, s.r2 + 1, s.c2 + 1);

async function load(t) {
  const res = await api.request('GET', `/spreadsheets/${encodeURIComponent(id)}`, { query: { ranges: quoteSheet(t.title), includeGridData: true, fields: FIELDS } });
  const s = res.sheets[0], g = s.data[0];
  return {
    cells: (g.rowData || []).map(r => r.values || []), widths: (g.columnMetadata || []).map(m => m.pixelSize),
    merges: (s.merges || []).map(m => ({ r1: m.startRowIndex || 0, c1: m.startColumnIndex || 0, r2: m.endRowIndex - 1, c2: m.endColumnIndex - 1 })),
  };
}

const rgb = c => `rgb(${['red', 'green', 'blue'].map(k => Math.round((c[k] || 0) * 255))})`;
function draw() {
  let lastR = 0, lastC = 0;
  data.cells.forEach((row, r) => row.forEach((v, c) => { if (v.formattedValue) { lastR = Math.max(lastR, r); lastC = Math.max(lastC, c); } }));
  for (const m of data.merges) { lastR = Math.max(lastR, m.r2); lastC = Math.max(lastC, m.c2); }
  const rows = Math.min(tab.rows, lastR + 10), cols = Math.min(tab.cols, lastC + 3);
  const table = document.createElement('table'), group = table.appendChild(document.createElement('colgroup'));
  let width = 0;
  for (let c = 0; c < cols; c++) { const w = data.widths[c] || 100; width += w; group.appendChild(document.createElement('col')).style.width = w + 'px'; }
  table.style.width = width + 'px';
  for (let r = 0; r < rows; r++) {
    const tr = table.insertRow();
    for (let c = 0; c < cols; c++) {
      if (covered(data, r, c)) continue;
      const td = tr.insertCell(), v = at(data, r, c), f = v.effectiveFormat || {}, m = merged(data, r, c);
      td.dataset.r = r; td.dataset.c = c;
      if (m) { td.rowSpan = Math.min(m.r2, rows - 1) - r + 1; td.colSpan = Math.min(m.c2, cols - 1) - c + 1; }
      td.textContent = v.formattedValue || '';
      if (f.backgroundColor) td.style.background = rgb(f.backgroundColor);
      if (f.textFormat?.foregroundColor) td.style.color = rgb(f.textFormat.foregroundColor);
      if (f.textFormat?.bold) td.style.fontWeight = '700';
    }
  }
  $('gs-grid').replaceChildren(table);
  paint();
}

function paint() {
  for (const td of $('gs-grid').querySelectorAll('td')) {
    const r = +td.dataset.r, c = +td.dataset.c;
    td.classList.toggle('sel', !!sel && r >= sel.r1 && r <= sel.r2 && c >= sel.c1 && c <= sel.c2);
  }
}
/** The box between two cells, grown until no merged cell is cut in half. */
function select(a, b) {
  const s = { r1: Math.min(a.r, b.r), c1: Math.min(a.c, b.c), r2: Math.max(a.r, b.r), c2: Math.max(a.c, b.c) };
  for (let grown = true; grown;) {
    grown = false;
    for (const m of data.merges) {
      if (m.r2 < s.r1 || m.r1 > s.r2 || m.c2 < s.c1 || m.c1 > s.c2) continue;
      for (const [k, f] of [['r1', Math.min], ['c1', Math.min], ['r2', Math.max], ['c2', Math.max]]) { const n = f(s[k], m[k]); if (n !== s[k]) { s[k] = n; grown = true; } }
    }
  }
  sel = s; paint();
}

function bar(text, ...buttons) {
  const p = document.createElement('p'); p.textContent = text;
  $('gs-bar').replaceChildren(p, ...buttons.map(([label, fn]) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.onclick = fn; return b; }));
}
function idle(note) { sel = clip = null; paint(); bar(note || 'Tap a cell to type. Hold, then drag, to select.'); }
function selected() { bar(name(sel), ['Copy', () => take(false)], ['Move', () => take(true)], ['Cancel', () => idle()]); }

/** Runs one read or write at a time and shows what went wrong. */
async function run(label, job) {
  if (busy) return;
  busy = true; bar(label); undoState();
  try { await job(); } catch (e) { idle(e.message || 'That did not work.'); } finally { busy = false; undoState(); }
}
const undoState = () => { const b = $('gs-undo'); if (b) b.disabled = busy || !undos.length; };
const open = t => run('Loading…', async () => { tab = t; sel = null; $('gs-grid').replaceChildren(); data = await load(t); draw(); if (clip) pasteBar(); else idle(); });

const save = (changes, done, undoing) => run(undoing ? 'Undoing…' : 'Saving…', async () => {
  const fresh = new Map();
  for (const x of changes) {
    if (!fresh.has(x.t)) fresh.set(x.t, await load(x.t));
    if (val(at(fresh.get(x.t), x.r, x.c)) !== x.before) {
      if (undoing) undos.pop(); // it can't be undone safely any more
      data = await load(tab); draw();
      return idle(undoing ? 'Someone else has changed those cells since, so that step was not undone.' : 'Someone else changed those cells, so nothing was saved. Check and try again.');
    }
  }
  await api.writeMany(id, changes.map(x => ({ range: a1(x.t.title, x.r + 1, x.c + 1), rows: [[x.value]] })));
  if (undoing) undos.pop(); else undos.push(changes);
  clip = null; data = await load(tab); draw(); idle(done);
});

/** Puts back what the last save replaced (a move comes back in one go), unless someone else has changed it since. */
function undo() {
  const last = undos.at(-1);
  if (!last || busy) return;
  if (!last.some(x => x.t === tab)) { tab = last[0].t; $('gs-tab').value = tabs.indexOf(tab); } // show where it happens
  sel = clip = null;
  save(last.map(x => ({ t: x.t, r: x.r, c: x.c, value: x.before, before: x.value })), 'Undone.', true);
}

function edit(r, c) {
  const v = at(data, r, c);
  select({ r, c }, { r, c });
  if (isFormula(v)) return bar(`${name(sel)} holds a formula, so it can't be typed over here.`, ['Close', () => idle()]);
  const u = v.userEnteredValue || {}, old = u.stringValue ?? v.formattedValue ?? '';
  const box = document.createElement('textarea'); box.value = old; box.rows = 2; box.setAttribute('aria-label', 'Cell text');
  bar(name(sel), ['Save', () => {
    const text = box.value;
    if (text === old) return idle();
    const value = /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(text) ? Number(text) : text;
    save([{ t: tab, r, c, value, before: val(v) }], 'Saved.');
  }], ['Cancel', () => idle()]);
  $('gs-bar').insertBefore(box, $('gs-bar').children[1]);
  box.focus();
}

function take(move) {
  const items = [];
  for (let r = sel.r1; r <= sel.r2; r++) for (let c = sel.c1; c <= sel.c2; c++) if (!covered(data, r, c)) items.push({ r, c, v: at(data, r, c) });
  if (move && items.some(i => isFormula(i.v))) return bar('That range has formulas, which moving would destroy. Use Copy to copy their results.', ['Copy', () => take(false)], ['Cancel', () => idle()]);
  clip = { t: tab, move, items, at: { ...sel } };
  pasteBar();
}
const pasteBar = () => bar(`${clip.move ? 'Moving' : 'Copying'} ${name(clip.at)}. Tap where its top left cell should go.`, ['Cancel', () => idle()]);

/** What to write for a copied cell. A number or date keeps its raw value only where the target shows that kind; otherwise it goes as shown. */
function valueFor(src, dst) {
  let u = src.userEnteredValue;
  if (u?.formulaValue !== undefined) u = src.effectiveValue;
  if (!u) return '';
  if (u.errorValue || (u.numberValue !== undefined && kind(src) !== kind(dst))) return src.formattedValue || '';
  return u.stringValue ?? u.numberValue ?? u.boolValue;
}

function paste(r, c) {
  const from = clip.at;
  if (r + from.r2 - from.r1 >= tab.rows || c + from.c2 - from.c1 >= tab.cols) return idle('It does not fit there.');
  const changes = new Map(), sources = new Set();
  const set = (t, row, col, value, before) => changes.set(`${t.id},${row},${col}`, { t, r: row, c: col, value, before });
  if (clip.move) for (const i of clip.items) { sources.add(`${clip.t.id},${i.r},${i.c}`); set(clip.t, i.r, i.c, '', val(i.v)); }
  let over = 0;
  for (const i of clip.items) {
    const row = r + i.r - from.r1, col = c + i.c - from.c1, dst = at(data, row, col), value = valueFor(i.v, dst);
    if (covered(data, row, col)) { if (value === '') continue; return idle('A merged cell is in the way there.'); }
    if (isFormula(dst)) return idle('There is a formula there, so nothing was changed.');
    if (dst.formattedValue && !sources.has(`${tab.id},${row},${col}`)) over++;
    set(tab, row, col, value, val(dst));
  }
  if (over && !confirm(`Replace the contents of ${over} cell${over > 1 ? 's' : ''}?`)) return;
  const list = [...changes.values()].filter(x => !(x.value === '' && x.before === ''));
  if (!list.length) return idle();
  save(list, clip.move ? 'Moved.' : 'Copied.');
}

/** Tap = type (or paste); hold then drag = select; an ordinary drag scrolls. */
function gestures(grid) {
  let start = null, timer = 0, dragging = false;
  const cellOf = el => { const td = el?.closest?.('#gs-grid td'); return td && { r: +td.dataset.r, c: +td.dataset.c }; };
  const stop = () => { clearTimeout(timer); start = null; dragging = false; };
  grid.addEventListener('pointerdown', e => {
    stop();
    const cell = cellOf(e.target);
    if (!cell || busy || !e.isPrimary) return;
    start = { ...cell, x: e.clientX, y: e.clientY, moved: false };
    timer = setTimeout(() => { if (clip) return; dragging = true; grid.setPointerCapture?.(e.pointerId); select(start, start); navigator.vibrate?.(20); }, 450);
  });
  grid.addEventListener('pointermove', e => {
    if (!start) return;
    if (!dragging) { if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) { start.moved = true; clearTimeout(timer); } return; }
    const box = grid.getBoundingClientRect(), edge = (p, lo, hi) => (p < lo + 40 ? -14 : p > hi - 40 ? 14 : 0);
    grid.scrollBy(edge(e.clientX, box.left, box.right), edge(e.clientY, box.top, box.bottom));
    const cell = cellOf(document.elementFromPoint(e.clientX, e.clientY));
    if (cell) select(start, cell);
  });
  grid.addEventListener('pointerup', () => {
    if (dragging) selected(); else if (start && !start.moved) { if (clip) paste(start.r, start.c); else edit(start.r, start.c); }
    stop();
  });
  grid.addEventListener('pointercancel', stop);
  grid.addEventListener('touchmove', e => { if (dragging) e.preventDefault(); }, { passive: false });
  grid.addEventListener('contextmenu', e => e.preventDefault());
}

/** `text`: the unscrambled sheets.dat, {"sheet": address or id, "key": the service account's key}. */
export async function sheet_edit(text) {
  const root = $('gsedit');
  root.innerHTML = '<div class="gs-head"><select id="gs-tab" aria-label="Sheet tab"></select><button type="button" id="gs-undo" disabled>Undo</button><button type="button" id="gs-reload">Reload</button><button type="button" id="gsedit-close">Done</button></div><div id="gs-grid"></div><div id="gs-bar" aria-live="polite"></div>';
  root.hidden = false; busy = false; sel = clip = tabs = null; undos = [];
  $('gsedit-close').onclick = () => { root.hidden = true; root.replaceChildren(); };
  $('gs-undo').onclick = undo;
  gestures($('gs-grid'));
  await run('Connecting…', async () => {
    const { sheet, key } = JSON.parse(text);
    api = new SheetsClient({ tokens: new ServiceAccount(key) }); id = sheetIdFromUrl(sheet);
    tabs = (await api.meta(id)).sheets;
  });
  if (!tabs || !$('gs-tab')) return;
  const pick = $('gs-tab');
  pick.replaceChildren(...tabs.map((t, i) => new Option(t.title, i)));
  // start on the tab for the week showing on the Schedule: the same name, or else the same week number
  const label = document.querySelector('.sched-tab[aria-selected=true]')?.firstChild?.textContent.trim() || '';
  const number = t => Number(/week\s*(\d+)/i.exec(t)?.[1]) || 0, plain = t => t.replace(/\s+/g, '').toLowerCase();
  const week = number(label) || Number(document.querySelector('#sched-view [data-week]')?.dataset.week) || 0;
  let match = tabs.findIndex(t => plain(t.title) === plain(label));
  if (match < 0 && week) match = tabs.findIndex(t => number(t.title) === week);
  pick.value = Math.max(0, match);
  pick.onchange = () => { if (busy) pick.value = tabs.indexOf(tab); else open(tabs[pick.value]); };
  $('gs-reload').onclick = () => open(tab);
  await open(tabs[pick.value]);
  if (match < 0 && label) idle(`No sheet tab matches “${label}”, so this is the first one.`);
}
