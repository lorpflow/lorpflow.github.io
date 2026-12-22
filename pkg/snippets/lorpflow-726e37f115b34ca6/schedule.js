// Schedule tab. The schedule is a generated HTML file ("schedule.html") in the LORPflow folder in Dropbox: one table per week, with the
// job numbers as buttons. We do NOT run that file (its script, its tabs): we read its tables, clean them (see `clean`), and show them with the
// app's own week tabs. What we copy from the file's own behaviour: the current week comes first (from 4pm it is already tomorrow, and a weekend, Friday evening included, counts as the coming Monday), then later
// weeks, undated ones, then past ones. All the weeks are tabs along the top. The zoom is fixed: the sheet is scaled so that it fits the screen
// from top to bottom (the width does not matter: it scrolls sideways), with today's day scrolled to the left edge (Monday in any other week).
// Tapping a job number fires 'job-open' on window; map.js answers by opening the info panel for that job.
//
// Job files: once machine.json exists and the machines have been scanned (mjf.js), a job button turns light green if the job is on a machine (otherwise it keeps the usual orange), with small text
// under the number: "On R2D2", "Locked on R2D2" (open there), "Locked on R2D2 · On C3PO" when several machines have it. Before that the buttons keep their old look.
//
// Dev/testing: add ?asof=2026-12-16 to the page address to pretend today is that date.

import { mjf_ready, mjf_status } from './mjf.js';

const $ = id => document.getElementById(id);
const PAD = 12; // the sheet's padding in px (same as the file's own style)

let shownMonday = '';            // the Monday of the week on show (to keep it when a new version of the file arrives)
let weeks = [];                 // [{ label, sub, monday, sheet: Element }] in the file's order
let order = [];                 // indexes into weeks, in display order
let current = 0;                // index into weeks
let footerText = '', loaded = '', sortedOn = '', thisMonday = '', today = 0, laidOut = '', asOf = null;

// ---------- which file, and what is in it ----------

/** Which synced file is the schedule: `schedule.html` (or `schedule.htm`), any capitals; .html wins if both are there. */
export function _pickSchedule(names) {
  const c = names.filter(n => /^schedule\.html?$/i.test(n));
  c.sort((a, b) => (/\.html$/i.test(a) ? 0 : 1) - (/\.html$/i.test(b) ? 0 : 1) || a.localeCompare(b));
  return c[0] || null;
}

const TAGS = new Set(['DIV', 'TABLE', 'COLGROUP', 'COL', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'TD', 'TH', 'BUTTON', 'UL', 'LI', 'I', 'B', 'STRONG', 'EM', 'U', 'S', 'SPAN', 'BR', 'P']);
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'SVG', 'MATH', 'TEMPLATE', 'IMG', 'VIDEO', 'AUDIO', 'FORM', 'INPUT', 'TEXTAREA', 'SELECT', 'BASE', 'NOSCRIPT']);
const JOB_ATTRS = ['data-job', 'data-raw', 'data-date', 'data-week', 'data-cell', 'data-location', 'data-task', 'data-struck'];
const safeStyle = v => (/url\s*\(|image-set\s*\(|expression|@import|javascript:|behavior|-moz-binding|\\/i.test(v) ? '' : v);

/** Copies the allowed part of a node tree: known table/text tags only, a few attributes, no scripts, no event handlers, no links, nothing that loads from the network. */
export function _clean(node, doc = document) {
  const out = doc.createDocumentFragment();
  for (const n of node.childNodes) {
    if (n.nodeType === 3) { out.append(doc.createTextNode(n.nodeValue)); continue; }
    if (n.nodeType !== 1 || DROP.has(n.tagName)) continue;
    if (!TAGS.has(n.tagName)) { out.append(_clean(n, doc)); continue; } // unknown wrapper: keep what is inside it
    const e = doc.createElement(n.tagName.toLowerCase());
    const st = n.getAttribute('style'); if (st && safeStyle(st)) e.setAttribute('style', st);
    for (const a of ['colspan', 'rowspan']) if (/^\d{1,3}$/.test(n.getAttribute(a) || '')) e.setAttribute(a, n.getAttribute(a));
    if (n.tagName === 'TABLE' && /^[\d:,]+$/.test(n.getAttribute('data-days') || '')) e.setAttribute('data-days', n.getAttribute('data-days'));
    if (n.tagName === 'BUTTON') {
      e.setAttribute('type', 'button');
      if (n.classList.contains('job')) { e.className = 'job'; for (const a of JOB_ATTRS) if (n.hasAttribute(a)) e.setAttribute(a, n.getAttribute(a)); }
    }
    e.append(_clean(n, doc));
    out.append(e);
  }
  return out;
}

/** Reads the schedule file: its weeks (tab label, date, Monday, cleaned sheet) and its "exported on" footer. Nothing in it is executed. */
export function _parse(text, doc = document) {
  const d = new DOMParser().parseFromString(text, 'text/html');
  const tabs = [...d.querySelectorAll('[role=tab]')].filter(t => t.id !== 'zoom');
  const panels = [...d.querySelectorAll('[role=tabpanel]')];
  const out = [];
  panels.forEach((p, i) => {
    const t = tabs[i], sheet = p.querySelector('.sheet') || p;
    const wrap = doc.createElement('div'); wrap.className = 'sheet';
    wrap.append(_clean(sheet.classList.contains('sheet') ? sheet : p, doc));
    out.push({
      label: t ? ([...t.childNodes].find(n => n.nodeType === 3)?.nodeValue || '').trim() || `Week ${i + 1}` : `Week ${i + 1}`,
      sub: t?.querySelector('span')?.textContent.trim() || '',
      monday: /^\d{4}-\d\d-\d\d$/.test(t?.dataset.monday || '') ? t.dataset.monday : '',
      sheet: wrap,
    });
  });
  return { weeks: out, footer: (d.querySelector('footer')?.textContent || '').trim() };
}

// ---------- which week first, which day ----------
export const _SWITCH_HOUR = 16; // from 4pm it is already tomorrow (the schedule file's own rule: SWITCH_HOUR in its script)
/** The day shown, as day number (0 = Monday) and the Monday of its week: from 4pm it is already tomorrow, and a weekend (so Friday evening too) counts as the coming Monday. */
export function _weekInfo(date, switchHour = _SWITCH_HOUR) {
  const d = new Date(date.getTime());
  if (d.getHours() >= switchHour) d.setDate(d.getDate() + 1);
  d.setDate(d.getDate() + (d.getDay() === 6 ? 2 : d.getDay() === 0 ? 1 : 0));
  const day = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - day);
  return { today: day, monday: [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-') };
}
/** Sort key: current and later weeks (soonest first), then undated, then past weeks. */
export const _rank = (monday, thisMon) => (!monday ? '1' : monday >= thisMon ? '0' + monday : '2' + monday);
export function _order(list, thisMon) {
  return list.map((w, i) => i).sort((a, b) => _rank(list[a].monday, thisMon).localeCompare(_rank(list[b].monday, thisMon)));
}

function now() { return asOf ? new Date(asOf.includes('T') ? asOf : asOf + 'T12:00') : new Date(); }

/** Works out which day is shown (see `_weekInfo`) and the tab order. True when the day has moved on since the last time (4pm, midnight, a new week). */
function resort(force) {
  const w = _weekInfo(now()), key = w.monday + ':' + w.today;
  if (!force && key === sortedOn) return false;
  const moved = sortedOn !== '' && key !== sortedOn;
  sortedOn = key; today = w.today; thisMonday = w.monday;
  order = _order(weeks, thisMonday);
  return moved;
}

/** The day moved on: show the week that is now first, at its Monday or today (as the schedule file does), not the week that was open. */
function moveOn() {
  if (!weeks.length || !resort(false)) return;
  current = order[0]; drawTabs(); show(current);
}

// ---------- drawing ----------
function drawTabs() {
  const box = $('sched-tabs');
  box.replaceChildren(...order.map(i => {
    const w = weeks[i], b = document.createElement('button');
    b.type = 'button'; b.className = 'sched-tab' + (_rank(w.monday, thisMonday)[0] === '2' ? ' past' : '');
    b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(i === current)); b.dataset.i = String(i);
    const a = document.createElement('span'); a.textContent = w.label;
    const s = document.createElement('small'); s.textContent = w.sub;
    b.append(a, s);
    b.onclick = () => show(i);
    return b;
  }));
}

/** The machine text under each job number of a sheet (or taken away again). */
export function _decorate(sheet, ready = mjf_ready(), status = mjf_status) {
  sheet.classList.toggle('has-mjf', ready);
  for (const b of sheet.querySelectorAll('button.job')) {
    b.querySelector('small.mjf')?.remove();
    b.classList.remove('onm', 'lockedm');
    if (!ready) continue;
    const st = status(Number(b.dataset.job)), text = st.text;
    if (!text) continue;
    b.classList.add('onm');
    if (st.locked.length) b.classList.add('lockedm');
    const small = document.createElement('small'); small.className = 'mjf'; small.textContent = text; b.append(small);
  }
}
function decorateAll() { weeks.forEach(w => _decorate(w.sheet)); if (weeks.length && current in weeks) size(); }

function show(i) {
  current = i; shownMonday = weeks[i].monday;
  const view = $('sched-view');
  _decorate(weeks[i].sheet);
  view.replaceChildren(weeks[i].sheet);
  [...$('sched-tabs').children].forEach(b => b.setAttribute('aria-selected', String(Number(b.dataset.i) === i)));
  size();
}

/** Scales the shown week so that all of it, top to bottom, is on screen. Today's day (Monday in other weeks) is scrolled to the left edge if the sheet is wider than the screen. */
export const _MAX_ZOOM = 2, _MIN_ZOOM = 0.2;
function size() {
  const view = $('sched-view'), sheet = view.firstElementChild;
  if (!sheet) return;
  sheet.style.zoom = 1; view.scrollLeft = 0; view.scrollTop = 0;
  const cs = getComputedStyle(view), pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  const room = view.clientHeight - pad - 2, height = sheet.offsetHeight;
  laidOut = innerWidth + 'x' + innerHeight;
  if (room <= 0 || !height) { laidOut = ''; return; } // still hidden: laid out when the tab is shown
  const scale = Math.min(_MAX_ZOOM, Math.max(_MIN_ZOOM, room / height));
  sheet.style.zoom = scale;
  const table = sheet.querySelector('table');
  const days = table ? (table.dataset.days || '').split(',').map(d => d.split(':').map(Number)).filter(d => d.length === 2 && d.every(Number.isFinite)) : [];
  if (days.length >= 5) {
    const day = weeks[current].monday === thisMonday ? today : 0;
    view.scrollLeft = (PAD + days[Math.min(day, 4)][0]) * scale;
  }
}

function draw() {
  const empty = !weeks.length;
  $('sched-empty').hidden = !empty;
  $('sched-bar').hidden = empty; $('sched-view').hidden = empty; $('sched-foot').hidden = empty;
  if (empty) return;
  const moved = resort(true);
  // a new version of the file keeps the week that was open; the first time, or after the day moved on, the first week is shown
  const keep = !moved && shownMonday ? weeks.findIndex(w => w.monday === shownMonday) : -1;
  current = keep >= 0 ? keep : order[0];
  $('sched-foot').textContent = footerText;
  drawTabs();
  show(current);
}

let wired = false;
function wire() {
  if (wired) return; wired = true;
  $('sched-view').addEventListener('click', e => {
    const b = e.target.closest?.('.job');
    if (!b) return;
    const job = Number(b.dataset.job);
    if (!Number.isInteger(job) || job <= 0) return;
    document.querySelectorAll('#sched-view .job.picked').forEach(x => x.classList.remove('picked'));
    b.classList.add('picked');
    window.dispatchEvent(new CustomEvent('job-open', { detail: { job, raw: b.dataset.raw || '', date: b.dataset.date || '', location: b.dataset.location || '', task: b.dataset.task || '', struck: b.dataset.struck === 'true', source: 'schedule' } }));
  });
  document.addEventListener('mjf-changed', decorateAll);
  addEventListener('resize', () => { if (innerWidth + 'x' + innerHeight !== laidOut) size(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) moveOn(); });
  const tick = setInterval(() => { if (!document.hidden) moveOn(); }, 60000); // an open app moves on at 4pm and at midnight, as the file does
  tick.unref?.();
}

/** Rust passes every synced file ({name: text}); the schedule is picked out here. Redraws only when the file changed. */
export function set_schedule(all) {
  wire();
  const name = _pickSchedule(Object.keys(all || {}));
  const text = name ? all[name] : '';
  if (text === loaded) return;
  loaded = text;
  if (new URLSearchParams(location.search).get('asof')) asOf = new URLSearchParams(location.search).get('asof');
  if (!text) { weeks = []; footerText = ''; shownMonday = ''; draw(); return; }
  try { const p = _parse(text); weeks = p.weeks; footerText = p.footer; } catch (e) { weeks = []; footerText = ''; }
  $('sched-empty').textContent = 'No schedule yet. Put “schedule.html” in the LORPflow folder in Dropbox.';
  draw();
  if (!weeks.length) { $('sched-empty').textContent = 'The work schedule file could not be read.'; $('sched-empty').hidden = false; }
}

/** The tab was opened: re-check which day it is, then lay out (it could not be measured while hidden). */
export function sched_shown() {
  wire();
  if (!weeks.length) return;
  if (resort(false)) { current = order[0]; drawTabs(); }
  show(current);
}

/** Dev/test: pretend today is this date (YYYY-MM-DD), or null for the real date. */
export function _setAsOf(iso) { asOf = iso; if (weeks.length) draw(); }
