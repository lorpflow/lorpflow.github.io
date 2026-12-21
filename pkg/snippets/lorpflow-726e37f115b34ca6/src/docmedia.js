// PDF and DWG files inside the document viewer (an attachment of an email). Rust shows the pane (`#docs-media`) and calls `media_open`; this builds the toolbar,
// mounts the viewer (pdfview.js / dwgview.js, which load their libraries from vendor/ the first time) and tears it down again in `media_close`.
import { PdfViewer } from './pdfview.js';
import { dwg_open, DwgViewer, dwg_summary } from './dwgview.js';
import './imgzoom.js'; // (pictures in an opened email: tap for full screen)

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

/**
 * Opens a PDF or DWG (`kind` = 'pdf' | 'dwg') in the pane. `bytes`: a Uint8Array. The pane must already be on screen (the viewers measure it).
 * Resolves to a line for the status area ('' = nothing to say); rejects with a message that can be shown as it is.
 */
export async function media_open(kind, bytes) {
  media_close();
  const mine = token, box = $('docs-media');
  if (!box) throw new Error('The viewer is not on this page.');
  const bar = document.createElement('div'), view = document.createElement('div');
  bar.id = 'docs-media-bar'; view.id = 'docs-media-view';
  box.replaceChildren(bar, view);
  try {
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
      bar.append(button('Fit', 'Fit the drawing', () => v.fit()), button('−', 'Zoom out', () => v.zoomBy(1 / 1.5)), button('+', 'Zoom in', () => v.zoomBy(1.5)),
        button('Layers', 'Show or hide layers', () => { if (panel.hidden) fill(); panel.hidden = !panel.hidden; }));
      view.append(panel);
      cur = v;
      return dwg_summary(scene);
    }
    throw new Error('This kind of file cannot be shown here.');
  } catch (e) {
    if (mine === token) media_close();
    throw e;
  }
}
