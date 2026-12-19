// Viewing PDF files. Used by docmedia.js (an email's PDF attachments open in the document viewer). pdf.js is loaded from vendor/pdfjs/ the first time.
//
//   const viewer = new PdfViewer(containerElement, { onPage: (n, total) => ... });   // the container is made scrollable
//   await viewer.open(bytes);                  // ArrayBuffer / Uint8Array of a .pdf file (loads pdf.js the first time)
//   viewer.goTo(3); viewer.zoomBy(2); viewer.fitWidth(); viewer.page; viewer.numPages; viewer.destroy();
//
// The pages are one scrolling column. Only the pages near the screen are drawn, and each is drawn only where it is on the screen (plus some around it), at the
// phone's pixel density: zooming into a big plan sheet stays sharp, because the part on screen is drawn at full size instead of the whole sheet being squeezed
// into a canvas the phone would not allow. Pinch (two fingers), double-tap / double-click and ctrl + wheel zoom; one finger scrolls (the browser does that).
// Not included: selecting text, links, form fields and annotations (pages are shown as pictures).

// ---------- loading pdf.js ----------
let libBase = null, loader = null, libP = null;
/** Tests / other layouts: where `vendor/` is (a URL ending in /), or a function that returns the pdf.js module. */
export function _setLib(x) { libP = null; if (typeof x === 'function') { loader = x; libBase = null; } else { libBase = x; loader = null; } }
async function lib() {
  return (libP ||= (async () => {
    if (loader) return loader();
    const base = libBase || new URL('vendor/', document.baseURI).href;
    const m = await import(/* webpackIgnore: true */ base + 'pdfjs/pdf.min.mjs');
    m.GlobalWorkerOptions.workerSrc = base + 'pdfjs/pdf.worker.min.mjs';
    return m;
  })().catch(e => { libP = null; throw e; }));
}

/** Opens the file and says in plain words why it cannot be opened. */
export async function pdf_open(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!new TextDecoder('latin1').decode(u8.subarray(0, 1024)).includes('%PDF-')) throw new Error('This is not a PDF file.');
  const pdfjs = await lib();
  try {
    // (the worker takes over the memory it is given: it gets a copy, so the caller's bytes stay usable)
    const task = pdfjs.getDocument({ data: u8.slice(), isEvalSupported: false, enableXfa: false, verbosity: 0 });
    return await task.promise;
  } catch (e) {
    if (e?.name === 'PasswordException') throw new Error('This PDF needs a password, which cannot be entered here.');
    if (e?.name === 'InvalidPDFException' || e?.name === 'FormatError') throw new Error('This PDF is damaged and cannot be read.');
    throw new Error('This PDF could not be opened' + (e?.message ? ' (' + e.message + ')' : '') + '.');
  }
}

/** Lets go of an opened document and stops its worker (in pdf.js 6 that is done through the document's loading task). */
export function pdf_close(pdf) {
  try { const task = pdf?.loadingTask; return task?.destroy ? task.destroy() : pdf?.destroy?.(); } catch { /* already closed */ }
}

// ---------- the part of a page to draw ----------
/**
 * Which part of a page to draw: the part on the screen plus `margin` (a fraction of the screen) all round, as a rectangle in CSS pixels from the page's corner,
 * and the number of device pixels per CSS pixel to draw it at (the phone's, lowered if the rectangle would be more than `maxPixels` pixels).
 * page: { x, y, w, h } on the scroller's content; view: { x, y, w, h } = what the scroller shows.
 */
export function _tile(page, view, dpr, margin = 0.5, maxPixels = 16e6) {
  const x0 = Math.max(page.x, view.x - view.w * margin), x1 = Math.min(page.x + page.w, view.x + view.w * (1 + margin));
  const y0 = Math.max(page.y, view.y - view.h * margin), y1 = Math.min(page.y + page.h, view.y + view.h * (1 + margin));
  if (x1 <= x0 || y1 <= y0) return null;
  const w = x1 - x0, h = y1 - y0;
  let d = dpr;
  if (w * h * d * d > maxPixels) d = Math.sqrt(maxPixels / (w * h));
  return { x: Math.floor(x0 - page.x), y: Math.floor(y0 - page.y), w: Math.ceil(w) + 1, h: Math.ceil(h) + 1, dpr: d };
}
const covers = (t, need) => t && need && need.x >= t.x - 1e-6 && need.y >= t.y - 1e-6 && need.x + need.w <= t.x + t.w + 1e-6 && need.y + need.h <= t.y + t.h + 1e-6;

// ---------- the viewer ----------
export class PdfViewer {
  constructor(container, opts = {}) {
    this.box = container; this.opts = Object.assign({ pad: 8, gap: 8, minScale: 0.05, maxScale: 12, onPage: null, dprMax: 3 }, opts);
    this.pages = []; this.scale = 1; this.pdf = null; this.gone = false; this.cur = 0; this.timer = 0; this.raf = 0; this.pointers = new Map();
    const s = container.style;
    s.overflow = 'auto'; s.position = s.position || 'relative'; s.touchAction = 'pan-x pan-y'; s.background = s.background || '#666'; s.webkitOverflowScrolling = 'touch';
    this.col = document.createElement('div');
    this.col.style.cssText = 'position:relative;margin:0 auto';
    container.replaceChildren(this.col);
    const on = (t, f, o) => { container.addEventListener(t, f, o); (this.offs ||= []).push(() => container.removeEventListener(t, f, o)); };
    on('scroll', () => this.schedule(), { passive: true });
    on('wheel', e => { if (e.ctrlKey) { e.preventDefault(); const r = container.getBoundingClientRect(); this.zoomBy(Math.pow(1.0025, -e.deltaY), e.clientX - r.left, e.clientY - r.top); } }, { passive: false });
    on('dblclick', e => { const r = container.getBoundingClientRect(); this.zoomBy(this.scale >= this.fitScale() * 3.9 ? 1 / 4 : 2, e.clientX - r.left, e.clientY - r.top); });
    on('pointerdown', e => { this.pointers.set(e.pointerId, [e.clientX, e.clientY]); });
    on('pointermove', e => this.pinch(e));
    const up = e => { this.pointers.delete(e.pointerId); };
    on('pointerup', up); on('pointercancel', up);
    if (typeof ResizeObserver !== 'undefined') { this.ro = new ResizeObserver(() => this.schedule()); this.ro.observe(container); }
  }

  get numPages() { return this.pdf?.numPages || 0; }
  /** The page at the top of the screen (1-based). */
  get page() { return this.cur || 1; }
  get zoom() { return this.scale; }

  async open(bytes) {
    const pdf = await pdf_open(bytes);
    if (this.gone) { pdf_close(pdf); return 0; }
    this.pdf = pdf;
    const first = await pdf.getPage(1), v = first.getViewport({ scale: 1 });
    this.pages = Array.from({ length: pdf.numPages }, (_, i) => ({ n: i + 1, w: v.width, h: v.height, el: null, tile: null, drawn: null, token: 0, task: null }));
    for (const p of this.pages) { p.el = document.createElement('div'); p.el.style.cssText = 'position:absolute;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.4);overflow:hidden'; p.el.dataset.page = p.n; this.col.append(p.el); }
    this.scale = this.fitScale();
    this.layout();
    this.sizes(); // the other pages' sizes, a few at a time, so sheets of different sizes sit right without waiting for each to be drawn
    this.schedule(true);
    return pdf.numPages;
  }

  async sizes() {
    for (let i = 1; i < this.pages.length && !this.gone; i += 10) {
      const batch = this.pages.slice(i, i + 10), got = await Promise.all(batch.map(p => this.pdf.getPage(p.n).then(pg => pg.getViewport({ scale: 1 })).catch(() => null)));
      if (this.gone) return;
      let changed = false;
      got.forEach((v, k) => { if (v && (v.width !== batch[k].w || v.height !== batch[k].h)) { batch[k].w = v.width; batch[k].h = v.height; changed = true; } });
      if (changed) { const a = this.anchorAt(this.box.clientWidth / 2, 0); this.layout(); this.restore(a, this.box.clientWidth / 2, 0); this.schedule(); }
    }
  }

  /** CSS pixels per point that fit the first page across the screen. */
  fitScale() {
    const w = this.pages[0]?.w || 595, avail = Math.max(50, this.box.clientWidth - 2 * this.opts.pad);
    return avail / w;
  }
  fitWidth() { this.setScale(this.fitScale()); }

  layout() {
    const { pad, gap } = this.opts, S = this.scale;
    let y = pad, maxW = 0;
    for (const p of this.pages) { p.y = y; p.cw = p.w * S; p.ch = p.h * S; y += p.ch + gap; maxW = Math.max(maxW, p.cw); }
    this.col.style.width = (maxW + 2 * pad) + 'px'; this.col.style.height = (y - gap + pad) + 'px';
    for (const p of this.pages) { const s = p.el.style; s.left = (pad + (maxW - p.cw) / 2) + 'px'; s.top = p.y + 'px'; s.width = p.cw + 'px'; s.height = p.ch + 'px'; p.x = pad + (maxW - p.cw) / 2; }
    this.maxW = maxW;
  }

  /** Which page, and where on it (as fractions), is under the point (px, py) of the screen. */
  anchorAt(px, py) {
    const cx = this.box.scrollLeft + px, cy = this.box.scrollTop + py;
    let p = this.pages.find(q => cy < q.y + q.ch + this.opts.gap / 2) || this.pages[this.pages.length - 1];
    if (!p) return null;
    return { n: p.n, fx: (cx - p.x) / p.cw, fy: (cy - p.y) / p.ch };
  }
  restore(a, px, py) {
    if (!a) return;
    const p = this.pages[a.n - 1];
    this.box.scrollLeft = p.x + a.fx * p.cw - px; this.box.scrollTop = p.y + a.fy * p.ch - py;
  }

  setScale(s, px = this.box.clientWidth / 2, py = this.box.clientHeight / 2) {
    const next = Math.max(this.opts.minScale, Math.min(this.opts.maxScale, s));
    if (!this.pages.length || Math.abs(next - this.scale) < 1e-9) return;
    const a = this.anchorAt(px, py);
    this.scale = next;
    this.layout(); this.restore(a, px, py);
    this.schedule();
  }
  zoomBy(f, px, py) { this.setScale(this.scale * f, px, py); }

  pinch(e) {
    const prev = this.pointers.get(e.pointerId);
    if (!prev) return;
    const now = [e.clientX, e.clientY];
    if (this.pointers.size === 2) {
      const other = [...this.pointers.entries()].find(([id]) => id !== e.pointerId)[1];
      const d0 = Math.hypot(prev[0] - other[0], prev[1] - other[1]), d1 = Math.hypot(now[0] - other[0], now[1] - other[1]), r = this.box.getBoundingClientRect();
      if (d0 > 0 && d1 > 0) this.zoomBy(d1 / d0, (now[0] + other[0]) / 2 - r.left, (now[1] + other[1]) / 2 - r.top);
    }
    this.pointers.set(e.pointerId, now);
  }

  goTo(n) {
    const p = this.pages[Math.max(1, Math.min(this.numPages, n)) - 1];
    if (p) this.box.scrollTop = p.y - this.opts.pad;
    this.schedule();
  }

  // ---------- drawing the pages that are on the screen ----------
  /** Soon (not on every scroll event): work out what is on the screen and draw what is missing. `now`: this frame. */
  schedule(now) {
    if (this.gone) return;
    if (now) { this.update(); return; }
    if (this.raf) return;
    const go = () => { this.raf = 0; this.update(); };
    this.raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(go) : setTimeout(go, 0);
  }
  view() { return { x: this.box.scrollLeft, y: this.box.scrollTop, w: this.box.clientWidth, h: this.box.clientHeight }; }
  update() {
    if (this.gone || !this.pages.length) return;
    const v = this.view(), first = this.pages.findIndex(p => p.y + p.ch > v.y);
    const top = first < 0 ? this.pages.length : first + 1;
    if (top !== this.cur) { this.cur = top; this.opts.onPage?.(top, this.numPages); }
    const dpr = Math.min(this.opts.dprMax, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    for (const p of this.pages) {
      const near = p.y < v.y + v.h * 2.5 && p.y + p.ch > v.y - v.h * 1.5;
      if (!near) { if (p.drawn) this.clear(p); continue; }
      const need = _tile({ x: p.x, y: p.y, w: p.cw, h: p.ch }, v, dpr, 0);
      if (!need) continue;
      const have = p.tile && p.drawn && p.drawn.scale === this.scale;
      if (have && covers(p.tile, need)) continue;
      if (p.busy === this.scale + ':' + need.x + ':' + need.y) continue;
      this.draw(p, _tile({ x: p.x, y: p.y, w: p.cw, h: p.ch }, v, dpr, 0.5));
    }
  }
  clear(p) {
    p.token++; p.task?.cancel?.(); p.task = null; p.busy = ''; p.drawn = null; p.tile = null;
    p.el.replaceChildren();
  }
  async draw(p, tile) {
    if (!tile) return;
    const token = ++p.token, scale = this.scale;
    p.task?.cancel?.(); p.busy = scale + ':' + tile.x + ':' + tile.y;
    try {
      const page = await this.pdf.getPage(p.n);
      if (token !== p.token || this.gone) return;
      const ds = scale * tile.dpr, vp = page.getViewport({ scale: ds });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(tile.w * tile.dpr)); canvas.height = Math.max(1, Math.round(tile.h * tile.dpr));
      canvas.style.cssText = `position:absolute;left:${tile.x}px;top:${tile.y}px;width:${tile.w}px;height:${tile.h}px`;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      const task = page.render({ canvasContext: ctx, canvas, viewport: vp, transform: [1, 0, 0, 1, -tile.x * tile.dpr, -tile.y * tile.dpr] });
      p.task = task;
      await task.promise;
      if (token !== p.token || this.gone) return;
      p.el.replaceChildren(canvas); // the new picture replaces the old one only now it is finished: no flash of white
      p.tile = tile; p.drawn = { scale }; p.busy = ''; p.task = null;
      page.cleanup?.();
    } catch (e) {
      if (e?.name !== 'RenderingCancelledException' && token === p.token) { p.busy = ''; p.error = e; }
    }
  }

  destroy() {
    this.gone = true;
    (this.offs || []).forEach(f => f()); this.ro?.disconnect();
    for (const p of this.pages) p.task?.cancel?.();
    pdf_close(this.pdf);
    this.box.replaceChildren();
  }
}
