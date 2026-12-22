// The email / Word page is shown in `#docs-frame` by setting (and later removing) its `srcdoc`. Doing that to a frame that has already shown something is a
// navigation, and the browser puts every one of them into the phone's Back history: Back first walks back through the frame's own pages (a blank one, the message
// again) and only the third press reaches the app's own Back handling (backnav.js). A frame that has just been put on the page and given its `srcdoc` before that
// replaces its first (empty) page instead and leaves no step. So `setAttribute('srcdoc', …)` / `removeAttribute('srcdoc')` on the frame are made to swap in a
// fresh frame (same id, title and sandbox) instead. lib.rs keeps doing `el("docs-frame").set_attribute("srcdoc", …)` and needs no change: it looks the frame up by id each time.
const E = typeof Element !== 'undefined' ? Element.prototype : null; // (no page: nothing to do, e.g. in a test that only loads the other viewers)
const nativeSet = E?.setAttribute, nativeRemove = E?.removeAttribute;

function swap(old, html) {
  const fresh = old.cloneNode(false); // id, title, sandbox, class: all attributes; (not the two methods below, which are not attributes)
  nativeRemove.call(fresh, 'srcdoc');
  if (html !== null) nativeSet.call(fresh, 'srcdoc', html); // set before it is on the page: its first load replaces the empty page
  install(fresh);
  if (old.parentNode) old.replaceWith(fresh);
  return fresh;
}

/** Makes `frame` (and every frame that replaces it) swap instead of navigate when its srcdoc changes. */
export function install(frame) {
  if (!E || !frame) return frame;
  frame.setAttribute = function (name, value) {
    if (String(name).toLowerCase() !== 'srcdoc') return nativeSet.call(this, name, value);
    swap(this, String(value));
  };
  frame.removeAttribute = function (name) {
    if (String(name).toLowerCase() !== 'srcdoc') return nativeRemove.call(this, name);
    if (this.hasAttribute('srcdoc')) swap(this, null); // (nothing to clear: nothing to do)
  };
  return frame;
}

if (typeof document !== 'undefined') {
  const go = () => { const f = document.getElementById('docs-frame'); if (f) install(f); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go, { once: true }); else go();
}
