// The phone's Back button (and the browser's back gesture) works inside the app:
//  - each tab the person switches to is one step in the history, so Back returns to the tab before it;
//  - each full-screen thing that opens over the app (the map info panel, the in-app camera, the document viewer, the photo mark-up, the sign-in scanner)
//    is one step too, so Back closes it instead of leaving the app.
// Nothing here knows how those screens open or close: it watches their `hidden` attribute, and closes one by pressing its own close button.
// At the first tab with nothing open there is no step left, so Back leaves the app as it always did.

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

let ignore = 0;      // popstate events caused by this module's own history.back(): not acted on
let restoring = false; // a tab button pressed by this module (Back), which must not add a step

const el = id => document.getElementById(id);
const open = () => OVERLAYS.filter(o => { const e = el(o.id); return e && !e.hidden && (!o.tab || o.tab === currentTab()); });
const currentTab = () => TABS.find(t => { const e = el('tab-' + t); return e && !e.hidden; }) || TABS[0];
const here = () => ({ lf: 1, tab: currentTab(), n: open().length });
const depth = () => (history.state && history.state.lf ? history.state.n : 0);

function skipNextPop() {
  ignore++;
  setTimeout(() => { ignore = 0; }, 600); // (a go() that had nowhere to go never fires an event: do not swallow a later real one)
}

/** Something opened or closed: keep the history one step per open screen. */
function sync() {
  const n = open().length, d = depth();
  if (n > d) history.pushState({ ...here(), n }, '');
  else if (n < d) { skipNextPop(); history.go(n - d); }
}

function onPop(e) {
  if (ignore > 0) { ignore--; return; }
  // (an entry without our mark is the very first one: the address was tidied after sign-in and that dropped the mark)
  const st = e.state && e.state.lf ? e.state : { tab: TABS[0], n: 0 };
  // close what the step we went back to no longer has
  while (open().length > st.n) {
    const top = open()[0];
    el(top.close)?.click();
    if (!el(top.id).hidden) {
      // it stayed open (the document viewer went one document back): that was its step, so put the step back
      history.pushState({ ...here(), n: open().length }, '');
      return;
    }
  }
  if (st.tab !== currentTab() && open().length === 0) {
    restoring = true;
    try { el('nav-' + st.tab)?.click(); } finally { restoring = false; }
  }
}

export function back_nav_init() {
  if (typeof history === 'undefined') return;
  history.replaceState(here(), '');
  window.addEventListener('popstate', onPop);
  const nav = el('bottom');
  nav?.addEventListener('click', () => {
    if (restoring) return;
    const tab = currentTab();
    if (!open().some(o => !o.tab) && (!history.state || history.state.tab !== tab)) history.pushState({ ...here(), n: 0 }, '');
    sync(); // (a tab that was left inside a folder gets its step back)
  });
  const watch = new MutationObserver(sync);
  for (const o of OVERLAYS) { const e = el(o.id); if (e) watch.observe(e, { attributes: true, attributeFilter: ['hidden'] }); }
}
