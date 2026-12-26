// The sheet editor opened by the button on the Schedule tab. It reads the live Google Sheet and writes VALUES ONLY
// (values:batchUpdate), so borders, background colours and formats are never touched. Online only, on purpose.
import { ServiceAccount, SheetsClient, sheetIdFromUrl, quoteSheet, a1 } from './sheets.js';

const $ = id => document.getElementById(id);
const FIELDS = 'sheets(properties.gridProperties.hideGridlines,merges,data(columnMetadata(pixelSize,hiddenByUser,hiddenByFilter),rowMetadata(pixelSize,hiddenByUser,hiddenByFilter),'
  + 'rowData.values(formattedValue,userEnteredValue,effectiveValue,textFormatRuns,effectiveFormat(backgroundColor,borders,numberFormat.type,horizontalAlignment,verticalAlignment,wrapStrategy,textFormat))))';
let api, id, tabs, tab, data, sel, clip, busy, undos = [];
let pending = null, ghosts = []; // pending: says whether something would be lost by leaving. ghosts: cells showing a preview
const cellAt = (r, c) => $('gs-grid').querySelector(`td[data-r="${r}"][data-c="${c}"]`);
const keep = () => !pending?.() || confirm('You have a change that isn’t saved. Discard it?');
function ghost(td, text) {
  const span = td.querySelector('span');
  ghosts.push([td, span, [...span.childNodes]]);
  span.textContent = text; td.classList.add('pending');
}
function unghost() {
  for (const [td, span, nodes] of ghosts.reverse()) { span.replaceChildren(...nodes); td.classList.remove('pending'); }
  ghosts = [];
}

const at = (d, r, c) => d.cells[r]?.[c] || {};
const val = v => Object.values(v.userEnteredValue || {})[0] ?? ''; // what is in a cell: used to notice changes, and to undo
const isFormula = v => v.userEnteredValue?.formulaValue !== undefined;
const kind = v => v.effectiveFormat?.numberFormat?.type || '';
const merged = (d, r, c) => d.merges.find(m => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2);
const covered = (d, r, c) => { const m = merged(d, r, c); return !!m && (m.r1 !== r || m.c1 !== c); };
const name = s => a1('', s.r1 + 1, s.c1 + 1, s.r2 + 1, s.c2 + 1);

/** What to write for text typed into cell `v`: { value }, or { value, warn } when saving it would change what kind of thing the cell holds. */
export function _typed(text, v) {
  const type = kind(v), u = v.userEnteredValue || {}, t = text.trim();
  if (t === '') return { value: text };
  const plain = /^-?(0|[1-9]\d{0,14})(\.\d+)?$/;
  if (/^(DATE|TIME|DATE_TIME)$/.test(type) && u.stringValue === undefined) return { value: text, warn: 'This cell is for a date or time. What you typed would be saved as plain text.' };
  if (u.numberValue === undefined) return { value: plain.test(text) ? Number(text) : text };
  if (type === 'PERCENT') {
    const n = t.endsWith('%') ? t.slice(0, -1).trim() : '';
    if (plain.test(n)) return { value: Number(n) / 100 };
    if (plain.test(t)) return { value: Number(t), warn: `This cell shows percentages, so ${t} would show as ${Number(t) * 100}%. Type ${t}% if you meant that.` };
  } else {
    const n = t.replace(/^(-?)\s*\$\s*/, '$1');
    if (plain.test(n)) return { value: Number(n) };
    if (/^-?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(n)) return { value: Number(n.replace(/,/g, '')) };
  }
  return { value: text, warn: 'This cell holds a number. What you typed would be saved as plain text, and formulas using it may stop working.' };
}

async function load(t) {
  const res = await api.request('GET', `/spreadsheets/${encodeURIComponent(id)}`, { query: { ranges: quoteSheet(t.title), includeGridData: true, fields: FIELDS } });
  const s = res.sheets[0], g = s.data[0];
  return {
    cells: (g.rowData || []).map(r => r.values || []), colMeta: g.columnMetadata || [], rowMeta: g.rowMetadata || [],
    noGrid: s.properties?.gridProperties?.hideGridlines,
    merges: (s.merges || []).map(m => ({ r1: m.startRowIndex || 0, c1: m.startColumnIndex || 0, r2: m.endRowIndex - 1, c2: m.endColumnIndex - 1 })),
  };
}

const rgb = c => `rgb(${['red', 'green', 'blue'].map(k => Math.round((c[k] || 0) * 255))})`;
const LINES = { DOTTED: '1px dotted', DASHED: '1px dashed', SOLID: '1px solid', SOLID_MEDIUM: '2px solid', SOLID_THICK: '3px solid', DOUBLE: '3px double' };
const fill = v => { const c = v.effectiveFormat?.backgroundColor, x = c ? rgb(c) : ''; return x === 'rgb(255,255,255)' ? '' : x; };
const line = (v, side) => { const b = v.effectiveFormat?.borders?.[side]; return LINES[b?.style] ? `${LINES[b.style]} ${rgb(b.color || {})}` : ''; };
function look(el, t = {}) {
  if ('bold' in t) el.style.fontWeight = t.bold ? '700' : '400';
  if ('italic' in t) el.style.fontStyle = t.italic ? 'italic' : 'normal';
  el.style.textDecoration = [t.underline && 'underline', t.strikethrough && 'line-through'].filter(Boolean).join(' ');
  if (t.fontFamily) el.style.fontFamily = `"${t.fontFamily}", Arial, sans-serif`;
  if (t.fontSize) el.style.fontSize = t.fontSize + 'pt';
  if (t.foregroundColor) el.style.color = rgb(t.foregroundColor);
}

/** Draws the tab as the Sheets website does: its sizes, hidden rows and columns, borders, fills and text styles. Display only. */
function draw() {
  const size = (meta, i, usual) => (meta[i]?.hiddenByUser || meta[i]?.hiddenByFilter ? 0 : meta[i]?.pixelSize || usual);
  const wide = c => size(data.colMeta, c, 100), high = r => size(data.rowMeta, r, 21);
  const visible = (from, to, of) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i).filter(i => of(i));
  let lastR = 0, lastC = 0;
  data.cells.forEach((row, r) => row.forEach((v, c) => { if (v.formattedValue || fill(v) || v.effectiveFormat?.borders) { lastR = Math.max(lastR, r); lastC = Math.max(lastC, c); } }));
  for (const m of data.merges) { lastR = Math.max(lastR, m.r2); lastC = Math.max(lastC, m.c2); }
  const rows = Math.min(tab.rows, lastR + 5), cols = Math.min(tab.cols, lastC + 3);
  const table = document.createElement('table'), group = table.appendChild(document.createElement('colgroup'));
  let width = 0;
  for (const c of visible(0, cols - 1, wide)) { width += wide(c); group.appendChild(document.createElement('col')).style.width = wide(c) + 'px'; }
  table.style.width = width + 'px';
  for (const r of visible(0, rows - 1, high)) {
    const tr = table.insertRow();
    tr.style.height = high(r) + 'px';
    for (const c of visible(0, cols - 1, wide)) {
      const m = merged(data, r, c), { r1, c1, r2, c2 } = m || { r1: r, c1: c, r2: r, c2: c };
      const down = visible(r1, Math.min(r2, rows - 1), high), across = visible(c1, Math.min(c2, cols - 1), wide);
      if (down[0] !== r || across[0] !== c) continue; // a merged cell is drawn once
      const td = tr.insertCell(), v = at(data, r1, c1), f = v.effectiveFormat || {};
      td.dataset.r = r1; td.dataset.c = c1; td.rowSpan = down.length; td.colSpan = across.length;
      const w = across.reduce((n, i) => n + wide(i), 0), h = down.reduce((n, i) => n + high(i), 0);
      td.style.background = fill(v) || '#fff';
      for (const [side, own, next, facing] of [['top', v, at(data, r1 - 1, c1), 'bottom'], ['bottom', at(data, r2, c1), at(data, r2 + 1, c1), 'top'], ['left', v, at(data, r1, c1 - 1), 'right'], ['right', at(data, r1, c2), at(data, r1, c2 + 1), 'left']]) {
        // a filled cell covers the gridline, as on the website
        td.style.setProperty('border-' + side, line(own, side) || line(next, facing) || `1px solid ${fill(v) || fill(next) || (data.noGrid ? '#fff' : '#e2e3e3')}`);
      }
      const box = td.appendChild(document.createElement('div')), text = box.appendChild(document.createElement('span'));
      const shown = v.formattedValue || '', value = v.effectiveValue || {}, runs = v.textFormatRuns;
      if (!runs) text.textContent = shown;
      else [{}, ...runs].forEach((run, i, all) => {
        const part = text.appendChild(document.createElement('span'));
        part.textContent = shown.slice(run.startIndex || 0, all[i + 1] ? all[i + 1].startIndex || 0 : shown.length);
        look(part, run.format);
      });
      const align = f.horizontalAlignment || (value.numberValue !== undefined ? 'RIGHT' : value.boolValue !== undefined ? 'CENTER' : 'LEFT');
      box.className = 'gs-c';
      Object.assign(box.style, { height: h - 1 + 'px', textAlign: align.toLowerCase(), whiteSpace: f.wrapStrategy === 'WRAP' ? 'pre-wrap' : 'pre',
        justifyContent: { TOP: 'flex-start', MIDDLE: 'center' }[f.verticalAlignment] || 'flex-end' });
      look(box, f.textFormat);
      // long text runs on into empty neighbours
      if (!m && value.stringValue && f.wrapStrategy !== 'WRAP' && f.wrapStrategy !== 'CLIP') {
        const room = step => { let n = 0; for (let i = c + step; i >= 0 && i < cols && !at(data, r, i).formattedValue && !merged(data, r, i); i += step) n += wide(i); return n; };
        let left = align === 'LEFT' ? 0 : room(-1), right = align === 'RIGHT' ? 0 : room(1);
        if (align === 'CENTER') left = right = Math.min(left, right);
        Object.assign(box.style, { width: w + left + right + 'px', marginLeft: -left + 'px' });
      }
    }
  }
  $('gs-grid').replaceChildren(table);
  paint();
}

/** As in Excel and Sheets: an outline round the range with a dot at its top left, the range tinted except that first cell. */
function paint() {
  const grid = $('gs-grid');
  grid.querySelectorAll('.gs-box').forEach(e => e.remove());
  grid.querySelectorAll('td.sel').forEach(td => td.classList.remove('sel'));
  const frame = (box, kind) => {
    const tds = box ? [...grid.querySelectorAll('td')].filter(td => +td.dataset.r >= box.r1 && +td.dataset.r <= box.r2 && +td.dataset.c >= box.c1 && +td.dataset.c <= box.c2) : [];
    if (!tds.length) return;
    const o = grid.getBoundingClientRect(), rects = tds.map(td => td.getBoundingClientRect()), edge = (f, k) => f(...rects.map(x => x[k]));
    const left = edge(Math.min, 'left'), top = edge(Math.min, 'top');
    const mark = grid.appendChild(document.createElement('i'));
    mark.className = 'gs-box ' + kind;
    Object.assign(mark.style, { left: left - o.left + grid.scrollLeft + 'px', top: top - o.top + grid.scrollTop + 'px', width: edge(Math.max, 'right') - left + 'px', height: edge(Math.max, 'bottom') - top + 'px' });
    if (kind === 'to') tds.slice(1).forEach(td => td.classList.add('sel'));
  };
  if (clip && clip.t === tab) frame(clip.at, 'from');
  frame(sel, 'to');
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
function idle(note) { unghost(); pending = null; sel = clip = null; paint(); bar(note || 'Tap a cell to type. Hold, then drag, to select.'); }
function selected() { bar(name(sel), ['Copy', () => take(false)], ['Move', () => take(true)], ['Cancel', () => idle()]); }

/** Runs one read or write at a time and shows what went wrong. */
async function run(label, job) {
  if (busy) return;
  busy = true; bar(label); undoState();
  try { await job(); } catch (e) { idle(e.message || 'That did not work.'); } finally { busy = false; undoState(); }
}
const undoState = () => { const b = $('gs-undo'); if (b) b.disabled = busy || !undos.length; };
const open = t => run('Loading…', async () => { tab = t; sel = pending = null; ghosts = []; $('gs-grid').replaceChildren(); data = await load(t); draw(); if (clip) pasteBar(); else idle(); });

const save = (changes, done, undoing) => run(undoing ? 'Undoing…' : 'Saving…', async () => {
  pending = () => true; // until it is written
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
  if (!last || busy || !keep()) return;
  unghost(); pending = null;
  if (!last.some(x => x.t === tab)) { tab = last[0].t; $('gs-tab').value = tabs.indexOf(tab); } // show where it happens
  sel = clip = null;
  save(last.map(x => ({ t: x.t, r: x.r, c: x.c, value: x.before, before: x.value })), 'Undone.', true);
}

function edit(r, c) {
  if (!keep()) return;
  unghost(); pending = null;
  const v = at(data, r, c);
  select({ r, c }, { r, c });
  if (isFormula(v)) return bar(`${name(sel)} holds a formula, so it can't be typed over here.`, ['Close', () => idle()]);
  const u = v.userEnteredValue || {}, old = u.stringValue ?? v.formattedValue ?? '';
  const box = document.createElement('textarea'); box.value = old; box.rows = 2; box.setAttribute('aria-label', 'Cell text');
  bar(name(sel), ['Save', () => {
    const text = box.value;
    if (text === old) return idle();
    const { value, warn } = _typed(text, v), write = () => save([{ t: tab, r, c, value, before: val(v) }], 'Saved.');
    if (warn) bar(warn, ['Save anyway', write], ['Cancel', () => idle()]); else write();
  }], ['Cancel', () => idle()]);
  $('gs-bar').insertBefore(box, $('gs-bar').children[1]);
  const td = cellAt(r, c);
  pending = () => box.value !== old;
  box.oninput = () => { unghost(); if (td && box.value !== old) ghost(td, box.value); }; // shows in the sheet as you type
  box.focus();
}

function take(move) {
  const items = [];
  for (let r = sel.r1; r <= sel.r2; r++) for (let c = sel.c1; c <= sel.c2; c++) if (!covered(data, r, c)) items.push({ r, c, v: at(data, r, c) });
  if (move && items.some(i => isFormula(i.v))) return bar('That range has formulas, which moving would destroy. Use Copy to copy their results.', ['Copy', () => take(false)], ['Cancel', () => idle()]);
  clip = { t: tab, move, items, at: { ...sel } };
  sel = null; paint();
  pasteBar();
}
function pasteBar(note) {
  bar(note || `${clip.move ? 'Moving' : 'Copying'} ${name(clip.at)}. Tap where its top left cell should go, or hold and drag to try places.`, ['Cancel', () => idle()]);
}

/** What to write for a copied cell. A number or date keeps its raw value only where the target shows that kind; otherwise it goes as shown. */
function valueFor(src, dst) {
  let u = src.userEnteredValue;
  if (u?.formulaValue !== undefined) u = src.effectiveValue;
  if (!u) return '';
  if (u.errorValue || (u.numberValue !== undefined && kind(src) !== kind(dst))) return src.formattedValue || '';
  return u.stringValue ?? u.numberValue ?? u.boolValue;
}

/** Shows the copy or move in place, top left cell at (r, c). Nothing is written until Confirm. */
function paste(r, c) {
  const from = clip.at, tall = from.r2 - from.r1, across = from.c2 - from.c1;
  unghost(); pending = sel = null;
  const retry = why => { paint(); pasteBar(why + ' Tap somewhere else.'); };
  if (r + tall >= tab.rows || c + across >= tab.cols) return retry('It does not fit there.');
  const changes = new Map(), sources = new Set();
  const set = (t, row, col, value, before, shown) => changes.set(`${t.id},${row},${col}`, { t, r: row, c: col, value, before, shown });
  if (clip.move) for (const i of clip.items) { sources.add(`${clip.t.id},${i.r},${i.c}`); set(clip.t, i.r, i.c, '', val(i.v), ''); }
  let over = 0;
  for (const i of clip.items) {
    const row = r + i.r - from.r1, col = c + i.c - from.c1, dst = at(data, row, col), value = valueFor(i.v, dst);
    if (covered(data, row, col)) { if (value === '') continue; return retry('A merged cell is in the way there.'); }
    if (isFormula(dst)) return retry('There is a formula there.');
    if (dst.formattedValue && !sources.has(`${tab.id},${row},${col}`)) over++;
    set(tab, row, col, value, val(dst), value === '' ? '' : i.v.formattedValue || '');
  }
  const list = [...changes.values()].filter(x => !(x.value === '' && x.before === ''));
  if (!list.length) return retry('Nothing would change there.');
  sel = { r1: r, c1: c, r2: r + tall, c2: c + across };
  for (const x of list) { const td = x.t === tab && cellAt(x.r, x.c); if (td) ghost(td, x.shown); }
  pending = () => true;
  paint();
  bar(`${clip.move ? 'Move' : 'Copy'} ${name(clip.at)} to ${name(sel)}?${over ? ` This replaces ${over} cell${over > 1 ? 's' : ''}.` : ''}`,
    ['Confirm', () => save(list, clip.move ? 'Moved.' : 'Copied.')], ['Cancel', () => idle()]);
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
    timer = setTimeout(() => {
      if (!clip && pending?.()) return; // finish or cancel the typing first
      dragging = true; grid.setPointerCapture?.(e.pointerId); navigator.vibrate?.(20);
      if (clip) paste(start.r, start.c); else { unghost(); pending = null; select(start, start); }
    }, 450);
  });
  grid.addEventListener('pointermove', e => {
    if (!start) return;
    if (!dragging) { if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) { start.moved = true; clearTimeout(timer); } return; }
    const box = grid.getBoundingClientRect(), edge = (p, lo, hi) => (p < lo + 40 ? -14 : p > hi - 40 ? 14 : 0);
    grid.scrollBy(edge(e.clientX, box.left, box.right), edge(e.clientY, box.top, box.bottom));
    const cell = cellOf(document.elementFromPoint(e.clientX, e.clientY));
    if (!cell) return;
    if (!clip) select(start, cell);
    else if (cell.r !== start.at?.r || cell.c !== start.at?.c) { start.at = cell; paste(cell.r, cell.c); }
  });
  grid.addEventListener('pointerup', () => {
    if (dragging) { if (!clip) selected(); } else if (start && !start.moved) { if (clip) paste(start.r, start.c); else edit(start.r, start.c); }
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
  root.hidden = false; busy = false; sel = clip = tabs = pending = null; undos = []; ghosts = [];
  $('gsedit-close').onclick = () => { if (!keep()) return; pending = null; root.hidden = true; root.replaceChildren(); }; // the phone's Back button presses this too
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
  pick.onchange = () => { if (busy || !keep()) pick.value = tabs.indexOf(tab); else open(tabs[pick.value]); };
  $('gs-reload').onclick = () => { if (keep()) open(tab); };
  await open(tabs[pick.value]);
  if (match < 0 && label) idle(`No sheet tab matches “${label}”, so this is the first one.`);
}
