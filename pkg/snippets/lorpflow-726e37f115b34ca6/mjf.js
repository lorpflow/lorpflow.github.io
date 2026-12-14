// The Magnet Field job files (.mjf) on the survey machines. Rust scans each machine's job folder in Dropbox (machine.json says which machines there are) and
// hands over the result with mjf_set. This module keeps it and gives it to:
//   the schedule   which machines hold each job, and whether it is open ("locked") on one:  "Locked on R2D2 · On C3PO"
//   the job panel  a list of every job file with its machine (red when locked, blue when not); tapping one offers to move or copy it to another machine
// Moving and copying is done by Rust (events 'mjf-transfer' / 'mjf-refresh' on document); this module only asks and shows the answer.
// Nothing is shown (the schedule keeps its old look) until machine.json exists and the first scan has finished.

const $ = id => (typeof document !== 'undefined' ? document.getElementById(id) : null);
let machines = [], files = [], ready = false, lastJson = '';

// ---------- pure helpers (tested in dev/checks/mjf.mjs) ----------
/** Which machines hold this job: `locked` where any of its files is open there, `on` where it sits closed. Machines in machine.json order. */
export function _statusFor(list, order, job) {
  const mine = (list || []).filter(f => f.job === job);
  const locked = [], on = [];
  for (const m of order || []) {
    const here = mine.filter(f => f.machine === m);
    if (!here.length) continue;
    (here.some(f => f.locked) ? locked : on).push(m);
  }
  return { locked, on };
}
export function _statusText(st) {
  return [st.locked.length ? `Locked on ${st.locked.join(', ')}` : '', st.on.length ? `On ${st.on.join(', ')}` : ''].filter(Boolean).join(' · ');
}
/** Every file of this job, on every machine: machine order, then name. */
export function _filesFor(list, order, job) {
  const rank = m => { const i = (order || []).indexOf(m); return i < 0 ? 999 : i; };
  return (list || []).filter(f => f.job === job).sort((a, b) => rank(a.machine) - rank(b.machine) || a.name.localeCompare(b.name));
}

// ---------- state from Rust ----------
export function mjf_set(json) {
  if (json === lastJson) return;
  let d; try { d = JSON.parse(json); } catch (e) { return; }
  lastJson = json;
  machines = Array.isArray(d.machines) ? d.machines.map(String) : [];
  files = Array.isArray(d.files) ? d.files.filter(f => f && f.machine && f.name) : [];
  ready = machines.length > 0;
  document.dispatchEvent(new CustomEvent('mjf-changed'));
}
export const mjf_ready = () => ready;
export const mjf_status = job => _statusFor(files, machines, job);
export const mjf_machines = () => machines.slice();
export function mjf_result(text, ok) { document.dispatchEvent(new CustomEvent('mjf-result', { detail: { text, ok } })); }

// ---------- the list in the job panel ----------
let box = null, boxJob = 0, pick = null, confirm = '', busy = false, note = { text: '', ok: true };
const ask = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail, bubbles: true })); // Rust listens on window

/** Puts the job files of this job into `el` (and keeps them up to date while `el` is on screen). Also asks Rust for a fresh look at the machines. */
export function mjf_mount(el, job) {
  box = el; boxJob = job; pick = null; confirm = ''; busy = false; note = { text: '', ok: true };
  render();
  ask('mjf-refresh', {});
}

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

function render() {
  if (!box || !box.isConnected) return;
  if (!ready) { box.replaceChildren(); return; }
  const list = _filesFor(files, machines, boxJob), out = [el('h4', 'mjf-h', 'Job files')];
  if (!list.length) out.push(el('p', 'hint', 'No job file (.mjf) on any machine'));
  for (const f of list) {
    const open = pick && pick.machine === f.machine && pick.name === f.name;
    const b = el('button', 'mjf-file' + (f.locked ? ' locked' : '')); b.type = 'button';
    b.append(el('span', 'mjf-name', f.name), el('span', 'mjf-machine', f.machine));
    b.setAttribute('aria-expanded', String(!!open));
    b.title = f.locked ? `Open on ${f.machine}` : `On ${f.machine}`;
    b.onclick = () => { pick = open ? null : { machine: f.machine, name: f.name }; confirm = ''; note = { text: '', ok: true }; render(); };
    out.push(b);
    if (open) out.push(dialog(f));
  }
  if (note.text && !pick) out.push(el('p', 'hint' + (note.ok ? ' ok' : ' err'), note.text));
  box.replaceChildren(...out);
}

function dialog(f) {
  const d = el('div', 'mjf-dlg'), others = machines.filter(m => m !== f.machine);
  if (f.locked) d.append(el('p', 'hint err', `This job is open on ${f.machine}. Close it there before moving or copying it.`));
  else if (!others.length) d.append(el('p', 'hint', 'There is no other machine to send it to.'));
  else {
    d.append(el('p', 'hint', `Send ${f.name} (with its folder) from ${f.machine} to:`));
    for (const m of others) {
      const row = el('div', 'mjf-to'); row.append(el('strong', '', m));
      const go = (mode, label, needsConfirm) => {
        const b = el('button', mode === 'move' ? '' : 'primary', confirm === mode + m ? 'Tap again to move' : label); b.type = 'button'; b.disabled = busy;
        b.onclick = () => {
          if (needsConfirm && confirm !== mode + m) { confirm = mode + m; render(); return; }
          busy = true; confirm = ''; note = { text: (mode === 'copy' ? 'Copying' : 'Moving') + '…', ok: true };
          ask('mjf-transfer', { from: f.machine, name: f.name, to: m, mode });
          render();
        };
        return b;
      };
      row.append(go('copy', 'Copy', false), go('move', 'Move', true));
      d.append(row);
    }
  }
  if (note.text) d.append(el('p', 'hint' + (note.ok ? '' : ' err'), note.text));
  const x = el('button', 'link', busy ? 'Close' : 'Cancel'); x.type = 'button'; x.onclick = () => { pick = null; confirm = ''; render(); };
  d.append(x);
  return d;
}

if (typeof document !== 'undefined') {
  document.addEventListener('mjf-changed', render);
  document.addEventListener('mjf-result', e => {
    busy = false; confirm = '';
    note = { text: e.detail?.text || '', ok: !!e.detail?.ok };
    if (note.ok) pick = null; // done: the list below (refreshed by Rust) shows where it is now
    render();
  });
}
