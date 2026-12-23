// Viewing .dwg drawings. Used by docmedia.js (an email's DWG attachments open in the document viewer). LibreDWG is loaded from vendor/libredwg/ the first time.
//
//   const scene = await dwg_open(bytes);            // ArrayBuffer / Uint8Array of a .dwg file (loads the library the first time)
//   const view  = new DwgViewer(containerElement, scene);   // a canvas with drag / pinch / wheel / double-tap
//   view.fit(); view.zoomBy(2); view.setLayerVisible('Pegs', false); view.layers(); view.destroy();
//
// The DWG itself is read by LibreDWG (WebAssembly, GPL-3: see web/vendor/libredwg/LICENSE.txt). Its own "to SVG" converter stops at the first thing it does not
// know, so the drawing is built here entity by entity: one that cannot be drawn is counted in `scene.skipped` and the rest is still shown. Drawn in AutoCAD's
// draw order, the model and each paper layout, with line types and weights, hatch patterns, wipeouts, tables and leaders. Not drawn: 3D solids and regions, meshes, paper
// space layouts and viewports, the pictures in image references (their frames are). Everything is flattened onto the plan.
// Colours are the AutoCAD colour numbers on a white page (white / very light colours are darkened so they can be seen).

// ---------- loading the library ----------
import { _isDxf, _dxfDb } from './dxf.js';
import { _lines3d } from './dwg3d.js';
let libBase = null, loader = null, libP = null, makeWorker, startMs = 10000; // makeWorker: undefined = the real one (when there is one), null = none, or a function (tests)
/** Tests / other layouts: where `vendor/` is (a URL ending in /), or a function that returns the LibreDwg instance and the Dwg_File_Type enum. */
export function _setLib(x) { libP = null; if (typeof x === 'function') { loader = x; libBase = null; } else { libBase = x; loader = null; } }
/** Tests: what makes the worker (a function returning something with postMessage / terminate / onmessage / onerror), or null for none. */
export function _setWorker(f, ms) { makeWorker = f; if (ms !== undefined) startMs = ms; }
const vendorBase = () => libBase || (typeof document !== 'undefined' ? new URL('vendor/', document.baseURI).href : '');
async function loadLib(base) {
  const m = await import(/* webpackIgnore: true */ base + 'libredwg/dist/libredwg-web.js');
  return { ld: await m.LibreDwg.create(base + 'libredwg/wasm'), types: m.Dwg_File_Type };
}
async function lib() {
  return (libP ||= (async () => (loader ? loader() : loadLib(vendorBase())))().catch(e => { libP = null; throw e; }));
}

/** The scene for a drawing database, or a message saying why there is nothing to show. */
function drawn(db, version) {
  const scene = _withSheets(db);
  try { scene.three = _lines3d(db, _aciHex); } catch { /* the flat view still works */ }
  scene.version = version;
  if (!scene.count) { // a file that opened but gave nothing to draw (damaged, an empty drawing, or only things that are not drawn here)
    const skipped = Object.entries(scene.skipped).map(([t, n]) => `${t} ×${n}`).join(', ');
    throw new Error('Nothing in this drawing could be shown' + (skipped ? ` (not drawn here: ${skipped})` : '') + '.');
  }
  return scene;
}

/** Reads the bytes of a .dwg with an already loaded library and returns the scene (throws a message that can be shown). */
function read({ ld, types }, u8) {
  const buf = u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength ? u8.buffer : u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
  let dwg, db, version = '';
  try {
    dwg = ld.dwg_read_data(buf, types.DWG);
    if (!dwg) throw new Error('This drawing could not be read.');
    db = ld.convert(dwg);
    try { db.drawOrder = _drawOrder(ld, dwg); } catch { /* drawn in the order saved */ }
    try { version = ld.dwg_get_version_type(dwg)?.description || ''; } catch { /* not needed */ }
  } finally { if (dwg) try { ld.dwg_free(dwg); } catch { /* already gone */ } }
  return drawn(db, version);
}

/**
 * What the worker (dwgworker.js) runs: { buf, base } -> { scene } | { error } (the file cannot be shown: say so) | { infra, error } (the library could not be started here:
 * the page then tries it itself). Reading and building a big drawing takes seconds, and on the page's own thread that freezes everything, so it is done off to the side.
 */
export async function _job({ buf, base }) {
  const u8 = new Uint8Array(buf);
  if (_isDxf(u8)) try { return { scene: drawn(_dxfDb(u8), 'DXF') }; } catch (e) { return { error: String(e?.message || e) }; }
  let L;
  try { L = await loadLib(base); } catch (e) { return { infra: true, error: String(e?.message || e) }; }
  try { return { scene: read(L, new Uint8Array(buf)) }; } catch (e) { return { error: String(e?.message || e) }; }
}

function viaWorker(u8) {
  const make = makeWorker !== undefined ? makeWorker : (!loader && typeof Worker !== 'undefined' ? () => new Worker(new URL('./dwgworker.js', import.meta.url), { type: 'module' }) : null);
  if (!make) return null;
  return new Promise(resolve => {
    let w, timer = 0;
    const done = r => { clearTimeout(timer); try { w?.terminate?.(); } catch { /* gone */ } resolve(r); };
    try { w = make(); } catch { resolve(null); return; }
    // the worker says {ready} as soon as its script is running; one that never does (stuck loading, blocked) is given up on, and the page reads the file itself
    if (startMs) timer = setTimeout(() => done(null), startMs);
    w.onmessage = e => { if (e.data?.ready) { clearTimeout(timer); return; } done(e.data); };
    w.onerror = w.onmessageerror = () => done(null); // no module workers here, or the script did not load: read it on the page instead
    const copy = u8.slice(); // the worker gets this copy (and keeps it): the caller's bytes stay usable
    try { w.postMessage({ buf: copy.buffer, base: vendorBase() }, [copy.buffer]); } catch { done(null); }
  });
}

/** Reads a .dwg file and returns the scene to draw. Throws (with a message that can be shown) if the file cannot be read. */
export async function dwg_open(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (new TextDecoder().decode(u8.subarray(0, 2)) !== 'AC' && !_isDxf(u8)) throw new Error('This is not a DWG or DXF drawing.');
  const r = await viaWorker(u8);
  if (r && r.scene) return r.scene;
  if (r && r.error && !r.infra) throw new Error(r.error);
  return _isDxf(u8) ? drawn(_dxfDb(u8), 'DXF') : read(await lib(), u8); // no worker (or it could not start the library): on the page itself
}

/** AutoCAD's DRAWORDER, from the SORTENTSTABLE objects (type 715): entity handle -> the handle it is sorted as. The converter does not give these. */
export function _drawOrder(ld, dwg) {
  const order = new Map(), n = ld.dwg_get_num_objects(dwg);
  for (let i = 0; i < n; i++) {
    const o = ld.dwg_get_object(dwg, i);
    if (!o || ld.dwg_object_get_fixedtype(o) !== 715) continue;
    const t = ld.dwg_object_to_object_tio(o), num = ld.dwg_dynapi_entity_data(t, 'num_ents');
    if (!num) continue;
    const refs = k => ld.dwg_ptr_to_object_ref_array(ld.dwg_dynapi_entity_data(t, k), num);
    const ents = refs('ents'), keys = refs('sort_ents');
    ents.forEach((r, j) => {
      const key = Number(keys[j]?.absolute_ref || keys[j]?.handleref?.value || 0);
      if (r?.absolute_ref && key) order.set(r.absolute_ref.toString(16).toUpperCase(), key);
    });
  }
  return order;
}

// ---------- colours ----------
const HEX = n => '#' + [n >> 16 & 255, n >> 8 & 255, n & 255].map(v => v.toString(16).padStart(2, '0')).join('');
function aciRgb(i) {
  if (i >= 1 && i <= 9) return [[255, 0, 0], [255, 255, 0], [0, 255, 0], [0, 255, 255], [0, 0, 255], [255, 0, 255], [255, 255, 255], [128, 128, 128], [192, 192, 192]][i - 1];
  if (i >= 250 && i <= 255) { const g = [51, 91, 132, 173, 214, 255][i - 250]; return [g, g, g]; }
  if (i < 10 || i > 249) return [255, 255, 255];
  const hue = Math.floor((i - 10) / 10) * 15, k = (i - 10) % 10, v = [255, 204, 153, 127, 76][k >> 1], sat = k % 2 ? 0.5 : 1;
  const f = n => { const kk = (n + hue / 60) % 6; return Math.max(0, Math.min(1, Math.min(kk, 4 - kk))); };  // HSV -> RGB with S = sat, V = v
  return [f(5), f(3), f(1)].map(c => Math.floor(v * (1 - sat * c)));
}
const onWhite = (r, g, b) => { const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255, k = lum > 0.5 ? 0.5 / lum : 1; return HEX(Math.floor(r * k) << 16 | Math.floor(g * k) << 8 | Math.floor(b * k)); };
/** A true colour (0xRRGGBB) on the white page: white is black, as colour 7 is. */
export const _rgbHex = c => (c === 0xffffff ? '#000000' : onWhite(c >> 16 & 255, c >> 8 & 255, c & 255));
/** The colour a drawing colour number is drawn in on a white page: 7 (white / black) is black, and very light colours are darkened so they can be seen. */
export function _aciHex(i) {
  const n = Math.abs(i);
  if (n === 7) return '#000000';
  return onWhite(...aciRgb(n));
}

// ---------- geometry helpers ----------
const TAU = Math.PI * 2, STEP = 0.04; // radians between the points of a curve
const ID = [1, 0, 0, 1, 0, 0];
/** The transform that applies `inner` first, then `outer` ([a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f). */
export function _mul(outer, inner) {
  const [a1, b1, c1, d1, e1, f1] = outer, [a2, b2, c2, d2, e2, f2] = inner;
  return [a1 * a2 + c1 * b2, b1 * a2 + d1 * b2, a1 * c2 + c1 * d2, b1 * c2 + d1 * d2, a1 * e2 + c1 * f2 + e1, b1 * e2 + d1 * f2 + f1];
}
const apply = (M, x, y) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]];
const finite = (...v) => v.every(Number.isFinite);

/** Points along an arc (counter-clockwise from a0 to a1), end points included. */
export function _arc(cx, cy, r, a0, a1) {
  let sweep = a1 - a0;
  while (sweep <= 0) sweep += TAU;
  if (sweep > TAU) sweep = TAU;
  const n = Math.max(4, Math.ceil(sweep / STEP)), out = [];
  for (let i = 0; i <= n; i++) { const a = a0 + sweep * i / n; out.push(cx + r * Math.cos(a), cy + r * Math.sin(a)); }
  return out;
}
/** The points of a polyline through `v` ([{x, y, bulge}]), the segments with a bulge drawn as arcs. */
export function _poly(v, closed) {
  const out = [], n = v.length;
  for (let i = 0; i < n; i++) {
    const p = v[i], q = v[(i + 1) % n];
    out.push(p.x, p.y);
    if ((i < n - 1 || closed) && p.bulge && finite(p.bulge) && (p.x !== q.x || p.y !== q.y)) {
      // The bulge is tan(a quarter of the angle the arc turns through): positive turns counter-clockwise, negative clockwise.
      // The centre is on the chord's perpendicular bisector, r cos(theta / 2) from the chord's middle (to the left of p -> q for a positive bulge).
      const d = Math.hypot(q.x - p.x, q.y - p.y), theta = 4 * Math.atan(p.bulge), r = d / (2 * Math.sin(Math.abs(theta) / 2));
      const off = r * Math.cos(theta / 2) * Math.sign(p.bulge), cx = (p.x + q.x) / 2 - (q.y - p.y) / d * off, cy = (p.y + q.y) / 2 + (q.x - p.x) / d * off;
      const a0 = Math.atan2(p.y - cy, p.x - cx), steps = Math.max(2, Math.ceil(Math.abs(theta) / STEP));
      for (let k = 1; k < steps; k++) { const a = a0 + theta * k / steps; out.push(cx + r * Math.cos(a), cy + r * Math.sin(a)); }
    }
  }
  if (closed && out.length >= 4) out.push(out[0], out[1]);
  return out;
}
/** The same points in the opposite order. */
const reversed = pts => { const out = []; for (let i = pts.length - 2; i >= 0; i -= 2) out.push(pts[i], pts[i + 1]); return out; };
/** A smooth curve through the points (Catmull-Rom): for splines that only have fit points. */
export function _through(pts) {
  const n = pts.length;
  if (n < 3) return pts.flatMap(p => [p.x, p.y]);
  const out = [], at = i => pts[Math.max(0, Math.min(n - 1, i))];
  for (let i = 0; i < n - 1; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    for (let k = 0; k < 12; k++) {
      const t = k / 12, t2 = t * t, t3 = t2 * t, f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push(f(p0.x, p1.x, p2.x, p3.x), f(p0.y, p1.y, p2.y, p3.y));
    }
  }
  out.push(pts[n - 1].x, pts[n - 1].y);
  return out;
}
/** A B-spline through its control points (de Boor), or null if the knots do not fit. */
export function _bspline(deg, knots, pts) {
  const n = pts.length;
  if (deg < 1 || n < deg + 1 || knots.length !== n + deg + 1) return null;
  const t0 = knots[deg], t1 = knots[n], out = [], steps = Math.max(8, Math.min(2000, n * 12));
  for (let s = 0; s <= steps; s++) {
    const t = s === steps ? t1 : t0 + (t1 - t0) * s / steps;
    let k = deg;
    while (k < n - 1 && t >= knots[k + 1]) k++;
    const d = pts.slice(k - deg, k + 1).map(p => [p.x, p.y]);
    for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) {
      const i = j + k - deg, den = knots[i + deg - r + 1] - knots[i], a = den ? (t - knots[i]) / den : 0;
      d[j] = [(1 - a) * d[j - 1][0] + a * d[j][0], (1 - a) * d[j - 1][1] + a * d[j][1]];
    }
    out.push(d[deg][0], d[deg][1]);
  }
  return out;
}

// ---------- text ----------
/** The words of a TEXT / MTEXT string without the formatting codes (\P is a line break, {\fArial;..} is dropped, %%d is a degree sign ...). */
export function _plain(s) {
  if (typeof s !== 'string') return [''];
  const t = s.replace(/\\p[xilqt][^;]*;/g, '').replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%[cC]/g, '⌀').replace(/%%%/g, '%')
    .replace(/\\\\/g, '\u0001').replace(/\\\{/g, '\u0002').replace(/\\\}/g, '\u0003')   // an escaped backslash, { and } are kept as they are
    .replace(/\\[Pp]/g, '\n').replace(/\\~/g, ' ')
    .replace(/\\S([^;^/#]*)[\^/#]([^;]*);/g, '$1/$2')                                      // stacked fractions: a/b
    .replace(/\\[fFCcHhQqWwAaTt][^;]*;/g, '').replace(/\\[LlOoKk]/g, '')                      // font, colour, height ... and underline / overline switches
    .replace(/[{}]/g, '').replace(/\u0002/g, '{').replace(/\u0003/g, '}').replace(/\u0001/g, '\\');
  return t.split('\n');
}

// ---------- line weights, line types, hatch patterns ----------
const LW = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211]; // hundredths of a mm, as a DWG numbers them
const lwPx = code => Math.min(8, Math.max(1, (LW[code] ?? 25) * 0.0378));
/** A line type as canvas dashes [dash, gap, ...] in drawing units (a dot is a dash of 0), or null for a solid line. */
export function _dashes(pattern) {
  const out = [];
  for (const { elementLength: n } of pattern || []) {
    const gap = n < 0;
    if (!out.length && gap) continue;
    if ((out.length % 2 === 1) === gap) out.push(Math.abs(n)); else out[out.length - 1] += Math.abs(n);
  }
  if (out.length % 2) out.push(0);
  return out.some((v, i) => i % 2 && v > 0) ? out : null;
}
/** The strokes of a pattern hatch, [x0, y0, x1, y1, ...], clipped to `loops` (even-odd); null if there would be more than `max`. */
export function _hatchLines(loops, defs, max = 6000) {
  const out = [];
  for (const d of defs) {
    const c = Math.cos(d.angle), sn = Math.sin(d.angle), { x: ox, y: oy } = d.offset, { x: bx, y: by } = d.base;
    const gap = oy * c - ox * sn, along = ox * c + oy * sn; // across and along the lines, from one line to the next
    if (!finite(gap, along, bx, by) || Math.abs(gap) < 1e-9) continue;
    let lo = Infinity, hi = -Infinity;
    const local = loops.map(l => { const q = []; for (let i = 0; i < l.length; i += 2) { const x = l[i] - bx, y = l[i + 1] - by, v = y * c - x * sn; q.push(x * c + y * sn, v); lo = Math.min(lo, v); hi = Math.max(hi, v); } return q; });
    const k0 = Math.ceil(Math.min(lo / gap, hi / gap)), k1 = Math.floor(Math.max(lo / gap, hi / gap));
    if (!(k1 - k0 <= max)) return null;
    const dashes = d.dashLengths || [], period = dashes.reduce((a, n) => a + Math.abs(n), 0);
    const emit = (u0, u1, v) => out.push(bx + u0 * c - v * sn, by + u0 * sn + v * c, bx + u1 * c - v * sn, by + u1 * sn + v * c);
    for (let k = k0; k <= k1; k++) {
      const v = k * gap, cuts = [];
      for (const q of local) for (let i = 0; i < q.length; i += 2) {
        const j = (i + 2) % q.length;
        if ((q[i + 1] > v) !== (q[j + 1] > v)) cuts.push(q[i] + (v - q[i + 1]) / (q[j + 1] - q[i + 1]) * (q[j] - q[i]));
      }
      cuts.sort((a, b) => a - b);
      for (let i = 0; i + 1 < cuts.length; i += 2) {
        const a = cuts[i], b = cuts[i + 1];
        if (!period) emit(a, b, v);
        else {
          if ((b - a) / period * dashes.length > max) return null;
          let u = k * along + Math.floor((a - k * along) / period) * period;
          while (u < b) for (const n of dashes) {
            const end = u + Math.abs(n);
            if (n >= 0 && end >= a && u <= b) emit(Math.max(u, a), Math.min(Math.max(end, u + period * 0.01), b), v);
            u = end;
          }
        }
        if (out.length > max * 4) return null;
      }
    }
  }
  return out;
}

// ---------- the scene ----------
const KINDS = { STROKE: 0, FILL: 1, TEXT: 2, POINT: 3, LINES: 4, ENDLESS: 5, VIEW: 6 };
/** Text written along a line type (a letter on a fence line), placed within each repeat of its dashes. */
const _along = pattern => { let at = 0; const out = []; for (const e of pattern || []) { at += Math.abs(e.elementLength); if (e.elementTypeFlag & 2 && e.text) out.push({ at, s: e.text, h: e.scale || 1 }); } return out.length && at > 0 ? { period: at, out } : null; };
/**
 * Turns the library's database into what is drawn: { items, layers, bounds, skipped, count }.
 * items: { k: kind, layer, color, b: [minx, miny, maxx, maxy], ... } in drawing coordinates, blocks already placed.
 *   STROKE: p = [x0, y0, x1, y1, ...]   FILL: loops = [[x0, y0, ...], ...] (filled even-odd)   TEXT: x, y, h, rot, lines, ha, va   POINT: x, y
 */
export function _scene(db, space) { // `space`: the handle of a paper-space block; left out for the model
  const layerList = (db?.tables?.LAYER?.entries || []).map(l => ({ name: String(l.name), aci: Number.isFinite(l.colorIndex) ? l.colorIndex : 7, visible: !(l.off || l.frozen || l.colorIndex < 0) }));
  const layers = new Map(layerList.map((l, i) => {
    const t = db.tables.LAYER.entries[i], rgb = !(l.aci >= 1 && l.aci <= 255) && Number.isFinite(t.color); // a true-colour layer
    return [l.name, { ...l, ltype: t.lineType, lw: t.lineweight, color: rgb ? _rgbHex(t.color) : _aciHex(l.aci) }];
  }));
  const blocks = new Map((db?.tables?.BLOCK_RECORD?.entries || []).map(b => [String(b.name).toUpperCase(), b]));
  const items = [], skipped = {};
  let count = 0;
  const skip = t => { skipped[t] = (skipped[t] || 0) + 1; };
  const layerEntry = name => {
    if (!layers.has(name)) layers.set(name, { name, aci: 7, color: _aciHex(7), visible: true });
    return layers.get(name);
  };

  const add = (it, pts) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < pts.length; i += 2) { const x = pts[i], y = pts[i + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (!finite(x0, y0, x1, y1)) return;
    it.b = [x0, y0, x1, y1];
    items.push(it); count++;
  };
  const place = (M, pts) => { const out = new Array(pts.length); for (let i = 0; i < pts.length; i += 2) { const [x, y] = apply(M, pts[i], pts[i + 1]); out[i] = x; out[i + 1] = y; } return out; };

  // ctx: { layer, color } of the block insert being drawn (what "layer 0" and "by block" mean inside it), depth: how many blocks deep
  const ltypes = new Map((db?.tables?.LTYPE?.entries || []).map(t => [String(t.name).toUpperCase(), _dashes(t.pattern)]));
  const byHandle = new Map((db?.tables?.BLOCK_RECORD?.entries || []).map(b => [b.handle, b]));
  const along = new Map((db?.tables?.LTYPE?.entries || []).map(t => [String(t.name).toUpperCase(), _along(t.pattern)]));
  const ltScale = db?.header?.LTSCALE > 0 ? db.header.LTSCALE : 1, arrow = (db?.header?.DIMASZ || 2.5) * (db?.header?.DIMSCALE || 1);
  const order = db?.drawOrder, rank = e => order.get(e.handle) ?? (parseInt(e.handle, 16) || 0);
  const ordered = list => (order?.size ? [...list].sort((a, b) => rank(a) - rank(b)) : list);
  // drawn mirrored when the entity's own Z axis points down (MIRROR in AutoCAD does this): its x coordinates run the other way
  const OWN_PLANE = new Set(['CIRCLE', 'ARC', 'LWPOLYLINE', 'POLYLINE2D', 'SOLID', 'TEXT', 'ATTRIB', 'ATTDEF', 'INSERT', 'HATCH']);
  const entity = (e, parent, ctx, depth) => {
    if (!e || e.isVisible === false) return;
    const ownLayer = e.layer === '0' && ctx.layer ? ctx.layer : String(e.layer ?? '0');
    const L = layerEntry(ownLayer);
    const ci = e.colorIndex, down = e.extrusionDirection?.z < 0;
    const M = down && OWN_PLANE.has(e.type) ? _mul(parent, [-1, 0, 0, 1, 0, 0]) : parent;
    const color = Number.isFinite(e.color) ? _rgbHex(e.color) : ci === 256 || ci === undefined ? L.color : ci === 0 ? (ctx.color || L.color) : _aciHex(ci);
    const base = { layer: ownLayer, color };
    const P = p => place(M, p), sc = Math.hypot(M[0], M[1]) || 1;
    const own = String(e.lineType || 'BYLAYER').toUpperCase(), ltype = own === 'BYLAYER' ? String(L.ltype || '').toUpperCase() : own === 'BYBLOCK' ? ctx.ltype : own;
    const code = e.lineweight === 29 || e.lineweight === undefined ? L.lw : e.lineweight === 30 ? ctx.lw : e.lineweight;
    const inside = { layer: ownLayer, color, ltype, lw: code }; // what "by block" means inside a block placed from here
    const dash = ltypes.get(ltype), pen = { w: lwPx(code) };
    if (dash) pen.d = dash.map(n => n * ltScale * (e.lineTypeScale || 1) * sc);
    const words = along.get(ltype), k = ltScale * (e.lineTypeScale || 1) * sc;
    if (words) pen.words = { period: words.period * k, out: words.out.map(t => ({ at: t.at * k, s: t.s, h: t.h * k })) };
    const draw = (pts, more) => { if (pts.length >= 4) { const q = P(pts); add({ k: KINDS.STROKE, ...base, ...pen, ...more, p: q }, q); } };
    const block = (blk, MM) => { for (const sub of ordered(blk.entities || [])) entity(sub, MM, inside, depth + 1); };
    const head = (tip, from, size) => { // an arrowhead at `tip`
      const dx = from.x - tip.x, dy = from.y - tip.y, n = Math.hypot(dx, dy);
      if (!(n > 0 && size > 0)) return;
      const x = tip.x + dx / n * size, y = tip.y + dy / n * size, hx = -dy / n * size / 6, hy = dx / n * size / 6;
      const q = P([tip.x, tip.y, x + hx, y + hy, x - hx, y - hy]);
      add({ k: KINDS.FILL, ...base, loops: [q] }, q);
    };
    const stroke = (pts, closed) => draw(closed ? pts.concat(pts.slice(0, 2)) : pts);
    const pt = p => p && finite(p.x, p.y);
    switch (e.type) {
      case 'LINE': if (pt(e.startPoint) && pt(e.endPoint)) draw([e.startPoint.x, e.startPoint.y, e.endPoint.x, e.endPoint.y]); break;
      case 'LWPOLYLINE': {
        const v = (e.vertices || []).filter(pt);
        draw(_poly(v, !!(e.flag & 512)), e.constantWidth > 0 ? { gw: e.constantWidth * sc } : null);
        break;
      }
      case 'CIRCLE': if (pt(e.center) && e.radius > 0) draw(_arc(e.center.x, e.center.y, e.radius, 0, TAU)); break;
      case 'ARC': if (pt(e.center) && e.radius > 0) draw(_arc(e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle)); break;
      case 'ELLIPSE': {
        const c = e.center, m = e.majorAxisEndPoint, r = e.axisRatio;
        if (!pt(c) || !pt(m) || !finite(r)) break;
        const mx = m.x, my = m.y, side = down ? -1 : 1, nx = -my * r * side, ny = mx * r * side;
        let a0 = Number.isFinite(e.startAngle) ? e.startAngle : 0, a1 = Number.isFinite(e.endAngle) ? e.endAngle : TAU;
        if (a1 <= a0) a1 += TAU;
        const n = Math.max(8, Math.ceil((a1 - a0) / STEP)), out = [];
        for (let i = 0; i <= n; i++) { const a = a0 + (a1 - a0) * i / n; out.push(c.x + mx * Math.cos(a) + nx * Math.sin(a), c.y + my * Math.cos(a) + ny * Math.sin(a)); }
        draw(out);
        break;
      }
      case 'SPLINE': {
        const cp = (e.controlPoints || []).filter(pt), fp = (e.fitPoints || []).filter(pt);
        let out = cp.length ? _bspline(e.degree, e.knots || [], cp) : null;
        if (!out) out = fp.length >= 2 ? _through(fp) : cp.flatMap(p => [p.x, p.y]);
        draw(out);
        break;
      }
      case 'SOLID': {
        const c = [e.corner1, e.corner2, e.corner4, e.corner3].filter(pt);
        if (c.length >= 3) { const q = P(c.flatMap(p => [p.x, p.y])); add({ k: KINDS.FILL, ...base, loops: [q] }, q); }
        break;
      }
      case '3DFACE': {
        const c = [e.corner1, e.corner2, e.corner3, e.corner4].filter(pt);
        if (c.length >= 3) stroke(c.flatMap(p => [p.x, p.y]), true);
        break;
      }
      case 'POINT': if (pt(e.position)) { const [x, y] = apply(M, e.position.x, e.position.y); add({ k: KINDS.POINT, ...base, x, y }, [x, y]); } break;
      case 'TEXT': case 'ATTRIB': case 'ATTDEF': {
        if (e.type === 'ATTDEF' && depth > 0) break;     // inside a block the tag is not shown, its value is (it comes with the insert)
        const t = e.type === 'TEXT' ? e : e.text;
        if (!t || (e.type === 'ATTRIB' && (e.flags & 1))) break; // (1: an invisible attribute)
        const aligned = t.halign || t.valign;
        const p = aligned && pt(t.endPoint) && (t.endPoint.x || t.endPoint.y) ? t.endPoint : t.startPoint;
        if (!pt(p)) break;
        text(base, M, p.x, p.y, t.textHeight || 2.5, t.rotation || 0, _plain(t.text).slice(0, 1),
          ['left', 'center', 'right', 'center', 'center', 'center'][t.halign || 0] || 'left', ['alphabetic', 'bottom', 'middle', 'top'][t.valign || 0] || 'alphabetic', { wf: t.xScale });
        break;
      }
      case 'MTEXT': {
        if (!pt(e.insertionPoint)) break;
        const ap = e.attachmentPoint || 1, rot = pt(e.direction) && (e.direction.x || e.direction.y) ? Math.atan2(e.direction.y, e.direction.x) : (e.rotation || 0);
        text(base, M, e.insertionPoint.x, e.insertionPoint.y, e.textHeight || 2.5, rot, _plain(e.text), ['left', 'center', 'right'][(ap - 1) % 3], ['top', 'middle', 'bottom'][Math.floor((ap - 1) / 3)] || 'top', { wrap: e.rectWidth, spacing: e.lineSpacing });
        break;
      }
      case 'HATCH': {
        const loops = [];
        for (const path of e.boundaryPaths || []) {
          if (path.vertices) { const v = _poly(path.vertices.filter(pt), true); if (v.length >= 6) loops.push(v); continue; }
          let cur = [];
          for (const ed of path.edges || []) {
            if (ed.type === 1 && pt(ed.start) && pt(ed.end)) cur.push(ed.start.x, ed.start.y, ed.end.x, ed.end.y);
            else if (ed.type === 2 && pt(ed.center)) {
              cur.push(...(ed.isCCW !== false ? _arc(ed.center.x, ed.center.y, ed.radius, ed.startAngle, ed.endAngle) : reversed(_arc(ed.center.x, ed.center.y, ed.radius, ed.endAngle, ed.startAngle))));
            } else if (ed.type === 3 && pt(ed.center) && pt(ed.end)) {
              const mx = ed.end.x, my = ed.end.y, r = ed.lengthOfMinorAxis, nx = -my * r, ny = mx * r;
              let a0 = ed.startAngle || 0, a1 = ed.endAngle ?? TAU;
              if (a1 <= a0) a1 += TAU;
              const n = Math.max(8, Math.ceil((a1 - a0) / STEP));
              for (let i = 0; i <= n; i++) { const a = a0 + (a1 - a0) * i / n; cur.push(ed.center.x + mx * Math.cos(a) + nx * Math.sin(a), ed.center.y + my * Math.cos(a) + ny * Math.sin(a)); }
            } else if (ed.type === 4) {
              const cps = (ed.controlPoints || []).filter(pt), out = _bspline(ed.degree, ed.knots || [], cps) || (ed.fitDatum || []).filter(pt).flatMap(p => [p.x, p.y]);
              cur.push(...out);
            } else skip('HATCH edge');
          }
          if (cur.length >= 6) loops.push(cur);
        }
        if (!loops.length) break;
        const placed = loops.map(P);
        if (e.solidFill) add({ k: KINDS.FILL, ...base, loops: placed }, placed.flat());
        else {
          const lines = e.definitionLines?.length ? _hatchLines(loops, e.definitionLines) : [];
          if (lines === null) add({ k: KINDS.FILL, ...base, loops: placed, alpha: 0.25 }, placed.flat()); // too fine to draw line by line: a tint
          else if (lines.length) { const q = P(lines); add({ k: KINDS.LINES, ...base, p: q }, q); }
          else for (const l of placed) add({ k: KINDS.STROKE, ...base, ...pen, p: l }, l); // no pattern kept: the outline
        }
        break;
      }
      case 'INSERT': {
        if (!pt(e.insertionPoint) || depth >= 8) { if (depth >= 8) skip('INSERT too deep'); break; }
        const blk = blocks.get(String(e.name).toUpperCase());
        const bp = blk?.basePoint || { x: 0, y: 0 };
        const sx = Number.isFinite(e.xScale) && e.xScale ? e.xScale : 1, sy = Number.isFinite(e.yScale) && e.yScale ? e.yScale : 1, rot = e.rotation || 0;
        const cos = Math.cos(rot), sin = Math.sin(rot), cols = Math.max(1, e.columnCount || 1), rows = Math.max(1, e.rowCount || 1);
        if (blk) {
          if (cols * rows > 10000) { skip('INSERT array too big'); }
          else for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
            const ox = c * (e.columnSpacing || 0), oy = r * (e.rowSpacing || 0);
            const T = [cos * sx, sin * sx, -sin * sy, cos * sy, e.insertionPoint.x + cos * ox - sin * oy, e.insertionPoint.y + sin * ox + cos * oy];
            const MM = _mul(M, _mul(T, [1, 0, 0, 1, -bp.x, -bp.y]));
            block(blk, MM);
          }
        } else skip('INSERT of a missing block');
        for (const a of e.attribs || []) entity(a, parent, inside, 1); // the attribute values sit in drawing coordinates, not in the block's
        break;
      }
      case 'DIMENSION': {
        const blk = e.name && blocks.get(String(e.name).toUpperCase()); // AutoCAD keeps what a dimension looks like in an anonymous block (*D3 ...)
        if (!blk || depth >= 8) { skip('DIMENSION'); break; }
        block(blk, M);
        break;
      }
      case 'WIPEOUT': { // hides what was drawn before it
        const o = e.position, u = e.uPixel, v = e.vPixel, size = e.imageSize;
        if (!pt(o) || !pt(u) || !pt(v) || !pt(size)) break;
        let c = (e.clippingBoundaryPath || []).filter(pt);
        if (c.length === 2) c = [c[0], { x: c[1].x, y: c[0].y }, c[1], { x: c[0].x, y: c[1].y }]; // a rectangle: two corners
        if (c.length < 3) c = [{ x: -0.5, y: -0.5 }, { x: size.x - 0.5, y: -0.5 }, { x: size.x - 0.5, y: size.y - 0.5 }, { x: -0.5, y: size.y - 0.5 }];
        const q = P(c.flatMap(p => { const a = p.x + 0.5, b = size.y - p.y - 0.5; return [o.x + u.x * a + v.x * b, o.y + u.y * a + v.y * b]; })); // the outline counts down from the top
        add({ k: KINDS.FILL, ...base, color: '#ffffff', loops: [q] }, q);
        break;
      }
      case 'ACAD_TABLE': { // AutoCAD keeps what a table looks like in an anonymous block, placed at its corner
        const blk = byHandle.get(e.blockRecordHandle) || blocks.get(String(e.name).toUpperCase()), o = e.startPoint;
        if (!blk || !pt(o) || depth >= 8) { skip('ACAD_TABLE'); break; }
        block(blk, _mul(M, [1, 0, 0, 1, o.x, o.y]));
        break;
      }
      case 'LEADER': {
        const v = (e.vertices || []).filter(pt);
        draw(v.flatMap(p => [p.x, p.y]));
        if (e.isArrowheadEnabled && v.length > 1) head(v[0], v[1], Math.min(arrow, Math.hypot(v[1].x - v[0].x, v[1].y - v[0].y) / 2));
        break;
      }
      case 'MULTILEADER': {
        for (const sec of e.leaderSections || []) {
          const end = sec.lastLeaderLinePointSet && pt(sec.lastLeaderLinePoint) ? sec.lastLeaderLinePoint : null, dv = sec.doglegVector;
          for (const line of sec.leaderLines || []) {
            const v = (line.vertices || []).filter(pt).concat(end ? [end] : []);
            draw(v.flatMap(p => [p.x, p.y]));
            if (v.length > 1) head(v[0], v[1], (e.arrowheadSize || arrow) * (e.contentScale || 1));
          }
          if (end && pt(dv) && sec.doglegLength > 0) draw([end.x, end.y, end.x + dv.x * sec.doglegLength, end.y + dv.y * sec.doglegLength]);
        }
        const at = e.textAnchor;
        if (e.hasMText && pt(at)) text(base, M, at.x, at.y, e.textHeight || 2.5, e.textRotation || 0, _plain(e.textContent), ['left', 'center', 'right'][e.textAlignmentType] || 'left', 'top', { wrap: e.textWidth });
        else if (e.hasBlock) {
          const c = e.blockContent, blk = c && byHandle.get(c.blockContentId), o = c?.position;
          if (!blk || !pt(o) || depth >= 8) { skip('MULTILEADER block'); break; }
          const co = Math.cos(c.rotation || 0), si = Math.sin(c.rotation || 0), sx = c.scale?.x || 1, sy = c.scale?.y || 1;
          block(blk, _mul(M, [sx * co, sx * si, -sy * si, sy * co, o.x, o.y]));
        }
        break;
      }
      case 'POLYLINE2D': case 'POLYLINE3D': {
        const v = e.vertices || [], m = e.meshMVertexCount, n = e.meshNVertexCount;
        if (e.flag & 64) { // polyface: corner points, then faces naming them from 1 (a minus hides that edge)
          const at = v.filter(p => p.flag & 64);
          for (const face of v.filter(p => p.flag & 128 && !(p.flag & 64))) {
            const ids = [0, 1, 2, 3].map(i => face['polyfaceIndex' + i]).filter(Boolean);
            ids.forEach((id, i) => { const a = at[Math.abs(id) - 1], b = at[Math.abs(ids[(i + 1) % ids.length]) - 1]; if (id > 0 && a && b) draw([a.x, a.y, b.x, b.y]); });
          }
        } else if (e.flag & 16 && m > 1 && n > 1 && v.length >= m * n) { // a grid of m rows of n
          for (let i = 0; i < m; i++) draw(v.slice(i * n, i * n + n).flatMap(p => [p.x, p.y]));
          for (let j = 0; j < n; j++) draw(Array.from({ length: m }, (_, i) => v[i * n + j]).flatMap(p => [p.x, p.y]));
        } else if (e.flag & 80) skip(e.type + ' mesh');
        else draw(_poly(v.filter(x => pt(x) && !(x.flag & 16)), !!(e.flag & 1))); // (16: a control point of a fitted curve)
        break;
      }
      case 'MLINE': {
        const v = (e.vertices || []).filter(x => pt(x.vertex) && pt(x.miterDirection));
        for (let j = 0; j < (e.numberOfLines || 0); j++) {
          draw(v.flatMap(x => { const off = x.lines?.[j]?.segmentParams?.[0] || 0; return [x.vertex.x + x.miterDirection.x * off, x.vertex.y + x.miterDirection.y * off]; })
            .concat(e.flags & 2 && v.length ? [v[0].vertex.x + v[0].miterDirection.x * (v[0].lines?.[j]?.segmentParams?.[0] || 0), v[0].vertex.y + v[0].miterDirection.y * (v[0].lines?.[j]?.segmentParams?.[0] || 0)] : []));
        }
        break;
      }
      case 'RAY': case 'XLINE': {
        const o = e.firstPoint, d = e.unitDirection;
        if (!pt(o) || !pt(d)) break;
        const [x, y] = apply(M, o.x, o.y), dx = M[0] * d.x + M[2] * d.y, dy = M[1] * d.x + M[3] * d.y, n = Math.hypot(dx, dy);
        if (n > 0) add({ k: KINDS.ENDLESS, ...base, ...pen, x, y, dx: dx / n, dy: dy / n, ray: e.type === 'RAY' }, [x, y]);
        break;
      }
      case 'TOLERANCE': {
        const o = e.insertionPoint;
        if (pt(o)) text(base, M, o.x, o.y, db?.header?.DIMTXT || 2.5, 0, _plain(String(e.text).replace(/%%v/g, ' | ').replace(/\^J|\n/g, '\\P')), 'left', 'middle');
        break;
      }
      case 'IMAGE': { // the picture is a separate file that does not come with the drawing: its frame is shown
        const o = e.position, u = e.uPixel, v = e.vPixel, z = e.imageSize;
        if (!pt(o) || !pt(u) || !pt(v) || !pt(z)) break;
        const c = [[0, 0], [z.x, 0], [z.x, z.y], [0, z.y]].map(([a, b]) => [o.x + u.x * a + v.x * b, o.y + u.y * a + v.y * b]);
        draw([...c, c[0], c[2]].flat());
        draw([...c[1], ...c[3]]);
        break;
      }
      case 'VIEWPORT': break; // (paper space only)
      default: skip(String(e.type || 'unknown'));
    }
  };
  const text = (base, M, x, y, h, rot, lines, ha, va, more = {}) => {
    const [px, py] = apply(M, x, y), sc = Math.hypot(M[0], M[1]) || 1, c = Math.cos(rot), sn = Math.sin(rot);
    let ang = Math.atan2(M[1] * c + M[3] * sn, M[0] * c + M[2] * sn);
    if (M[0] * M[3] - M[1] * M[2] < 0) { ang += Math.PI; ha = ha === 'left' ? 'right' : ha === 'right' ? 'left' : ha; } // mirrored: kept readable, over the same place
    const lns = lines.filter(l => l.length || lines.length > 1);
    if (!lns.length) return;
    const hh = h * sc, wf = more.wf > 0 ? more.wf : 1, wrap = more.wrap > 0 ? more.wrap * sc : 0;
    const width = wrap || Math.max(...lns.map(l => l.length)) * hh * 0.85 * wf;
    add({ k: KINDS.TEXT, ...base, x: px, y: py, h: hh, rot: ang, lines: lns, ha, va, wf, wrap, spacing: more.spacing > 0 ? more.spacing : 1 }, [px, py, px + Math.cos(ang) * width, py + Math.sin(ang) * width]);
  };

  // model space only: paper-space sheets are not drawn over it (unless there is nothing else)
  const paper = new Set([...blocks].filter(([name]) => name.startsWith('*PAPER_SPACE')).map(([, br]) => br.handle).filter(Boolean));
  const all = db?.entities || [], model = all.filter(e => !paper.has(e.ownerBlockRecordSoftId));
  for (const e of ordered(space ? byHandle.get(space)?.entities || [] : model.length ? model : all)) {
    if (e.type === 'ATTRIB') continue;                  // (drawn with its INSERT)
    try { entity(e, ID, { layer: '', color: '' }, 0); } catch { skip('error in ' + e.type); }
  }
  let bounds = null;
  for (const it of items) bounds = bounds ? [Math.min(bounds[0], it.b[0]), Math.min(bounds[1], it.b[1]), Math.max(bounds[2], it.b[2]), Math.max(bounds[3], it.b[3])] : it.b.slice();
  return { items, layers: [...layers.values()], bounds, fitBounds: _robustBounds(items, bounds), skipped, count };
}

/** The part of the drawing to show first: all of it, unless a few strays far away (an entity left at 0,0 in a survey) would make the drawing tiny. */
export function _robustBounds(items, bounds) {
  if (!bounds || items.length < 20) return bounds;
  const xs = [], ys = [], stride = Math.max(1, Math.floor(items.length / 20000));
  for (let i = 0; i < items.length; i += stride) { const b = items[i].b; xs.push((b[0] + b[2]) / 2); ys.push((b[1] + b[3]) / 2); }
  xs.sort((a, b) => a - b); ys.sort((a, b) => a - b);
  const q = (a, f) => a[Math.min(a.length - 1, Math.max(0, Math.floor(a.length * f)))];
  const [x0, x1, y0, y1] = [q(xs, 0.03), q(xs, 0.97), q(ys, 0.03), q(ys, 0.97)], px = (x1 - x0) * 0.1 + 1e-9, py = (y1 - y0) * 0.1 + 1e-9;
  const core = [x0 - px, y0 - py, x1 + px, y1 + py];
  const area = b => Math.max(1e-9, (b[2] - b[0]) * (b[3] - b[1]));
  return area(bounds) > 25 * area(core) ? core : bounds;
}

/** A short description of what was read: for a status line. */
export function dwg_summary(scene) {
  const skipped = Object.entries(scene.skipped).map(([t, n]) => `${t} ×${n}`).join(', ');
  return `${scene.count} shapes on ${scene.layers.length} layers` + (scene.version ? ` (${scene.version})` : '') + (skipped ? `. Not shown: ${skipped}.` : '.');
}

// ---------- drawing ----------
/** The view: the drawing point at the middle of the canvas and how many pixels one drawing unit is. */
export function _fitView(bounds, w, h, margin = 16) {
  if (!bounds) return { cx: 0, cy: 0, zoom: 1 };
  const bw = Math.max(bounds[2] - bounds[0], 1e-9), bh = Math.max(bounds[3] - bounds[1], 1e-9);
  return { cx: (bounds[0] + bounds[2]) / 2, cy: (bounds[1] + bounds[3]) / 2, zoom: Math.max(1e-9, Math.min((w - 2 * margin) / bw, (h - 2 * margin) / bh)) };
}
/** Zooms by `f` keeping the drawing point under the screen point (px, py) where it is. */
export function _zoomAt(v, f, px, py, w, h) {
  const z = v.zoom * f, wx = v.cx + (px - w / 2) / v.zoom, wy = v.cy - (py - h / 2) / v.zoom;
  return { zoom: z, cx: wx - (px - w / 2) / z, cy: wy + (py - h / 2) / z };
}
const toScreen = (v, w, h, x, y) => [(x - v.cx) * v.zoom + w / 2, h / 2 - (y - v.cy) * v.zoom];

/** Draws the scene on a 2D canvas context of size w x h (CSS pixels; any pixel ratio is set on the context before). `hidden`: names of layers not shown. */
export function _draw(ctx, scene, v, w, h, hidden = new Set(), nested = false) {
  ctx.save();
  if (!nested) { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h); }
  ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.lineWidth = 1;
  const x0 = v.cx - w / 2 / v.zoom, x1 = v.cx + w / 2 / v.zoom, y0 = v.cy - h / 2 / v.zoom, y1 = v.cy + h / 2 / v.zoom;
  let open = null; // the colour of the path being collected: lines of one colour are drawn with one stroke()
  let pen = null;
  const flush = () => { if (open !== null) { [ctx.strokeStyle, ctx.lineWidth] = pen; ctx.setLineDash?.(pen[2]); ctx.stroke(); open = null; } };
  for (const it of scene.items) { // in draw order: later things cover earlier ones
    const b = it.b;
    if (hidden.has(it.layer)) continue;
    if (it.k === 2) { flush(); drawText(ctx, it, v, w, h, [x0, y0, x1, y1]); continue; }
    if (it.k === 6) { flush(); if (!nested) drawViewport(ctx, scene, it, v, w, h, hidden); continue; }
    if (it.k !== 5 && (b[2] < x0 || b[0] > x1 || b[3] < y0 || b[1] > y1)) continue;
    if (it.k === 0 || it.k === 4 || it.k === 5) {
      if (it.k === 0 && (b[2] - b[0]) * v.zoom < 0.4 && (b[3] - b[1]) * v.zoom < 0.4) continue; // smaller than a pixel
      const wide = Math.max(it.w || 1, (it.gw || 0) * v.zoom);
      let dash = it.d ? it.d.map(n => Math.max(1, n * v.zoom)) : [];
      if (it.d && it.d.reduce((a, n) => a + n, 0) * v.zoom < 4) dash = []; // too close together to see: solid
      const key = it.color + '|' + wide + '|' + dash;
      if (open !== key) { flush(); ctx.beginPath(); open = key; pen = [it.color, wide, dash]; }
      const move = (x, y) => ctx.moveTo(...toScreen(v, w, h, x, y)), line = (x, y) => ctx.lineTo(...toScreen(v, w, h, x, y));
      if (it.k === 5) {
        const far = (w + h) / v.zoom + Math.abs(v.cx - it.x) + Math.abs(v.cy - it.y);
        move(it.x - (it.ray ? 0 : it.dx * far), it.y - (it.ray ? 0 : it.dy * far));
        line(it.x + it.dx * far, it.y + it.dy * far);
      } else if (it.k === 4) {
        for (let i = 0; i < it.p.length; i += 4) { move(it.p[i], it.p[i + 1]); line(it.p[i + 2], it.p[i + 3]); }
      } else {
        move(it.p[0], it.p[1]);
        for (let i = 2; i < it.p.length; i += 2) line(it.p[i], it.p[i + 1]);
        if (it.words) drawWords(ctx, it, v, w, h);
      }
    } else if (it.k === 1) {
      flush();
      ctx.beginPath();
      for (const l of it.loops) {
        let [sx, sy] = toScreen(v, w, h, l[0], l[1]);
        ctx.moveTo(sx, sy);
        for (let i = 2; i < l.length; i += 2) { [sx, sy] = toScreen(v, w, h, l[i], l[i + 1]); ctx.lineTo(sx, sy); }
        ctx.closePath();
      }
      ctx.globalAlpha = it.alpha ?? 1; ctx.fillStyle = it.color; ctx.fill('evenodd'); ctx.globalAlpha = 1;
    } else if (it.k === 3) {
      const key = it.color + '|1|';
      if (open !== key) { flush(); ctx.beginPath(); open = key; pen = [it.color, 1, []]; }
      const [sx, sy] = toScreen(v, w, h, it.x, it.y);
      ctx.moveTo(sx - 3, sy); ctx.lineTo(sx + 3, sy); ctx.moveTo(sx, sy - 3); ctx.lineTo(sx, sy + 3);
    }
  }
  flush();
  ctx.restore();
}

/** Model space seen through a paper-space viewport: clipped to its rectangle, at its scale and twist. */
function drawViewport(ctx, sheet, it, v, w, h, hidden) {
  const c = Math.cos(it.t), sn = Math.sin(it.t), dx = it.vx + (v.cx - it.px) / it.s, dy = it.vy + (v.cy - it.py) / it.s;
  const view = { cx: it.tx + dx * c + dy * sn, cy: it.ty - dx * sn + dy * c, zoom: v.zoom * it.s }; // the model point at the middle of the screen
  const [ax, ay] = toScreen(v, w, h, it.b[0], it.b[3]), [bx, by] = toScreen(v, w, h, it.b[2], it.b[1]), d = it.t ? Math.ceil(Math.hypot(w, h)) : 0;
  ctx.save();
  ctx.beginPath(); ctx.rect(ax, ay, bx - ax, by - ay); ctx.clip();
  if (d) { ctx.translate(w / 2, h / 2); ctx.rotate(-it.t); ctx.translate(-d / 2, -d / 2); }
  _draw(ctx, { items: sheet.model }, view, d || w, d || h, hidden, true);
  ctx.restore();
}
function drawWords(ctx, it, v, w, h) {
  const { period, out } = it.words, p = it.p;
  if (period * v.zoom < 30) return; // too crowded to read
  let from = 0, drawn = 0;
  for (let i = 0; i + 3 < p.length; i += 2) {
    const len = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]), ux = (p[i + 2] - p[i]) / len, uy = (p[i + 3] - p[i + 1]) / len;
    for (const t of out) for (let at = (Math.ceil((from - t.at) / period) * period + t.at) - from; at < len && drawn < 300; at += period, drawn++) {
      const [x, y] = toScreen(v, w, h, p[i] + ux * at, p[i + 1] + uy * at), angle = Math.atan2(uy, ux);
      ctx.save(); ctx.translate(x, y); ctx.rotate(-(Math.abs(angle) > Math.PI / 2 ? angle + Math.PI : angle));
      ctx.font = `${Math.min(60, t.h * v.zoom / 0.72)}px Arial, sans-serif`; ctx.fillStyle = it.color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(t.s, 0, 0); ctx.restore();
    }
    from += len;
  }
}

/** The model and every paper-space layout that has something on it, as `scene.sheets`. */
export function _withSheets(db) {
  const scene = _scene(db), sheets = [];
  const layouts = (db?.objects?.LAYOUT || []).filter(l => String(l.layoutName).toUpperCase() !== 'MODEL').sort((a, b) => a.tabOrder - b.tabOrder);
  for (const l of layouts) {
    const own = (db.tables?.BLOCK_RECORD?.entries || []).find(b => b.handle === l.paperSpaceTableId)?.entities || [];
    const views = own.filter(e => e.type === 'VIEWPORT' && e.viewportId > 1 && e.width > 0 && e.height > 0 && e.viewHeight > 0).map(e => {
      const c = e.viewportCenter, T = e.targetPoint || { x: 0, y: 0 }, at = e.displayCenter || { x: 0, y: 0 };
      return { k: KINDS.VIEW, layer: e.layer || '0', color: '#000000', b: [c.x - e.width / 2, c.y - e.height / 2, c.x + e.width / 2, c.y + e.height / 2],
        px: c.x, py: c.y, s: e.height / e.viewHeight, t: e.viewTwistAngle || 0, vx: at.x, vy: at.y, tx: T.x, ty: T.y };
    });
    const paper = _scene(db, l.paperSpaceTableId), items = [...views, ...paper.items];
    if (!items.length) continue;
    const bounds = items.reduce((a, { b }) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])], [Infinity, Infinity, -Infinity, -Infinity]);
    sheets.push({ name: l.layoutName, items, bounds, fitBounds: bounds, layers: scene.layers, model: scene.items });
  }
  return Object.assign(scene, { sheets });
}

/** Lines no wider than `max` pixels, broken at spaces (MTEXT wraps to its box). */
export function _wrap(ctx, lines, max) {
  return lines.flatMap(line => {
    const out = [];
    let cur = '';
    for (const word of line.split(' ')) {
      const next = cur ? cur + ' ' + word : word;
      if (cur && ctx.measureText(next).width > max) { out.push(cur); cur = word; } else cur = next;
    }
    out.push(cur);
    return out;
  });
}
/** A DWG text height is the height of a capital, about 0.72 of the font size. Not drawn when too small to read. */
function drawText(ctx, it, v, w, h, [x0, y0, x1, y1]) {
  const cap = it.h * v.zoom, b = it.b, pad = it.h * 40;
  if (cap < 2.5 || b[2] < x0 - pad || b[0] > x1 + pad || b[3] < y0 - pad || b[1] > y1 + pad) return;
  const [sx, sy] = toScreen(v, w, h, it.x, it.y), size = Math.min(cap / 0.72, 560);
  ctx.save();
  ctx.translate(sx, sy); ctx.rotate(-it.rot);
  if (it.wf !== 1) ctx.scale(it.wf, 1);
  ctx.font = `${size}px Arial, sans-serif`; ctx.fillStyle = it.color; ctx.textAlign = it.ha; ctx.textBaseline = it.va;
  const lines = it.wrap && ctx.measureText ? _wrap(ctx, it.lines, it.wrap * v.zoom / it.wf * (size * 0.72 / cap)) : it.lines;
  const lh = size * 0.72 * 5 / 3 * it.spacing, n = lines.length, first = it.va === 'bottom' ? -(n - 1) * lh : it.va === 'middle' ? -(n - 1) * lh / 2 : 0;
  lines.forEach((l, i) => ctx.fillText(l, 0, first + i * lh));
  ctx.restore();
}

/** A canvas in `container` showing the scene: drag to pan, pinch or wheel to zoom, double-tap to zoom in. */
export class DwgViewer {
  constructor(container, scene, opts = {}) {
    this.container = container; this.scene = scene; this.hidden = new Set(scene.layers.filter(l => !l.visible).map(l => l.name));
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;background:#fff';
    container.replaceChildren(this.canvas);
    this.view = { cx: 0, cy: 0, zoom: 1 }; this.w = 0; this.h = 0; this.pointers = new Map(); this.raf = 0; this.gone = false;
    this.maxPixels = opts.maxPixels || 16e6;
    const c = this.canvas;
    this.on = (t, f, o) => { c.addEventListener(t, f, o); (this.offs ||= []).push(() => c.removeEventListener(t, f, o)); };
    this.on('pointerdown', e => { this.pointers.set(e.pointerId, [e.clientX, e.clientY]); try { c.setPointerCapture?.(e.pointerId); } catch { /* the finger is not tracked by the page any more: nothing to capture */ } });
    this.on('pointermove', e => this.move(e));
    const up = e => { this.pointers.delete(e.pointerId); };
    this.on('pointerup', up); this.on('pointercancel', up);
    this.on('wheel', e => { e.preventDefault(); const r = c.getBoundingClientRect(); this.zoomBy(Math.pow(1.0015, -e.deltaY), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
    this.on('dblclick', e => { const r = c.getBoundingClientRect(); this.zoomBy(2, e.clientX - r.left, e.clientY - r.top); });
    if (typeof ResizeObserver !== 'undefined') { this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(container); }
    else { this.onResize = () => this.resize(); window.addEventListener('resize', this.onResize); }
    this.resize(true);
    if (scene.sheets?.length) this.addSheetPicker(scene);
  }
  addSheetPicker(model) {
    const pick = (this.picker = document.createElement('select'));
    pick.setAttribute('aria-label', 'Layout');
    pick.style.cssText = 'position:absolute;left:8px;top:8px;min-height:40px;max-width:60%;padding:0 8px;border-radius:8px;font:inherit';
    for (const name of ['Model', ...model.sheets.map(s => s.name)]) pick.add(new window.Option(name));
    pick.onchange = () => { this.scene = model.sheets[pick.selectedIndex - 1] || model; this.fit(); };
    this.container.style.position ||= 'relative';
    this.container.append(pick);
  }
  move(e) {
    const prev = this.pointers.get(e.pointerId);
    if (!prev) return;
    const now = [e.clientX, e.clientY];
    if (this.pointers.size === 1) {
      this.view.cx -= (now[0] - prev[0]) / this.view.zoom; this.view.cy += (now[1] - prev[1]) / this.view.zoom;
    } else if (this.pointers.size === 2) {
      const other = [...this.pointers.entries()].find(([id]) => id !== e.pointerId)[1], r = this.canvas.getBoundingClientRect();
      const d0 = Math.hypot(prev[0] - other[0], prev[1] - other[1]), d1 = Math.hypot(now[0] - other[0], now[1] - other[1]);
      if (d0 > 0 && d1 > 0) {
        const mx = (now[0] + other[0]) / 2 - r.left, my = (now[1] + other[1]) / 2 - r.top; // zoom about the middle between the fingers
        this.view = _zoomAt(this.view, d1 / d0, mx, my, this.w, this.h);
        this.view.cx -= ((now[0] - prev[0]) / 2) / this.view.zoom; this.view.cy += ((now[1] - prev[1]) / 2) / this.view.zoom; // and follow them
      }
    }
    this.pointers.set(e.pointerId, now);
    this.invalidate();
  }
  resize(first) {
    const r = this.container.getBoundingClientRect(), w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    if (!first && w === this.w && h === this.h) return;
    const wasFit = first || !this.w;
    this.w = w; this.h = h;
    let dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (w * h * dpr * dpr > this.maxPixels) dpr = Math.sqrt(this.maxPixels / (w * h));
    this.dpr = dpr; this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    if (wasFit) this.view = _fitView(this.scene.fitBounds, w, h);
    this.invalidate();
  }
  invalidate() {
    if (this.raf || this.gone) return;
    const go = () => { this.raf = 0; this.paint(); };
    this.raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(go) : setTimeout(go, 0);
  }
  paint() {
    if (this.gone || !this.w) return;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    _draw(ctx, this.scene, this.view, this.w, this.h, this.hidden);
  }
  fit() { this.view = _fitView(this.scene.fitBounds, this.w, this.h); this.invalidate(); }
  fitAll() { this.view = _fitView(this.scene.bounds, this.w, this.h); this.invalidate(); }
  zoomBy(f, px = this.w / 2, py = this.h / 2) {
    const z = this.view.zoom * f, lo = (this.scene.fitBounds ? _fitView(this.scene.fitBounds, this.w, this.h).zoom : 1) / 50, hi = lo * 50 * 5000;
    if (z < lo || z > hi) return;
    this.view = _zoomAt(this.view, f, px, py, this.w, this.h); this.invalidate();
  }
  layers() { return this.scene.layers.map(l => ({ name: l.name, color: l.color, visible: !this.hidden.has(l.name) })); }
  setLayerVisible(name, on) { if (on) this.hidden.delete(name); else this.hidden.add(name); this.invalidate(); }
  destroy() {
    this.gone = true;
    (this.offs || []).forEach(f => f()); this.ro?.disconnect(); if (this.onResize) window.removeEventListener('resize', this.onResize);
    this.canvas.remove(); this.picker?.remove();
  }
}
