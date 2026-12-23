// DXF (text or binary) -> the same object shape LibreDWG gives for a .dwg, so dwgview.js draws both the same way. Angles become radians.
export const _isDxf = u8 => /^(\s*999\r?\n[^\n]*\n)*\s*0\r?\n\s*SECTION|^AutoCAD Binary DXF/.test(new TextDecoder().decode(u8.subarray(0, 2000)).replace(/^\uFEFF/, ''));
const RAD = Math.PI / 180;

const decode = bytes => { try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); } };
const inAny = (c, ...ranges) => ranges.some(([a, b]) => c >= a && c <= b);

function textPairs(u8) {
  const lines = decode(u8).split(/\r?\n/), out = [];
  for (let i = 0; i + 1 < lines.length; i += 2) out.push([parseInt(lines[i], 10), lines[i + 1]]);
  return out;
}

/** Binary DXF: a 22-byte mark, then (group code, value) with the value's type fixed by the code. Codes are two bytes, one in R12 and before. */
function binaryPairs(u8) {
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), wide = u8[23] === 0, out = [];
  let i = 22;
  const take = (n, value) => { i += n; return value; };
  while (i < u8.length) {
    let code = wide ? take(2, v.getUint16(i, true)) : take(1, u8[i]);
    if (!wide && code === 255) code = take(2, v.getUint16(i, true));
    let value;
    if (inAny(code, [10, 59], [110, 149], [210, 239], [460, 469], [1010, 1059])) value = take(8, v.getFloat64(i, true));
    else if (inAny(code, [60, 79], [170, 179], [270, 289], [370, 389], [400, 409], [1060, 1070])) value = take(2, v.getInt16(i, true));
    else if (inAny(code, [90, 99], [420, 429], [440, 459], [1071, 1071])) value = take(4, v.getInt32(i, true));
    else if (inAny(code, [160, 169])) value = take(8, v.getBigInt64(i, true));
    else if (inAny(code, [290, 299])) value = take(1, v.getUint8(i));
    else if (inAny(code, [310, 319], [1004, 1004])) { const n = v.getUint8(i); value = take(1 + n, ''); } // a lump of data: nothing drawn needs it
    else {
      const end = u8.indexOf(0, i);
      if (end < 0) throw new RangeError('unfinished text');
      value = decode(u8.subarray(i, end)); i = end + 1;
    }
    out.push([code, String(value)]);
    if (code === 0 && value === 'EOF') break;
  }
  return out;
}

/** One record: its type, and every value by group code. */
function records(pairs) {
  const out = [];
  let r = null;
  for (const [code, v] of pairs) {
    if (code === 0) out.push(r = { type: v.trim().toUpperCase(), all: [] });
    else r?.all.push([code, v]);
  }
  return out;
}

function entity(r) {
  const m = new Map(), many = c => r.all.filter(p => p[0] === c).map(p => p[1]);
  for (const [c, v] of r.all) if (!m.has(c)) m.set(c, v);
  const s = c => (m.get(c) ?? '').trim(), n = (c, d = 0) => (m.has(c) && Number.isFinite(+m.get(c)) ? +m.get(c) : d);
  const p = c => ({ x: n(c), y: n(c + 10), z: n(c + 20) });
  const e = { type: r.type, layer: s(8) || '0', colorIndex: n(62, 256), lineType: s(6) || 'BYLAYER', isVisible: n(60) !== 1, paper: n(67) === 1, handle: s(5) };
  if (m.has(420)) e.color = n(420);
  if (m.has(230)) e.extrusionDirection = { x: n(210), y: n(220), z: n(230) };
  const words = () => ({ startPoint: p(10), endPoint: p(11), text: m.get(1) ?? '', textHeight: n(40), rotation: n(50) * RAD, halign: n(72), valign: n(r.type === 'TEXT' ? 73 : 74), xScale: n(41, 1) });
  switch (r.type) {
    case 'LINE': Object.assign(e, { startPoint: p(10), endPoint: p(11) }); break;
    case 'CIRCLE': Object.assign(e, { center: p(10), radius: n(40) }); break;
    case 'ARC': Object.assign(e, { center: p(10), radius: n(40), startAngle: n(50) * RAD, endAngle: n(51) * RAD }); break;
    case 'ELLIPSE': Object.assign(e, { center: p(10), majorAxisEndPoint: p(11), axisRatio: n(40), startAngle: n(41), endAngle: n(42, 2 * Math.PI) }); break;
    case 'POINT': e.position = p(10); break;

    case 'LWPOLYLINE': {
      const v = [];
      for (const [c, val] of r.all) {
        if (c === 10) v.push({ x: +val, y: 0 });
        else if (v.length && c === 20) v[v.length - 1].y = +val;
        else if (v.length && c === 42) v[v.length - 1].bulge = +val;
      }
      Object.assign(e, { vertices: v, flag: n(70) & 1 ? 512 : 0, constantWidth: n(43), elevation: n(38) });
      break;
    }
    case 'SPLINE': {
      const pts = (x, y) => { const ys = many(y); return many(x).map((v, i) => ({ x: +v, y: +ys[i] })); };
      Object.assign(e, { degree: n(71, 3), knots: many(40).map(Number), controlPoints: pts(10, 20), fitPoints: pts(11, 21) });
      break;
    }
    case 'SOLID': case 'TRACE': case '3DFACE':
      if (r.type === 'TRACE') e.type = 'SOLID';
      Object.assign(e, { corner1: p(10), corner2: p(11), corner3: p(12), corner4: m.has(13) ? p(13) : p(12) });
      break;
    case 'TEXT': Object.assign(e, words(), { elevation: n(30) }); break;
    case 'ATTRIB': case 'ATTDEF': Object.assign(e, { text: words(), flags: n(70) }); break;
    case 'MTEXT': Object.assign(e, { insertionPoint: p(10), textHeight: n(40), rectWidth: n(41), attachmentPoint: n(71, 1), rotation: n(50) * RAD, direction: m.has(11) ? p(11) : null, lineSpacing: n(44, 1), text: many(3).join('') + (m.get(1) ?? '') }); break;
    case 'INSERT': Object.assign(e, { name: s(2), insertionPoint: p(10), xScale: n(41, 1), yScale: n(42, 1), zScale: n(43, 1), rotation: n(50) * RAD, columnCount: n(70, 1), rowCount: n(71, 1), columnSpacing: n(44), rowSpacing: n(45), attribs: [], more: n(66) === 1 }); break;
    case 'DIMENSION': e.name = s(2); break;
    case 'POLYLINE': Object.assign(e, { type: n(70) & 8 ? 'POLYLINE3D' : 'POLYLINE2D', flag: n(70), elevation: n(30), vertices: [], meshMVertexCount: n(71), meshNVertexCount: n(72), more: true }); break;
    case 'VERTEX': return { ...p(10), bulge: n(42), flag: n(70), polyfaceIndex0: n(71), polyfaceIndex1: n(72), polyfaceIndex2: n(73), polyfaceIndex3: n(74), type: 'VERTEX' };
    case 'HATCH': case 'LEADER': case 'MULTILEADER': case 'MLEADER': e.type = r.type + ' (DXF)'; break; // not read: counted as not drawn
  }
  return e;
}

/** Reads the bytes of a DXF file (throws a message that can be shown). */
export function _dxfDb(u8) {
  let pairs;
  try { pairs = decode(u8.subarray(0, 18)) === 'AutoCAD Binary DXF' ? binaryPairs(u8) : textPairs(u8); }
  catch (e) { if (e instanceof RangeError) throw new Error('This DXF is damaged or cut short.'); throw e; }
  const layers = [], blocks = [], model = [];
  let section = '', block = null, parent = null;
  for (const r of records(pairs)) {
    const value = c => (r.all.find(p => p[0] === c)?.[1] ?? '').trim();
    if (r.type === 'SECTION') section = value(2).toUpperCase();
    else if (r.type === 'ENDSEC') section = '';
    else if (section === 'TABLES' && r.type === 'LAYER') {
      const colorIndex = +value(62) || 7, t = value(420);
      layers.push({ name: value(2), colorIndex, off: colorIndex < 0, frozen: !!(+value(70) & 1), lineType: value(6), ...(t ? { color: +t } : {}) });
    } else if (r.type === 'BLOCK') { block = { name: value(2), handle: 'b' + blocks.length, basePoint: { x: +value(10) || 0, y: +value(20) || 0, z: +value(30) || 0 }, entities: [] }; blocks.push(block); }
    else if (r.type === 'ENDBLK') block = null;
    else if (r.type === 'SEQEND') parent = null;
    else if (section === 'ENTITIES' || (section === 'BLOCKS' && block)) {
      const e = entity(r);
      if (parent && e.type === 'VERTEX') parent.vertices.push(e);
      else if (parent && e.type === 'ATTRIB') parent.attribs.push(e);
      else {
        parent = e.more ? e : null;
        if (block) block.entities.push(e); else if (!e.paper) model.push(e); // (paper space is not shown)
      }
    }
  }
  return { entities: model, tables: { LAYER: { entries: layers }, BLOCK_RECORD: { entries: blocks } }, objects: {} };
}
