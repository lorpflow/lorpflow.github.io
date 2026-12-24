// PDF files, DWG drawings and pictures inside the document viewer (an attachment of an email). Rust shows the pane (`#docs-media`) and calls `media_open`; this builds the toolbar,
// mounts the viewer (pdfview.js / dwgview.js, which load their libraries from vendor/ the first time) and tears it down again in `media_close`.
import { PdfViewer } from './pdfview.js';
import { dwg_open, DwgViewer, dwg_summary } from './dwgview.js';
import { View3d } from './dwg3d.js';
import { ImageZoom } from './imgzoom.js'; // (also: pictures in an opened email, tap for full screen)
import './docframe.js'; // (the email frame is swapped, not navigated, so Back is one press)

let cur = null, token = 0;
const $ = id => document.getElementById(id);
/** For tests: the viewer on show. */
export function _current() { return cur; }

function button(label, title, on) {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = label; b.title = title; b.setAttribute('aria-label', title);
  b.addEventListener('click', on);
  return b;
}

/** Closes whatever is open (also while it is still loading: it is thrown away when it arrives). */
export function media_close() {
  token++;
  if (cur) { try { cur.destroy(); } catch { /* already gone */ } cur = null; }
  const box = $('docs-media');
  if (box) box.replaceChildren();
}

const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', tif: 'image/tiff', tiff: 'image/tiff' };

const isTiff = (b, name) => /\.tiff?$/i.test(name) || (b[0] === 0x49 && b[1] === 0x49 && b[2] === 42 && b[3] === 0) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && b[3] === 42);

/** The zoomable pane both picture viewers share: its toolbar, Save for the file as it is, and `show(url)` to put a picture in it. */
function picturePane(bar, view, bytes, name) {
  const file = URL.createObjectURL(new Blob([bytes], { type: TYPES[name.split('.').pop().toLowerCase()] || '' }));
  const label = document.createElement('span');
  label.className = 'dm-page';
  let zoom = null;
  const refit = () => zoom?.reset();
  window.addEventListener('resize', refit);
  return {
    label, file,
    save: button('Save', 'Save to this device', () => { const a = document.createElement('a'); a.href = file; a.download = name; a.click(); }),
    zoomButtons: () => [button('Fit', 'Fit to screen', refit), button('−', 'Zoom out', () => zoom?.zoomAt(1 / 1.5)), button('+', 'Zoom in', () => zoom?.zoomAt(1.5))],
    async show(url, mine) {
      const probe = new Image();
      probe.src = url;
      await probe.decode();
      if (mine !== token) return;
      view.className = 'dm-image';
      zoom ||= new ImageZoom(view, { pane: true, onScale: t => { label.textContent = t; } });
      zoom.show(url, probe.naturalWidth, probe.naturalHeight, name);
    },
    destroy() { window.removeEventListener('resize', refit); zoom?.destroy(); URL.revokeObjectURL(file); },
  };
}

/** A picture, zoomed like a PDF page. Save is kept, also for one this phone cannot draw (HEIC on Android). */
async function openPicture(bar, view, bytes, name, mine) {
  const pane = picturePane(bar, view, bytes, name);
  cur = pane;
  try { await pane.show(pane.file, mine); } catch {
    if (mine !== token) return '';
    bar.append(pane.save);
    return 'This phone cannot show this picture. Save keeps a copy.';
  }
  if (mine === token) bar.append(...pane.zoomButtons(), pane.save, pane.label);
  return '';
}

/** A TIFF (scanned plans): read by tiffworker.js a page at a time, shown like any picture, with ‹ › when there are more pages. */
async function openTiff(bar, view, bytes, name, mine) {
  const pane = picturePane(bar, view, bytes, name);
  const worker = new Worker(new URL('./tiffworker.js', import.meta.url));
  const ask = (msg, move) => new Promise((done, fail) => {
    worker.onmessage = e => (e.data.error ? fail(new Error(e.data.error)) : done(e.data));
    worker.onerror = () => fail(new Error('the TIFF reader did not start'));
    worker.postMessage(msg, move);
  });
  let shown = null;
  cur = { destroy() { worker.terminate(); pane.destroy(); if (shown) URL.revokeObjectURL(shown); } };
  const load = async n => {
    const { bmp } = await ask({ page: n });
    if (mine !== token) return;
    const url = URL.createObjectURL(new Blob([bmp], { type: 'image/bmp' }));
    await pane.show(url, mine);
    if (shown) URL.revokeObjectURL(shown);
    shown = url;
  };
  const problem = e => `Could not show this TIFF (${e.message}). Save keeps a copy.`;
  try {
    const copy = bytes.slice(); // (the worker takes it over; Save keeps the original)
    const { pages } = await ask({ open: copy, base: new URL('vendor/', document.baseURI).href }, [copy.buffer]);
    await load(0);
    if (mine !== token) return '';
    bar.append(...pane.zoomButtons(), pane.save);
    if (pages > 1) {
      let at = 0, busy = false;
      const count = document.createElement('span');
      count.textContent = `1 / ${pages}`; count.setAttribute('aria-live', 'polite');
      const turn = async by => {
        const n = at + by;
        if (busy || n < 0 || n >= pages) return;
        busy = true; count.textContent = '…';
        const status = $('docs-status');
        try { await load(n); at = n; if (status) status.textContent = ''; } catch (e) { if (status) status.textContent = problem(e); }
        busy = false; count.textContent = `${at + 1} / ${pages}`;
      };
      const pager = document.createElement('span');
      pager.className = 'dm-pager';
      pager.append(button('‹', 'Previous page', () => turn(-1)), count, button('›', 'Next page', () => turn(1)));
      bar.append(pager);
    }
    bar.append(pane.label);
    return '';
  } catch (e) {
    if (mine !== token) return '';
    bar.append(pane.save);
    return problem(e);
  }
}

/**
 * Opens a PDF, DWG or picture (`kind` = 'pdf' | 'dwg' | 'image') in the pane. `bytes`: a Uint8Array. The pane must already be on screen (the viewers measure it).
 * Resolves to a line for the status area ('' = nothing to say); rejects with a message that can be shown as it is.
 */
export async function media_open(kind, bytes, name = '') {
  media_close();
  const mine = token, box = $('docs-media');
  if (!box) throw new Error('The viewer is not on this page.');
  const bar = document.createElement('div'), view = document.createElement('div');
  bar.id = 'docs-media-bar'; view.id = 'docs-media-view';
  box.replaceChildren(bar, view);
  try {
    if (kind === 'image') return await (isTiff(bytes, name) ? openTiff : openPicture)(bar, view, bytes, name, mine);
    if (kind === 'pdf') {
      const label = document.createElement('span');
      label.className = 'dm-page'; label.setAttribute('aria-live', 'polite');
      const v = new PdfViewer(view, { onPage: (n, total) => { label.textContent = `${n} / ${total}`; } });
      bar.append(button('Fit', 'Fit to width', () => v.fitWidth()), button('−', 'Zoom out', () => v.zoomBy(1 / 1.5)), button('+', 'Zoom in', () => v.zoomBy(1.5)), label);
      cur = v;
      const pages = await v.open(bytes);
      if (mine !== token) { v.destroy(); return ''; }
      label.textContent = `${v.page} / ${pages}`;
      return '';
    }
    if (kind === 'dwg') {
      const scene = await dwg_open(bytes);
      if (mine !== token) return '';
      const v = new DwgViewer(view, scene), panel = document.createElement('div');
      panel.className = 'dm-layers'; panel.hidden = true;
      const fill = () => {
        panel.replaceChildren(...v.layers().map(l => {
          const row = document.createElement('label'), box = document.createElement('input'), sw = document.createElement('span');
          box.type = 'checkbox'; box.checked = l.visible; box.addEventListener('change', () => v.setLayerVisible(l.name, box.checked));
          sw.className = 'dm-swatch'; sw.style.background = l.color;
          row.append(box, sw, document.createTextNode(' ' + l.name));
          return row;
        }));
      };
      let three = null; // the 3D view, while it is up (Fit and zoom then act on it)
      const on = () => three || v, off = () => new Set(v.layers().filter(l => !l.visible).map(l => l.name));
      bar.append(button('Fit', 'Fit the drawing', () => on().fit()), button('−', 'Zoom out', () => on().zoomBy(1 / 1.5)), button('+', 'Zoom in', () => on().zoomBy(1.5)),
        button('Layers', 'Show or hide layers', () => { if (panel.hidden) fill(); panel.hidden = !panel.hidden; }));
      if (scene.three) { // only drawings that hold heights
        const b = button('3D', 'Show in 3D', () => {
          if (three) { three.destroy(); three = null; } else { three = new View3d(view, scene.three, off); }
          b.textContent = three ? '2D' : '3D';
        });
        bar.append(b);
        panel.addEventListener('change', () => three?.draw());
      }
      view.append(panel);
      const gone = v.destroy.bind(v);
      v.destroy = () => { three?.destroy(); gone(); }; // closing the file closes the 3D view too
      cur = v;
      return dwg_summary(scene);
    }
    throw new Error('This kind of file cannot be shown here.');
  } catch (e) {
    if (mine === token) media_close();
    throw e;
  }
}
