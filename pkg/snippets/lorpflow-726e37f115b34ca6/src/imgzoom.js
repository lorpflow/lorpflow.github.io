// Pictures in an opened email (.msg) or Word file: tap one and it opens full screen, where it can be pinched, dragged, double-tapped and closed with the ✕, a tap
// on the black, Esc or the phone's Back button (backnav.js closes `#imgzoom` through its ✕ like any other full-screen thing).
// The email itself stays in a sandboxed frame that runs nothing: the page only listens to clicks on it from outside (`sandbox="allow-same-origin"`, still no scripts).

const $ = id => document.getElementById(id);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export class ImageZoom {
  /** `pane`: the picture sits in the document viewer (docmedia.js) rather than full screen: no ✕, keys or tap-to-close; `onScale(percent)` reports the size. */
  constructor(layer, { pane = false, onScale } = {}) {
    this.pane = pane; this.onScale = onScale;
    this.layer = layer; this.img = null; this.pointers = new Map(); this.tapAt = 0; this.tapX = 0; this.tapY = 0;
    this.s = 1; this.x = 0; this.y = 0; this.fit = 1; this.nw = 0; this.nh = 0;
    const on = (t, f, o) => layer.addEventListener(t, f, o);
    on('pointerdown', e => this.down(e)); on('pointermove', e => this.move(e)); on('pointerup', e => this.up(e)); on('pointercancel', e => this.up(e, true));
    on('wheel', e => { if (this.layer.hidden) return; e.preventDefault(); const r = layer.getBoundingClientRect(); this.zoomAt(Math.pow(1.0022, -e.deltaY), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
    // (a double tap or double click is two quick taps, handled in `up`: a `dblclick` listener as well would undo it)
    if (pane) return;
    $('imgzoom-close')?.addEventListener('click', () => this.hide());
    $('imgzoom-fit')?.addEventListener('click', () => this.reset());
    this.key = e => { if (this.layer.hidden) return; if (e.key === 'Escape') this.hide(); else if (e.key === '+' || e.key === '=') this.zoomAt(1.5); else if (e.key === '-') this.zoomAt(1 / 1.5); else if (e.key === '0') this.reset(); };
    document.addEventListener('keydown', this.key);
  }
  get W() { return this.layer.clientWidth || 1; }
  get H() { return this.layer.clientHeight || 1; }

  /** Shows a picture (`src`: its data: URL; nw × nh: its real size in pixels) full screen. */
  show(src, nw, nh, alt = '') {
    this.hide(true);
    this.nw = Math.max(1, nw | 0); this.nh = Math.max(1, nh | 0);
    const img = document.createElement('img');
    img.alt = alt; img.draggable = false; img.src = src;
    img.style.width = this.nw + 'px'; img.style.height = this.nh + 'px';
    this.img = img; this.layer.append(img);
    this.layer.hidden = false;
    this.fit = Math.min(this.W / this.nw, this.H / this.nh, 3); // as big as the screen allows (a small picture is not blown up more than 3×)
    this.reset();
    if (!this.pane) $('imgzoom-close')?.focus?.();
  }
  hide(quiet) {
    this.pointers.clear();
    if (this.img) { this.img.remove(); this.img = null; }
    if (!quiet && !this.pane) this.layer.hidden = true;
  }
  destroy() { document.removeEventListener('keydown', this.key); this.hide(); }

  get minS() { return this.fit; }
  get maxS() { return Math.max(this.fit * 12, 4); }
  reset() { this.s = this.fit; this.x = (this.W - this.nw * this.s) / 2; this.y = (this.H - this.nh * this.s) / 2; this.apply(); }
  toggle(px, py) { if (this.s > this.fit * 1.05) this.reset(); else this.setScale(Math.max(this.fit * 2.5, 1), px, py); }

  /** Keeps the picture on the screen: centred when it is smaller than the screen, never a gap at an edge when it is bigger. */
  limit() {
    const w = this.nw * this.s, h = this.nh * this.s;
    this.x = w <= this.W ? (this.W - w) / 2 : clamp(this.x, this.W - w, 0);
    this.y = h <= this.H ? (this.H - h) / 2 : clamp(this.y, this.H - h, 0);
  }
  apply() {
    this.limit();
    if (this.img) this.img.style.transform = `translate(${this.x}px,${this.y}px) scale(${this.s})`;
    const text = Math.round(this.s * 100) + '%';
    if (this.pane) return this.onScale?.(text);
    const pct = $('imgzoom-pct'); if (pct) pct.textContent = text;
  }
  /** Scale to `s` keeping the point (px, py) of the screen where it is (qx, qy: where it ends up, for a pinch that also moves). */
  setScale(s, px = this.W / 2, py = this.H / 2, qx = px, qy = py) {
    const n = clamp(s, this.minS, this.maxS), k = n / this.s;
    this.x = qx - (px - this.x) * k; this.y = qy - (py - this.y) * k; this.s = n; this.apply();
  }
  zoomAt(f, px, py, qx, qy) { this.setScale(this.s * f, px, py, qx, qy); }

  down(e) {
    if (e.target?.closest?.('#imgzoom-bar')) return; // the buttons are the buttons'
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: Date.now() });
  }
  move(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const r = this.layer.getBoundingClientRect(), x = e.clientX, y = e.clientY;
    if (this.pointers.size === 2) {
      const o = [...this.pointers.entries()].find(([id]) => id !== e.pointerId)[1];
      const d0 = Math.hypot(p.x - o.x, p.y - o.y), d1 = Math.hypot(x - o.x, y - o.y);
      if (d0 > 0 && d1 > 0) this.zoomAt(d1 / d0, (p.x + o.x) / 2 - r.left, (p.y + o.y) / 2 - r.top, (x + o.x) / 2 - r.left, (y + o.y) / 2 - r.top);
    } else if (this.pointers.size === 1) {
      this.x += x - p.x; this.y += y - p.y; this.apply();
    }
    p.x = x; p.y = y;
  }
  up(e, cancelled) {
    const p = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    if (!p || cancelled || this.pointers.size) return;
    if (Math.hypot(e.clientX - p.x0, e.clientY - p.y0) > 10 || Date.now() - p.t0 > 400) return; // a drag, not a tap
    const r = this.layer.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, now = Date.now();
    if (now - this.tapAt < 350 && Math.hypot(px - this.tapX, py - this.tapY) < 40) { this.tapAt = 0; this.toggle(px, py); return; } // double tap
    this.tapAt = now; this.tapX = px; this.tapY = py;
    // a tap on the black around the picture closes it
    const inside = px >= this.x && px <= this.x + this.nw * this.s && py >= this.y && py <= this.y + this.nh * this.s;
    if (!inside && !this.pane) this.hide();
  }
}

let zoom = null;
/** Opens the picture that was clicked in the message frame; false if it should do what it always did (a link, a tiny logo or spacer, a broken picture). */
export function _open(img) {
  if (!img || img.closest?.('a[href]')) return false;
  const nw = img.naturalWidth, nh = img.naturalHeight, src = img.currentSrc || img.getAttribute('src') || '';
  if (!/^data:image\//i.test(src) || nw < 48 || nh < 48) return false;
  const layer = $('imgzoom');
  if (!layer) return false;
  (zoom ||= new ImageZoom(layer)).show(src, nw, nh, img.getAttribute('alt') || '');
  return true;
}
/** Listens for clicks on the pictures of a message once it is in the frame. */
export function _wire(frame) {
  let d = null;
  try { d = frame.contentDocument; } catch { /* not readable: the pictures just are not clickable */ }
  if (!d || !d.addEventListener) return false;
  d.addEventListener('click', e => { const img = e.target?.closest?.('img'); if (img && _open(img)) e.preventDefault(); });
  return true;
}
/** For tests. */
export function _reset() { zoom?.destroy(); zoom = null; }

if (typeof document !== 'undefined') {
  // (the frame's load event does not bubble: listen on the way down)
  document.addEventListener('load', e => { if (e.target && e.target.id === 'docs-frame') _wire(e.target); }, true);
}
