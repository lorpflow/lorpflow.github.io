// Viewing PDF files. Used by docmedia.js (an email's PDF attachments open in the document viewer). pdf.js is loaded from vendor/pdfjs/ the first time.
//
//   const viewer = new PdfViewer(containerElement, { onPage: (n, total) => ... });   // the container is made scrollable
//   await viewer.open(bytes);                  // ArrayBuffer / Uint8Array of a .pdf file (loads pdf.js the first time)
//   viewer.goTo(3); viewer.zoomBy(2); viewer.fitWidth(); viewer.page; viewer.numPages; viewer.destroy();
//
// The pages are one scrolling column. Only the pages near the screen are drawn, and each is drawn only where it is on the screen (plus some around it), at the
// phone's pixel density: zooming into a big plan sheet stays sharp, because the part on screen is drawn at full size instead of the whole sheet being squeezed
// into a canvas the phone would not allow. Pinch (two fingers), double-tap / double-click and ctrl + wheel zoom; one finger pans (done here, with a little fling, because a
// browser that owns the touch for scrolling cancels the pointer events a pinch needs).
// Not included: selecting text, links, form fields and annotations (pages are shown as pictures).

// ---------- loading pdf.js ----------
let libBase = null, loader = null, libP = null, assets = null; // assets: where pdf.js's fonts / image decoders / colour profile are (null: not known, e.g. in tests)
/** Tests / other layouts: where `vendor/` is (a URL ending in /), or a function that returns the pdf.js module. */
export function _setLib(x, assetBase = null) { libP = null; if (typeof x === 'function') { loader = x; libBase = null; assets = assetBase; } else { libBase = x; loader = null; assets = null; } }
async function lib() {
  return (libP ||= (async () => {
    if (loader) return loader();
    const base = libBase || new URL('vendor/', document.baseURI).href;
    assets = base + 'pdfjs/';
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
    // The three folders next to pdf.js: standard fonts (a plan that names Arial / Courier / Times without embedding them), the JPEG 2000 / JBIG2 decoders (scanned and
    // rendered sheets) the CMYK colour profile and the character maps (Chinese / Japanese / Korean PDFs; fetched only when such a PDF is opened). Without them those sheets are drawn with the wrong letters, or with pictures missing. enableHWA: draw on the GPU.
    const extra = assets ? { standardFontDataUrl: assets + 'standard_fonts/', wasmUrl: assets + 'wasm/', iccUrl: assets + 'iccs/', cMapUrl: assets + 'cmaps/', cMapPacked: true, enableHWA: true } : {};
    const task = pdfjs.getDocument({ data: u8.slice(), isEvalSupported: false, enableXfa: false, verbosity: 0, ...extra });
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
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
export class PdfViewer {
  constructor(container, opts = {}) {
    this.box = container; this.opts = Object.assign({ pad: 8, gap: 8, minScale: 0.05, maxScale: 12, onPage: null, dprMax: 3, maxPixels: 10e6, wheelHold: 120 }, opts);
    this.pages = []; this.scale = 1; this.pdf = null; this.gone = false; this.cur = 0; this.timer = 0; this.raf = 0; this.pointers = new Map();
    this.holdUntil = 0; this.fling = 0; this.vel = null; this.tap = null; this.dtAt = -1e9;
    // How much of the pixel budget (opts.maxPixels per picture) is used: lower on a phone that says it has little memory, and halved whenever the browser refuses a canvas
    const gb = typeof navigator !== 'undefined' ? navigator.deviceMemory : 0;
    this.mem = gb && gb <= 2 ? 0.5 : gb && gb <= 4 ? 0.75 : 1;
    this.firstDraw = new Promise(r => { this.markFirst = r; });
    const s = container.style;
    // touch-action 'none': this viewer does its own one-finger pan and two-finger pinch. With 'pan-x pan-y' the browser takes over as soon as it sees a pan (also a
    // two-finger one), sends pointercancel, and the pinch below never gets its second finger.
    s.overflow = 'auto'; s.position = s.position || 'relative'; s.touchAction = 'none'; s.background = s.background || '#666'; s.webkitOverflowScrolling = 'touch'; s.overscrollBehavior = 'contain';
    this.col = document.createElement('div');
    this.col.style.cssText = 'position:relative;margin:0 auto';
    container.replaceChildren(this.col);
    const on = (t, f, o) => { container.addEventListener(t, f, o); (this.offs ||= []).push(() => container.removeEventListener(t, f, o)); };
    on('scroll', () => this.schedule(), { passive: true });
    on('wheel', e => {
      if (!e.ctrlKey) return;
      e.preventDefault(); this.hold(this.opts.wheelHold); // pinch on a trackpad: scale the pictures now, draw sharp when the wheel has stopped
      const r = container.getBoundingClientRect(); this.zoomBy(Math.pow(1.0025, -e.deltaY), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    on('dblclick', e => { if (now() - this.dtAt < 700) return; this.dbl(e.clientX, e.clientY); });
    on('pointerdown', e => this.down(e));
    on('pointermove', e => this.move(e));
    on('pointerup', e => this.up(e)); on('pointercancel', e => this.up(e, true));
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
    this.pages = Array.from({ length: pdf.numPages }, (_, i) => ({ n: i + 1, w: v.width, h: v.height, el: null, canvas: null, pg: null, tile: null, drawn: null, job: null, token: 0, task: null }));
    for (const p of this.pages) { p.el = document.createElement('div'); p.el.style.cssText = 'position:absolute;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.4);overflow:hidden'; p.el.dataset.page = p.n; this.col.append(p.el); }
    this.scale = this.fitScale();
    this.layout();
    this.schedule(true);
    this.sizes(); // the other pages' sizes, a few at a time (once the first page is on the screen), so sheets of different sizes sit right
    return pdf.numPages;
  }

  async sizes() {
    // not before the first sheet has been drawn: the worker has one thread, and asking it for every page's size first would make a big plan wait
    await this.firstDraw;
    for (let i = 1; i < this.pages.length && !this.gone; i += 10) {
      const batch = this.pages.slice(i, i + 10), got = await Promise.all(batch.map(p => this.pdf.getPage(p.n).then(pg => pg.getViewport({ scale: 1 })).catch(() => null)));
      if (this.gone) return;
      let changed = false;
      got.forEach((v, k) => { if (v && (v.width !== batch[k].w || v.height !== batch[k].h)) { batch[k].w = v.width; batch[k].h = v.height; changed = true; } });
      if (changed) { const a = this.anchorAt(this.box.clientWidth / 2, 0); this.layout(); this.restore(a, this.box.clientWidth / 2, 0); this.schedule(); }
    }
  }

  /** CSS pixels per point that fit the first page across the screen. */
  fitScale(p = this.pages[0]) {
    const w = p?.w || 595, avail = Math.max(50, this.box.clientWidth - 2 * this.opts.pad);
    return avail / w;
  }
  /** The sheet at the top of the screen across the screen (a set of drawings has sheets of different sizes: A1 landscape after an A4 cover). */
  fitWidth() { this.setScale(this.fitScale(this.pages[this.page - 1] || this.pages[0])); }

  layout() {
    const { pad, gap } = this.opts, S = this.scale;
    let y = pad, maxW = 0;
    for (const p of this.pages) { p.y = y; p.cw = p.w * S; p.ch = p.h * S; y += p.ch + gap; maxW = Math.max(maxW, p.cw); }
    this.col.style.width = (maxW + 2 * pad) + 'px'; this.col.style.height = (y - gap + pad) + 'px';
    for (const p of this.pages) {
      p.x = pad + (maxW - p.cw) / 2;
      const key = p.x + '|' + p.y + '|' + p.cw + '|' + p.ch;
      if (key !== p.key) { p.key = key; const st = p.el.style; st.left = p.x + 'px'; st.top = p.y + 'px'; st.width = p.cw + 'px'; st.height = p.ch + 'px'; }
      this.stretch(p);
    }
    this.maxW = maxW;
  }

  /** A picture that was drawn at another zoom is stretched to the new one (blurry for a moment) instead of being left at its old size: the zoom shows at once, the sharp picture follows. */
  stretch(p) {
    if (!p.canvas || !p.tile || !p.drawn) return;
    const r = this.scale / p.drawn.scale, t = p.tile, st = p.canvas.style;
    st.left = (t.x * r) + 'px'; st.top = (t.y * r) + 'px'; st.width = (t.w * r) + 'px'; st.height = (t.h * r) + 'px';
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

  /** (px, py): the point of the screen that stays put; (qx, qy): where it ends up (a pinch that also moves). */
  setScale(s, px = this.box.clientWidth / 2, py = this.box.clientHeight / 2, qx = px, qy = py) {
    const next = Math.max(this.opts.minScale, Math.min(this.opts.maxScale, s));
    if (!this.pages.length || Math.abs(next - this.scale) < 1e-9) return;
    const a = this.anchorAt(px, py);
    this.scale = next;
    // what is being drawn at the old zoom is of no use now: stop it, so the worker is free for the new one (the old pictures stay, stretched, until then)
    for (const p of this.pages) if (p.job || p.task) { p.token++; p.task?.cancel?.(); p.task = null; p.job = null; }
    this.layout(); this.restore(a, qx, qy);
    this.schedule();
  }
  zoomBy(f, px, py, qx, qy) { this.setScale(this.scale * f, px, py, qx, qy); }
  /** No new drawing for `ms` (while a pinch or wheel is still zooming). */
  hold(ms) { this.holdUntil = now() + ms; clearTimeout(this.timer); this.timer = setTimeout(() => this.schedule(), ms + 10); }

  // ---------- fingers ----------
  dbl(cx, cy) { const r = this.box.getBoundingClientRect(), fit = this.fitScale(this.pages[this.page - 1] || this.pages[0]); this.zoomBy(this.scale >= fit * 3.9 ? fit / this.scale : 2, cx - r.left, cy - r.top); }
  stopFling() { if (this.fling) { (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout)(this.fling); this.fling = 0; } }
  down(e) {
    if (e.pointerType === 'mouse' && e.button) return;
    this.stopFling(); this.vel = null;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: now() });
    if (this.pointers.size > 1) this.tap = null;
  }
  move(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const x = e.clientX, y = e.clientY, t = now();
    if (this.pointers.size === 2) {
      const other = [...this.pointers.entries()].find(([id]) => id !== e.pointerId)[1], r = this.box.getBoundingClientRect();
      const d0 = Math.hypot(p.x - other.x, p.y - other.y), d1 = Math.hypot(x - other.x, y - other.y);
      if (d0 > 0 && d1 > 0) this.zoomBy(d1 / d0, (p.x + other.x) / 2 - r.left, (p.y + other.y) / 2 - r.top, (x + other.x) / 2 - r.left, (y + other.y) / 2 - r.top);
      this.vel = null;
    } else if (this.pointers.size === 1 && e.pointerType !== 'mouse') {
      // one finger: pan (a mouse scrolls with its wheel / scrollbars instead)
      this.box.scrollLeft -= x - p.x; this.box.scrollTop -= y - p.y;
      const dt = Math.max(1, t - (p.t || p.t0)); this.vel = { vx: (x - p.x) / dt, vy: (y - p.y) / dt, t };
    }
    p.x = x; p.y = y; p.t = t;
  }
  up(e, cancelled) {
    const p = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    if (!p) return;
    const t = now();
    if (!cancelled && this.pointers.size === 0 && e.pointerType !== 'mouse') {
      const moved = Math.hypot(e.clientX - p.x0, e.clientY - p.y0);
      if (moved < 10 && t - p.t0 < 300) {
        // a tap; two quick ones are a double-tap
        if (this.tap && t - this.tap.t < 350 && Math.hypot(e.clientX - this.tap.x, e.clientY - this.tap.y) < 40) { this.tap = null; this.dtAt = t; this.dbl(e.clientX, e.clientY); }
        else this.tap = { t, x: e.clientX, y: e.clientY };
      } else {
        this.tap = null;
        const v = this.vel; this.vel = null;
        if (v && t - v.t < 80 && Math.hypot(v.vx, v.vy) > 0.3) this.flingFrom(v.vx, v.vy);
      }
    }
    if (this.pointers.size < 2) this.schedule(); // a pinch is over: draw the sharp pictures
  }
  flingFrom(vx, vy) {
    let last = now();
    const step = () => {
      this.fling = 0;
      if (this.gone) return;
      const t = now(), dt = Math.min(50, t - last); last = t;
      this.box.scrollLeft -= vx * dt; this.box.scrollTop -= vy * dt;
      const k = Math.pow(0.95, dt / 16); vx *= k; vy *= k;
      if (Math.hypot(vx, vy) > 0.02) this.fling = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(step) : setTimeout(step, 16);
    };
    this.fling = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(step) : setTimeout(step, 16);
  }

  goTo(n) {
    const p = this.pages[Math.max(1, Math.min(this.numPages, n)) - 1];
    if (p) this.box.scrollTop = p.y - this.opts.pad;
    this.schedule();
  }

  // ---------- drawing the pages that are on the screen ----------
  /** Soon (not on every scroll event): work out what is on the screen and draw what is missing. `now`: this frame. */
  schedule(immediate) {
    if (this.gone) return;
    if (immediate) { this.update(); return; }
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
    if (this.pointers.size >= 2 || now() < this.holdUntil) return; // still zooming: the pictures are only stretched; the sharp ones are drawn when it stops
    const dpr = Math.min(this.opts.dprMax, (typeof window !== 'undefined' && window.devicePixelRatio) || 1), todo = [];
    for (const p of this.pages) {
      const near = p.y < v.y + v.h * 1.5 && p.y + p.ch > v.y - v.h; // the screen, a screen's height above it and half a screen below
      if (!near) { if (p.drawn || p.job || p.canvas) this.clear(p); continue; }
      const need = _tile({ x: p.x, y: p.y, w: p.cw, h: p.ch }, v, dpr, 0, this.opts.maxPixels * this.mem);
      if (!need) continue;
      if (p.drawn && p.drawn.scale === this.scale && covers(p.tile, need)) continue; // already sharp where it is needed
      if (p.job && p.job.scale === this.scale && covers(p.job.tile, need)) continue; // being drawn right now
      if (p.error && p.error.scale === this.scale) continue; // failed at this zoom: not again and again
      todo.push({ p, d: Math.abs(p.y + p.ch / 2 - (v.y + v.h / 2)) });
    }
    todo.sort((a, b) => a.d - b.d); // what is in the middle of the screen first
    for (const { p } of todo) this.draw(p, _tile({ x: p.x, y: p.y, w: p.cw, h: p.ch }, v, dpr, 0.5, this.opts.maxPixels * this.mem));
  }
  clear(p) {
    p.token++; p.task?.cancel?.(); p.task = null; p.job = null; p.drawn = null; p.tile = null; p.canvas = null; p.error = null;
    p.el.replaceChildren();
    // only now that the page is off the screen: pdf.js keeps what it has read of a page's contents until told to let go, and re-reading a big plan for every tile is what makes it slow
    try { p.pg?.cleanup?.(); } catch { /* gone */ }
    p.pg = null;
  }
  async draw(p, tile) {
    if (!tile) return;
    const token = ++p.token, scale = this.scale;
    p.task?.cancel?.(); p.job = { scale, tile };
    try {
      const page = await this.pdf.getPage(p.n);
      if (token !== p.token || this.gone) return;
      p.pg = page;
      const ds = scale * tile.dpr, vp = page.getViewport({ scale: ds });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(tile.w * tile.dpr)); canvas.height = Math.max(1, Math.round(tile.h * tile.dpr));
      canvas.style.cssText = `position:absolute;left:${tile.x}px;top:${tile.y}px;width:${tile.w}px;height:${tile.h}px`;
      const ctx = canvas.getContext('2d');
      if (!ctx) { this.lessMemory(p); return; } // the browser would not give a canvas this size: try again with smaller pictures
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      const task = page.render({ canvasContext: ctx, canvas, viewport: vp, transform: [1, 0, 0, 1, -tile.x * tile.dpr, -tile.y * tile.dpr] });
      p.task = task;
      await task.promise;
      if (token !== p.token || this.gone) return;
      p.el.replaceChildren(canvas); // the new picture replaces the old one only now it is finished: no flash of white
      p.canvas = canvas; p.tile = tile; p.drawn = { scale }; p.job = null; p.task = null; p.error = null;
      // (no page.cleanup() here: it would throw away the page's parsed contents, and the next tile or zoom would parse a big plan all over again)
      this.markFirst();
    } catch (e) {
      if (e?.name !== 'RenderingCancelledException' && token === p.token) {
        if (/memory|alloc|canvas|size/i.test(String(e?.message)) && this.mem > 0.15) { this.lessMemory(p); return; }
        p.job = null; p.task = null; p.error = { scale, e }; this.markFirst();
      }
    }
  }
  /** Out of canvas memory: halve what each picture may use, drop the other pages' pictures, and draw this one again. */
  lessMemory(p) {
    p.job = null; p.task = null;
    if (this.mem <= 0.15) { p.error = { scale: this.scale, e: new Error('The browser has no memory for this page.') }; this.markFirst(); return; }
    this.mem /= 2;
    for (const q of this.pages) if (q !== p && q.canvas) { q.token++; q.task?.cancel?.(); q.job = null; q.drawn = null; q.tile = null; q.canvas = null; q.el.replaceChildren(); }
    this.schedule();
  }

  destroy() {
    this.gone = true; this.stopFling(); clearTimeout(this.timer); this.markFirst();
    (this.offs || []).forEach(f => f()); this.ro?.disconnect();
    for (const p of this.pages) p.task?.cancel?.();
    pdf_close(this.pdf);
    this.box.replaceChildren();
  }
}
