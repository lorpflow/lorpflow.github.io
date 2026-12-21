// Viewing .dwg drawings. Used by docmedia.js (an email's DWG attachments open in the document viewer). LibreDWG is loaded from vendor/libredwg/ the first time.
//
//   const scene = await dwg_open(bytes);            // ArrayBuffer / Uint8Array of a .dwg file (loads the library the first time)
//   const view  = new DwgViewer(containerElement, scene);   // a canvas with drag / pinch / wheel / double-tap
//   view.fit(); view.zoomBy(2); view.setLayerVisible('Pegs', false); view.layers(); view.destroy();
//
// The DWG itself is read by LibreDWG (WebAssembly, GPL-3: see web/vendor/libredwg/LICENSE.txt). Its own "to SVG" converter stops at the first thing it does not
// know (a table, in the test drawing), so the drawing is built here instead, entity by entity: an entity that cannot be drawn is counted in `scene.skipped` and
// the rest is still shown. What is drawn: lines, polylines (with arcs), circles, arcs, ellipses, splines, solids, 3D faces, points, text and multi-line text, blocks
// (inserted, with arrays), dimensions (through the block AutoCAD keeps for each), and solid hatches. What is not: line types (all lines are solid), line weights,
// pattern hatches (their outline is drawn), 3D (everything is flattened onto the plan), paper space layouts and viewports, images, tables, multileaders.
// Colours are the AutoCAD colour numbers on a white page (white / very light colours are darkened so they can be seen).

// ---------- loading the library ----------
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

/** Reads the bytes of a .dwg with an already loaded library and returns the scene (throws a message that can be shown). */
function read({ ld, types }, u8) {
  const buf = u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength ? u8.buffer : u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
  let dwg, db, version = '';
  try {
    dwg = ld.dwg_read_data(buf, types.DWG);
    if (!dwg) throw new Error('This drawing could not be read.');
    db = ld.convert(dwg);
    try { version = ld.dwg_get_version_type(dwg)?.description || ''; } catch { /* not needed */ }
  } finally { if (dwg) try { ld.dwg_free(dwg); } catch { /* already gone */ } }
  const scene = _scene(db);
  scene.version = version;
  if (!scene.count) { // a file that opened but gave nothing to draw (damaged, an empty drawing, or only things that are not drawn here)
    const skipped = Object.entries(scene.skipped).map(([t, n]) => `${t} ×${n}`).join(', ');
    throw new Error('Nothing in this drawing could be shown' + (skipped ? ` (not drawn here: ${skipped})` : '') + '.');
  }
  return scene;
}

/**
 * What the worker (dwgworker.js) runs: { buf, base } -> { scene } | { error } (the file cannot be shown: say so) | { infra, error } (the library could not be started here:
 * the page then tries it itself). Reading and building a big drawing takes seconds, and on the page's own thread that freezes everything, so it is done off to the side.
 */
export async function _job({ buf, base }) {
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
  if (new TextDecoder().decode(u8.subarray(0, 2)) !== 'AC') throw new Error('This is not a DWG drawing.');
  const r = await viaWorker(u8);
  if (r && r.scene) return r.scene;
  if (r && r.error && !r.infra) throw new Error(r.error);
  return read(await lib(), u8); // no worker (or it could not start the library): on the page itself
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
/** The colour a drawing colour number is drawn in on a white page: 7 (white / black) is black, and very light colours are darkened so they can be seen. */
export function _aciHex(i) {
  const n = Math.abs(i);
  if (n === 7) return '#000000';
  let [r, g, b] = aciRgb(n);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum > 0.5) { const k = 0.5 / lum; [r, g, b] = [r, g, b].map(c => Math.floor(c * k)); }
  return HEX(r << 16 | g << 8 | b);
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
  const t = s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%[cC]/g, '⌀').replace(/%%%/g, '%')
    .replace(/\\\\/g, '\u0001').replace(/\\\{/g, '\u0002').replace(/\\\}/g, '\u0003')   // an escaped backslash, { and } are kept as they are
    .replace(/\\[Pp]/g, '\n').replace(/\\~/g, ' ')
    .replace(/\\S([^;^/#]*)[\^/#]([^;]*);/g, '$1/$2')                                      // stacked fractions: a/b
    .replace(/\\[fFCcHhQqWwAaTt][^;]*;/g, '').replace(/\\[LlOoKk]/g, '')                      // font, colour, height ... and underline / overline switches
    .replace(/[{}]/g, '').replace(/\u0002/g, '{').replace(/\u0003/g, '}').replace(/\u0001/g, '\\');
  return t.split('\n');
}

// ---------- the scene ----------
const KINDS = { STROKE: 0, FILL: 1, TEXT: 2, POINT: 3 };
/**
 * Turns the library's database into what is drawn: { items, layers, bounds, skipped, count }.
 * items: { k: kind, layer, color, b: [minx, miny, maxx, maxy], ... } in drawing coordinates, blocks already placed.
 *   STROKE: p = [x0, y0, x1, y1, ...]   FILL: loops = [[x0, y0, ...], ...] (filled even-odd)   TEXT: x, y, h, rot, lines, ha, va   POINT: x, y
 */
export function _scene(db) {
  const layerList = (db?.tables?.LAYER?.entries || []).map(l => ({ name: String(l.name), aci: Number.isFinite(l.colorIndex) ? l.colorIndex : 7, visible: !(l.off || l.frozen || l.colorIndex < 0) }));
  const layers = new Map(layerList.map(l => [l.name, { ...l, color: _aciHex(l.aci) }]));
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
  const entity = (e, M, ctx, depth) => {
    if (!e || e.isVisible === false) return;
    const ownLayer = e.layer === '0' && ctx.layer ? ctx.layer : String(e.layer ?? '0');
    const L = layerEntry(ownLayer);
    const ci = e.colorIndex;
    const color = ci === 256 || ci === undefined ? L.color : ci === 0 ? (ctx.color || L.color) : _aciHex(ci);
    const base = { layer: ownLayer, color };
    const P = p => place(M, p);
    const draw = pts => { if (pts.length >= 4) { const q = P(pts); add({ k: KINDS.STROKE, ...base, p: q }, q); } };
    const stroke = (pts, closed) => draw(closed ? pts.concat(pts.slice(0, 2)) : pts);
    const pt = p => p && finite(p.x, p.y);
    switch (e.type) {
      case 'LINE': if (pt(e.startPoint) && pt(e.endPoint)) draw([e.startPoint.x, e.startPoint.y, e.endPoint.x, e.endPoint.y]); break;
      case 'LWPOLYLINE': {
        const v = (e.vertices || []).filter(pt);
        draw(_poly(v, !!(e.flag & 512)));
        break;
      }
      case 'POLYLINE2D': case 'POLYLINE3D': {
        if (e.flag & (16 | 64)) { skip(e.type + ' mesh'); break; } // meshes and polyface meshes
        const v = (e.vertices || []).filter(x => pt(x) && !(x.flag & 16)); // (16: a control point of a fitted curve)
        draw(_poly(v, !!(e.flag & 1)));
        break;
      }
      case 'CIRCLE': if (pt(e.center) && e.radius > 0) draw(_arc(e.center.x, e.center.y, e.radius, 0, TAU)); break;
      case 'ARC': if (pt(e.center) && e.radius > 0) draw(_arc(e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle)); break;
      case 'ELLIPSE': {
        const c = e.center, m = e.majorAxisEndPoint, r = e.axisRatio;
        if (!pt(c) || !pt(m) || !finite(r)) break;
        const mx = m.x, my = m.y, nx = -my * r, ny = mx * r;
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
          ['left', 'center', 'right', 'center', 'center', 'center'][t.halign || 0] || 'left', ['alphabetic', 'bottom', 'middle', 'top'][t.valign || 0] || 'alphabetic');
        break;
      }
      case 'MTEXT': {
        if (!pt(e.insertionPoint)) break;
        const ap = e.attachmentPoint || 1, rot = pt(e.direction) && (e.direction.x || e.direction.y) ? Math.atan2(e.direction.y, e.direction.x) : (e.rotation || 0);
        text(base, M, e.insertionPoint.x, e.insertionPoint.y, e.textHeight || 2.5, rot, _plain(e.text), ['left', 'center', 'right'][(ap - 1) % 3], ['top', 'middle', 'bottom'][Math.floor((ap - 1) / 3)] || 'top');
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
        else for (const l of placed) add({ k: KINDS.STROKE, ...base, p: l }, l); // a patterned hatch: its outline
        break;
      }
      case 'INSERT': {
        if (!pt(e.insertionPoint) || depth >= 8) { if (depth >= 8) skip('INSERT too deep'); break; }
        const blk = blocks.get(String(e.name).toUpperCase());
        const bp = blk?.basePoint || { x: 0, y: 0 };
        const sx = Number.isFinite(e.xScale) && e.xScale ? e.xScale : 1, sy = Number.isFinite(e.yScale) && e.yScale ? e.yScale : 1, rot = e.rotation || 0;
        const cos = Math.cos(rot), sin = Math.sin(rot), cols = Math.max(1, e.columnCount || 1), rows = Math.max(1, e.rowCount || 1);
        const inner = { layer: ownLayer, color };
        if (blk) {
          if (cols * rows > 10000) { skip('INSERT array too big'); }
          else for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
            const ox = c * (e.columnSpacing || 0), oy = r * (e.rowSpacing || 0);
            const T = [cos * sx, sin * sx, -sin * sy, cos * sy, e.insertionPoint.x + cos * ox - sin * oy, e.insertionPoint.y + sin * ox + cos * oy];
            const MM = _mul(M, _mul(T, [1, 0, 0, 1, -bp.x, -bp.y]));
            for (const sub of blk.entities || []) entity(sub, MM, inner, depth + 1);
          }
        } else skip('INSERT of a missing block');
        for (const a of e.attribs || []) entity(a, M, inner, 1); // the attribute values sit in drawing coordinates, not in the block's
        break;
      }
      case 'DIMENSION': {
        const blk = e.name && blocks.get(String(e.name).toUpperCase()); // AutoCAD keeps what a dimension looks like in an anonymous block (*D3 ...)
        if (!blk || depth >= 8) { skip('DIMENSION'); break; }
        for (const sub of blk.entities || []) entity(sub, M, { layer: ownLayer, color }, depth + 1);
        break;
      }
      case 'VIEWPORT': break; // (paper space only)
      default: skip(String(e.type || 'unknown'));
    }
  };
  const text = (base, M, x, y, h, rot, lines, ha, va) => {
    const [px, py] = apply(M, x, y), sc = Math.hypot(M[0], M[1]) || 1, ang = rot + Math.atan2(M[1], M[0]);
    const lns = lines.filter(l => l.length || lines.length > 1);
    if (!lns.length) return;
    const width = Math.max(...lns.map(l => l.length)) * h * sc * 0.6, hh = h * sc;
    add({ k: KINDS.TEXT, ...base, x: px, y: py, h: hh, rot: ang, lines: lns, ha, va }, [px, py, px + Math.cos(ang) * width, py + Math.sin(ang) * width]);
  };

  for (const e of db?.entities || []) {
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
export function _draw(ctx, scene, v, w, h, hidden = new Set(), bg = '#ffffff') {
  ctx.save();
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.lineWidth = 1;
  const x0 = v.cx - w / 2 / v.zoom, x1 = v.cx + w / 2 / v.zoom, y0 = v.cy - h / 2 / v.zoom, y1 = v.cy + h / 2 / v.zoom;
  let open = null; // the colour of the path being collected: lines of one colour are drawn with one stroke()
  const flush = () => { if (open !== null) { ctx.strokeStyle = open; ctx.stroke(); open = null; } };
  for (const it of scene.items) {
    const b = it.b;
    if (b[2] < x0 || b[0] > x1 || b[3] < y0 || b[1] > y1 || hidden.has(it.layer)) continue;
    if (it.k === 0) {
      if ((b[2] - b[0]) * v.zoom < 0.4 && (b[3] - b[1]) * v.zoom < 0.4) continue; // smaller than a pixel
      if (open !== it.color) { flush(); ctx.beginPath(); open = it.color; }
      const p = it.p;
      let [sx, sy] = toScreen(v, w, h, p[0], p[1]);
      ctx.moveTo(sx, sy);
      for (let i = 2; i < p.length; i += 2) { [sx, sy] = toScreen(v, w, h, p[i], p[i + 1]); ctx.lineTo(sx, sy); }
    } else if (it.k === 1) {
      flush();
      ctx.beginPath();
      for (const l of it.loops) {
        let [sx, sy] = toScreen(v, w, h, l[0], l[1]);
        ctx.moveTo(sx, sy);
        for (let i = 2; i < l.length; i += 2) { [sx, sy] = toScreen(v, w, h, l[i], l[i + 1]); ctx.lineTo(sx, sy); }
        ctx.closePath();
      }
      ctx.fillStyle = it.color; ctx.fill('evenodd');
    } else if (it.k === 3) {
      if (open !== it.color) { flush(); ctx.beginPath(); open = it.color; }
      const [sx, sy] = toScreen(v, w, h, it.x, it.y);
      ctx.moveTo(sx - 3, sy); ctx.lineTo(sx + 3, sy); ctx.moveTo(sx, sy - 3); ctx.lineTo(sx, sy + 3);
    }
  }
  flush();
  // text last, on top; not drawn when too small to read
  for (const it of scene.items) {
    if (it.k !== 2 || hidden.has(it.layer)) continue;
    const px = it.h * v.zoom, b = it.b;
    if (px < 3 || b[2] < x0 - it.h * 40 || b[0] > x1 + it.h * 40 || b[3] < y0 - it.h * 40 || b[1] > y1 + it.h * 40) continue;
    const [sx, sy] = toScreen(v, w, h, it.x, it.y);
    ctx.save();
    ctx.translate(sx, sy); ctx.rotate(-it.rot);
    ctx.font = `${Math.min(px, 400)}px sans-serif`; ctx.fillStyle = it.color; ctx.textAlign = it.ha; ctx.textBaseline = it.va;
    const lh = Math.min(px, 400) * 1.25, n = it.lines.length, first = it.va === 'bottom' ? -(n - 1) * lh : it.va === 'middle' ? -(n - 1) * lh / 2 : 0;
    it.lines.forEach((l, i) => ctx.fillText(l, 0, first + i * lh));
    ctx.restore();
  }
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
    this.canvas.remove();
  }
}
