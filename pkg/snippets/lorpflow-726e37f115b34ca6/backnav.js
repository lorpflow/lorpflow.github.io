// The phone's Back button (and back gesture) works inside the app and never leaves it. Each press does one thing:
// close the topmost screen, or step back inside it (a folder, a document), or else return to the tab before. With nothing left, nothing happens.
// The history holds just two entries, the first one and a "guard" above it. Back lands on the first, the app does its step, and goes forward
// to the guard again. Nothing is added while handling Back: browsers skip entries added without a tap, which used to close the app.

// Topmost first. `close` is the id of the button that closes (or steps back out of) the screen.
const OVERLAYS = [
  { id: 'gsedit', close: 'gsedit-close' },
  { id: 'imgzoom', close: 'imgzoom-close' },
  { id: 'video', close: 'video-close' },
  { id: 'editor', close: 'ed-cancel' },
  { id: 'scan', close: 'scan-cancel' },
  { id: 'live', close: 'live-done' },
  { id: 'docs', close: 'docs-back' },
  { id: 'map-search-box', close: 'map-search-btn' },
  { id: 'map-panel', close: 'map-panel-close' },
  { id: 'dbx-up', close: 'dbx-up', tab: 'dropbox' }, // inside a folder (or a search) on the Dropbox tab: only while that tab is showing
];
const TABS = ['sched', 'photos', 'form', 'maps', 'dropbox', 'settings'];

const el = id => document.getElementById(id);
const currentTab = () => TABS.find(t => { const e = el('tab-' + t); return e && !e.hidden; }) || TABS[0];
const top = () => OVERLAYS.find(o => { const e = el(o.id); return e && !e.hidden && (!o.tab || o.tab === currentTab()); });
const visited = []; // tabs to go back through
let last, stepping = false;

/** On a tap: puts the guard entry there if it is not. */
function arm() {
  if (stepping || globalThis.navigator?.userActivation?.isActive === false) return;
  if (!history.state?.lfGuard) history.pushState({ lfGuard: 1 }, '');
}

function step() {
  const open = top();
  if (open) return el(open.close)?.click();
  const tab = visited.pop();
  if (tab) el('nav-' + tab)?.click();
}

function onPop(e) {
  if (e.state?.lfGuard) return; // arrived back on the guard
  stepping = true;
  try { step(); } finally { stepping = false; last = currentTab(); history.go(1); }
}

export function back_nav_init() {
  if (typeof history === 'undefined') return;
  history.replaceState({ lfBase: 1 }, '');
  last = currentTab();
  window.addEventListener('popstate', onPop);
  window.addEventListener('click', arm, true);
  window.addEventListener('touchend', arm, true);
  el('bottom')?.addEventListener('click', () => {
    const tab = currentTab();
    if (!stepping && tab !== last) { visited.push(last); if (visited.length > 20) visited.shift(); }
    last = tab;
  });
}
