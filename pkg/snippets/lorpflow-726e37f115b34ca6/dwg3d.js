// 3D wireframe of a drawing that holds heights (.dwg and .dxf give the same object shape). No library: a turned, flat projection on a canvas.
/** Lines in world x, y, z, or null when the drawing has no differing heights. Things with no height (all zero) sit on the lowest height, in grey. */
export function _lines3d(db, hex) {
  const layers = new Map((db?.tables?.LAYER?.entries || []).map(l => [l.name, l])), records = db?.tables?.BLOCK_RECORD?.entries || [];
  const blocks = new Map(records.map(b => [String(b.name).toUpperCase(), b]));
  const paper = new Set(records.filter(b => /paper_space/i.test(b.name)).map(b => b.handle));
  const out = [], ok = p => p && Number.isFinite(p.x) && Number.isFinite(p.y);
  let budget = 400000; // points: more than this a phone cannot turn
  function walk(e, at, parent, depth) {
    if (!e || e.isVisible === false || budget <= 0) return;
    const layer = e.layer === '0' && parent ? parent.layer : e.layer;
    const ci = e.colorIndex, col = ci === 0 && parent ? parent.c : ci >= 1 && ci <= 255 ? hex(ci) : hex(layers.get(layer)?.colorIndex || 7);
    const flip = e.extrusionDirection?.z < 0 ? -1 : 1, el = e.elevation || 0;
    const line = (pts, closed, f = 1) => {
      const p = [];
      for (const q of pts) if (ok(q)) p.push(...at(f * q.x, q.y, f * (q.z || el)));
      if (closed && p.length > 6) p.push(p[0], p[1], p[2]);
      if (p.length >= 6) { budget -= p.length / 3; out.push({ layer, c: col, p }); }
    };
    const arc = (c, r, a0, a1) => {
      if (!ok(c) || !(r > 0)) return;
      if (a1 <= a0) a1 += 2 * Math.PI;
      const n = Math.max(8, Math.ceil((a1 - a0) / 0.2));
      line(Array.from({ length: n + 1 }, (_, i) => ({ x: c.x + r * Math.cos(a0 + (a1 - a0) * i / n), y: c.y + r * Math.sin(a0 + (a1 - a0) * i / n), z: c.z })), false, flip);
    };
    const mark = p => { if (ok(p)) { const [x, y, z] = at(p.x, p.y, p.z || el); out.push({ layer, c: col, dot: true, p: [x, y, z] }); budget--; } };
    switch (e.type) {
      case 'LINE': line([e.startPoint, e.endPoint]); break;
      case 'LWPOLYLINE': line(e.vertices || [], e.flag & 512, flip); break;
      case 'POLYLINE2D': case 'POLYLINE3D': if (!(e.flag & 80)) line(e.vertices || [], e.flag & 1); break; // (meshes are not drawn)
      case 'CIRCLE': arc(e.center, e.radius, 0, 2 * Math.PI); break;
      case 'ARC': arc(e.center, e.radius, e.startAngle, e.endAngle); break;
      case 'SPLINE': line(e.fitPoints?.length ? e.fitPoints : e.controlPoints || []); break;
      case '3DFACE': line([e.corner1, e.corner2, e.corner3, e.corner4], true); break;
      case 'SOLID': line([e.corner1, e.corner2, e.corner4, e.corner3], true); break;
      case 'POINT': mark(e.position); break;
      case 'TEXT': mark(e.startPoint && { ...e.startPoint, z: e.startPoint.z || el }); break;
      case 'INSERT': {
        const i = e.insertionPoint, blk = blocks.get(String(e.name).toUpperCase());
        if (!ok(i) || depth >= 8) break;
        mark(i);
        const b = blk?.basePoint || { x: 0, y: 0 }, cos = Math.cos(e.rotation || 0), sin = Math.sin(e.rotation || 0);
        const inner = (x, y, z) => {
          const u = (x - b.x) * (e.xScale || 1), v = (y - b.y) * (e.yScale || 1);
          return at(i.x + cos * u - sin * v, i.y + sin * u + cos * v, (i.z || 0) + (z - (b.z || 0)) * (e.zScale || 1));
        };
        for (const child of blk?.entities || []) walk(child, inner, { layer, c: col }, depth + 1);
        break;
      }
    }
  }
  for (const e of db?.entities || []) if (!paper.has(e.ownerBlockRecordSoftId)) walk(e, (x, y, z) => [x, y, z], null, 0);
  let lo = Infinity, hi = -Infinity;
  for (const l of out) for (let i = 2; i < l.p.length; i += 3) if (l.p[i]) { lo = Math.min(lo, l.p[i]); hi = Math.max(hi, l.p[i]); }
  if (!(hi - lo > 0.001)) return null;
  for (const l of out) if (l.p.every((v, i) => i % 3 !== 2 || !v)) { l.c = '#b0b0b0'; for (let i = 2; i < l.p.length; i += 3) l.p[i] = lo; }
  return out;
}

/** Drag turns and tilts, two fingers zoom and move, wheel zooms. `hidden()` gives the layers switched off. */
export class View3d {
  constructor(host, lines, hidden = () => new Set()) {
    this.lines = lines; this.hidden = hidden;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const l of lines) l.p.forEach((v, i) => { lo[i % 3] = Math.min(lo[i % 3], v); hi[i % 3] = Math.max(hi[i % 3], v); });
    this.mid = lo.map((v, i) => (v + hi[i]) / 2);
    this.box = document.createElement('div');
    this.box.style.cssText = 'position:absolute;inset:0;background:#fff';
    const c = this.canvas = document.createElement('canvas');
    c.style.cssText = 'display:block;width:100%;height:100%;touch-action:none';
    this.box.append(c); host.append(this.box);
    const at = new Map();
    c.addEventListener('pointerdown', e => { at.set(e.pointerId, [e.clientX, e.clientY]); c.setPointerCapture?.(e.pointerId); });
    for (const up of ['pointerup', 'pointercancel']) c.addEventListener(up, e => at.delete(e.pointerId));
    c.addEventListener('pointermove', e => {
      const was = at.get(e.pointerId); if (!was) return;
      const other = [...at].find(([id]) => id !== e.pointerId)?.[1], dx = e.clientX - was[0], dy = e.clientY - was[1];
      if (other) {
        const before = Math.hypot(was[0] - other[0], was[1] - other[1]), after = Math.hypot(e.clientX - other[0], e.clientY - other[1]);
        this.px += dx / 2; this.py += dy / 2;
        if (before > 0) this.zoomBy(after / before);
      } else { this.yaw += dx * 0.008; this.pitch = Math.min(Math.PI / 2, Math.max(0, this.pitch + dy * 0.008)); }
      at.set(e.pointerId, [e.clientX, e.clientY]); this.draw();
    });
    c.addEventListener('wheel', e => { e.preventDefault(); this.zoomBy(Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
    this.yaw = -0.6; this.pitch = 1; this.fit();
  }
  flat(x, y, z) { // screen-wise right and up, before zoom
    const [mx, my, mz] = this.mid, cy = Math.cos(this.yaw), sy = Math.sin(this.yaw), u = (x - mx) * cy - (y - my) * sy, v = (x - mx) * sy + (y - my) * cy;
    return [u, v * Math.cos(this.pitch) + (z - mz) * Math.sin(this.pitch)];
  }
  fit() {
    let w = 1e-9, h = 1e-9;
    for (const l of this.lines) for (let i = 0; i < l.p.length; i += 3) { const [u, v] = this.flat(l.p[i], l.p[i + 1], l.p[i + 2]); w = Math.max(w, Math.abs(u)); h = Math.max(h, Math.abs(v)); }
    this.px = this.py = 0;
    this.scale = 0.45 * Math.min((this.box.clientWidth || 300) / w, (this.box.clientHeight || 300) / h);
    this.draw();
  }
  zoomBy(f) { this.scale *= f; this.px *= f; this.py *= f; this.draw(); }
  draw() {
    if (this.queued) return;
    this.queued = requestAnimationFrame(() => {
      this.queued = 0;
      const c = this.canvas, r = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight, g = c.getContext('2d');
      if (!g) return;
      c.width = w * r; c.height = h * r; g.setTransform(r, 0, 0, r, 0, 0); g.lineWidth = 1;
      const off = this.hidden();
      for (const l of this.lines) {
        if (off.has(l.layer)) continue;
        g.strokeStyle = l.c; g.beginPath();
        for (let i = 0; i < l.p.length; i += 3) {
          const [u, v] = this.flat(l.p[i], l.p[i + 1], l.p[i + 2]), x = w / 2 + this.px + u * this.scale, y = h / 2 + this.py - v * this.scale;
          if (l.dot) g.rect(x - 1.5, y - 1.5, 3, 3); else if (i) g.lineTo(x, y); else g.moveTo(x, y);
        }
        g.stroke();
      }
    });
  }
  destroy() { cancelAnimationFrame(this.queued); this.queued = 0; this.box.remove(); }
}
