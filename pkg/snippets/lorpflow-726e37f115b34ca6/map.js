// Map tab (MapLibre GL, WebGL). Everything shown comes from ONE file in Dropbox, layers.json, so API keys are never
// in this site's source: they are only fetched after signing in. See README for the format.
//   keys      { name: secret }            referenced as {key:name} inside urls/tokens
//   basemap   { url, attribution, maxzoom, labels? }  labels = URL of a LINZ vector style (labels-v2): its road and place names are drawn over the basemap
//   pdfMap    { url, zoom, attribution }  tiles used for the location map in form PDFs
//   groups    [ { id, name, on, icon?, layers: [ layer ] } ]   one round symbol down the left of the map per group; icon = pin | drop | contours | mark | layers, or an emoji / 1-3 letters (else chosen from the id and name)
//   jobSymbol { height, anchor }  shown height (px, default 88) and anchor (default center: the picture is centred on the job's point; bottom for a pin) of the symbols of the jobs in currentJobs.geojson
// currentJobs.geojson (LORPflow folder): the jobs on the schedule. Its own coordinates are ignored; each job (its `job_num`) is put where jobs.geojson has it, drawn with the picture
// named by its `marker` property (symbols/xxx.webp, in the LORPflow folder), at every zoom. Other jobs in jobs.geojson are drawn as before but only from zoom 13.
//   survey marks: a `wfs` layer with  "join": { url, typeName, key? }  is merged with a second WFS layer on a shared field (marks.key, default geodetic_code): one point per mark, not two.
//     "marks" (optional) names the fields: heightField (normal_orthometric_height), systemField (coordinate_system), conditionField (mark_condition), key, nzvd / avd (the coordinate system names),
//     gone (the conditions drawn as a red cross: Destroyed, Searched For and Not Found). Drawing order, bottom to top: gone marks (red crosses), ordinary marks (dots), marks with a height (green upside-down triangles; `style.heightColor` changes the green), then the labels. `"heightGroup": "<group id>"` on a marks layer adds a second map button (a group of its own, with no layers) that shows only the marks with a height (the triangles, their heights and names): the layer's own button still shows every mark, and both on is the same as the layer's button alone. Zoom: the layer's `minzoom` is where ALL marks are loaded; from `join.minzoom` (default 15) up to that, only marks that have a height are
//     loaded (the heights layer alone, one request); tapping one then fetches that mark's own record from the marks layer, so the panel shows the same details as for any other mark. A mark with a New Zealand Vertical Datum 2016 height gets "10.302 NZVD" above its point; a mark that has an
//     Auckland Vertical Datum 1946 height gets that height converted to NZVD2016 (minus LINZ's offset grid, avd.js) below its point as "10.278 Calc". Auckland 1946 heights themselves are never shown.
//   a layer's  tileMaxzoom  the deepest zoom its tiles exist at (default 19 for tiled layers; the basemap's `maxzoom` defaults to 22): deeper than that the tiles are stretched (overzoom)
// layer types: geojson-dropbox | geojson | wfs | arcgis-features | arcgis-dynamic | arcgis-tiles | arcgis-image | raster-tiles

import { geo_start, geo_last, geo_current } from './geo.js';
const isCurrentJobsFile = n => /^currentjobs\.geojson$/i.test(n); // (the schedule, not a layer; same rule as jobs_today.rs)
import { mjf_mount } from './mjf.js';
import { nzvdFromAvd1946 } from './avd.js';
import { _loader, _tileBounds, _tileList, _loadSplit, _mergeTiles } from './wfstiles.js';
import { addresses_search } from './addresses.js';
const $ = id => document.getElementById(id);
const LS_GROUPS = 'map_groups_on';
const GJ = { type: 'FeatureCollection', features: [] };
const VECTOR_FETCHED = new Set(['wfs', 'arcgis-features']);

let map = null, config = null, configKey = '', files = {}, built = null, meFC = GJ, selFC = GJ, locText = '', configError = '';
let hits = [], hitIdx = 0;
let pendingFocus = null, keepPanel = false, panelWired = false;
const jobNotes = new Map(); // job number -> { state: loading | found | opening | none | error, text }, filled in by Rust
const notes = new Map(), ctl = new Map(), timers = new Map(), lastData = new Map();

// ---------- helpers ----------
const resolve = (s, keys) => (typeof s === 'string' ? s.replace(/\{key:([\w-]+)\}/g, (_, k) => (keys && keys[k]) ?? '') : s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fileByName = (f, name) => { const k = Object.keys(f).find(n => n.toLowerCase() === String(name).toLowerCase()); return k ? f[k] : undefined; };
function popupHtml(props, fields) {
  const rows = Object.entries(props || {}).filter(([k, v]) => !k.startsWith('_') && v != null && v !== '' && (!fields || fields.includes(k))).slice(0, 40)
    .map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`);
  return rows.length ? `<table class="attrs">${rows.join('')}</table>` : 'No attributes';
}
const GEOM_RANK = { Point: 0, MultiPoint: 0, LineString: 1, MultiLineString: 1 };
/** Features under a tap -> one entry per real item (a polygon's fill and outline, or tile copies, count once), points first. */
export function _hits(feats, info) {
  const seen = new Set(), out = [];
  for (const f of feats || []) {
    const it = (info || []).find(i => i.ids.includes(f.layer?.id));
    if (!it || it.def.popup === false) continue;
    const key = it.def.id + '|' + (f.id ?? '') + '|' + JSON.stringify(f.properties || {});
    if (seen.has(key)) continue;
    seen.add(key);
    const lab = it.def.label && (typeof it.def.label === 'string' ? it.def.label : it.def.label.field);
    const val = lab && f.properties && f.properties[lab] != null && f.properties[lab] !== '' ? String(f.properties[lab]) : '';
    out.push({ name: it.def.name || it.def.id, value: val, props: f.properties || {}, fields: it.def.popupFields, geometry: f.geometry, rank: GEOM_RANK[f.geometry?.type] ?? 2, def: it.def });
  }
  out.sort((a, b) => a.rank - b.rank); // stable: keeps the map's own top-to-bottom order within a kind
  return _tabNames(out);
}
/** The job number of a tapped item: its `job_id` attribute (`job_no` / `job_number` also work), as a number or text like "24017". */
export function _jobId(props) {
  const keys = Object.keys(props || {});
  for (const re of [/^job[ _-]?id$/i, /^job[ _-]?(no|num|number)$/i]) {
    const k = keys.find(x => re.test(x)), m = k && /\d{1,9}/.exec(String(props[k]));
    if (m && Number(m[0]) > 0) return Number(m[0]);
  }
  return null;
}
/** Numbers repeated tab names ("Drainage (1)", "Drainage (2)") and caps the list. */
function _tabNames(out) {
  const count = {};
  out.forEach(h => { h.tab = h.value ? `${h.name}: ${h.value}` : h.name; count[h.tab] = (count[h.tab] || 0) + 1; });
  const idx = {};
  out.forEach(h => { if (count[h.tab] > 1) { idx[h.tab] = (idx[h.tab] || 0) + 1; h.tab += ` (${idx[h.tab]})`; } });
  return out.slice(0, 30);
}

/** Every item in the synced .geojson files whose job_id (or job_no) is this job, as panel entries. Needs no map: works from the files and layers.json alone. */
export function _jobHits(cfg, texts, job) {
  const defs = [], used = new Set();
  for (const g of cfg?.groups || []) for (const d of g.layers || []) {
    if (d && d.type === 'geojson-dropbox' && d.path && d.popup !== false) { defs.push(d); used.add(String(d.path).toLowerCase()); }
  }
  for (const n of Object.keys(texts || {})) if (!used.has(n.toLowerCase()) && !isCurrentJobsFile(n)) defs.push({ id: n, name: 'Job', type: 'geojson-dropbox', path: n }); // a .geojson file with no layer of its own
  const out = [];
  for (const d of defs) {
    let fc; try { fc = JSON.parse(fileByName(texts || {}, d.path) || 'null'); } catch (e) { continue; }
    const lab = d.label && (typeof d.label === 'string' ? d.label : d.label.field);
    for (const f of fc?.features || []) {
      if (_jobId(f.properties) !== job) continue;
      const v = lab && f.properties && f.properties[lab] != null && f.properties[lab] !== '' ? String(f.properties[lab]) : '';
      out.push({ name: d.name || d.id, value: v, props: f.properties || {}, fields: d.popupFields, geometry: f.geometry, rank: 0 });
    }
  }
  return _tabNames(out);
}

const fold = s => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(); // any capitals, with or without macrons
let jobList = { text: null, items: [] }; // jobs.geojson read once per version of the file
/** The jobs in jobs.geojson whose `label` holds every word typed, one per job: labels starting with the text first, then highest (newest) first. null = no jobs.geojson yet. */
export function _searchJobs(texts, query, limit = 30) {
  const text = fileByName(texts || {}, 'jobs.geojson');
  if (text === undefined) return null;
  if (jobList.text !== text) {
    let fc; try { fc = JSON.parse(text); } catch (e) { fc = null; }
    const by = new Map();
    for (const f of fc?.features || []) {
      const label = labelOf(f?.properties); if (!label) continue;
      const job = _jobId(f.properties), key = (job ?? '') + '|' + label;
      if (by.has(key) && !(f.geometry?.type === 'Point' && by.get(key).geometry?.type !== 'Point')) continue; // a job's point beats its outline
      by.set(key, { label, find: fold(label), job, props: f.properties, geometry: f.geometry });
    }
    jobList = { text, items: [...by.values()] };
  }
  const q = fold(query).trim(), words = q.split(/\s+/);
  if (!q) return [];
  return jobList.items.filter(x => words.every(w => x.find.includes(w)))
    .sort((a, b) => b.find.startsWith(q) - a.find.startsWith(q) || b.label.localeCompare(a.label, 'en-NZ', { numeric: true })).slice(0, limit);
}

let places = { files: null, map: new Map() };
/** job number -> [lat, lon], from the job layers. */
export function _jobPlaces(texts = files) {
  if (places.files === texts) return places.map;
  const map = new Map(), point = new Set();
  for (const [name, text] of Object.entries(texts || {})) {
    if (!/\.geojson$/i.test(name) || isCurrentJobsFile(name)) continue;
    let fc; try { fc = JSON.parse(text); } catch (e) { continue; }
    for (const f of fc?.features || []) {
      const job = _jobId(f?.properties), c = job && _centre(f.geometry), pt = f?.geometry?.type === 'Point';
      if (c && (!map.has(String(job)) || (pt && !point.has(String(job))))) { map.set(String(job), [c[1], c[0]]); if (pt) point.add(String(job)); }
    }
  }
  places = { files: texts, map };
  return map;
}

/** A single [lon, lat] to go to for any shape: the point itself, the middle of a line, or the centre of an area's outline. null if there is none. */
export function _centre(g) {
  if (!g || !g.type) return null;
  const ok = c => Array.isArray(c) && c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]);
  const mean = pts => { const p = pts.filter(ok); if (!p.length) return null; return [p.reduce((a, c) => a + c[0], 0) / p.length, p.reduce((a, c) => a + c[1], 0) / p.length]; };
  switch (g.type) {
    case 'Point': return ok(g.coordinates) ? [g.coordinates[0], g.coordinates[1]] : null;
    case 'MultiPoint': return mean(g.coordinates || []);
    case 'LineString': { const c = g.coordinates || []; return ok(c[Math.floor(c.length / 2)]) ? [c[Math.floor(c.length / 2)][0], c[Math.floor(c.length / 2)][1]] : null; }
    case 'MultiLineString': return _centre({ type: 'LineString', coordinates: (g.coordinates || [])[0] });
    case 'Polygon': { const r = (g.coordinates || [])[0] || []; return mean(r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r.slice(0, -1) : r); }
    case 'MultiPolygon': return _centre({ type: 'Polygon', coordinates: (g.coordinates || [])[0] });
    case 'GeometryCollection': for (const x of g.geometries || []) { const c = _centre(x); if (c) return c; } return null;
    default: return null;
  }
}

function groupsOn() { try { return JSON.parse(localStorage.getItem(LS_GROUPS)) || {}; } catch (e) { return {}; } }
const isOn = (g, saved) => (g.id in saved ? saved[g.id] : g.on === true);

const JOB_SYMBOL_PX = 88; // shown height of a scheduled job's symbol; the pictures are centred on the job's point
const JOBS_MINZOOM = 13; // jobs that are not on the schedule (not in currentJobs.geojson) only show from this zoom; so do survey marks (layers.json)
const isJobsLayer = d => d.type === 'geojson-dropbox' && d.jobs !== false && (d.jobs === true || /^jobs\.geojson$/i.test(String(d.path || '')));
const labelOf = props => { const k = Object.keys(props || {}).find(x => x.toLowerCase() === 'label'); return k && props[k] != null ? String(props[k]).trim() : ''; };

/** The jobs on the schedule, from currentJobs.geojson. Where each one is comes from the other .geojson files (jobs.geojson), matched on job_num: the file's own
 *  coordinates are ignored. A job in the file more than once (several days) is drawn once, with the symbol of its first entry. Jobs with no `job_num`, no `marker`
 *  or no place on the job map are not drawn. `labelField` (the jobs layer's label field) is filled with the job number so the label layer can use it. */
export function _currentJobs(texts, labelField) {
  const out = { features: [], jobs: new Set() };
  const name = Object.keys(texts || {}).find(isCurrentJobsFile);
  if (!name) return out;
  let cur; try { cur = JSON.parse(texts[name]); } catch (e) { return out; }
  const where = new Map();
  for (const n of Object.keys(texts).sort()) {
    if (!/\.geojson$/i.test(n) || isCurrentJobsFile(n)) continue;
    let fc; try { fc = JSON.parse(texts[n]); } catch (e) { continue; }
    for (const f of fc?.features || []) {
      const job = _jobId(f?.properties); if (!job) continue;
      const c = _centre(f.geometry), pt = f.geometry?.type === 'Point', w = where.get(job) || { c: null, pt: false, label: '' };
      if (c && (!w.c || (pt && !w.pt))) { w.c = c; w.pt = pt; }
      if (!w.label) w.label = labelOf(f.properties);
      where.set(job, w);
    }
  }
  const seen = new Set();
  for (const f of cur?.features || []) {
    const p = f?.properties || {}, job = _jobId(p), marker = typeof p.marker === 'string' ? p.marker.trim() : '';
    if (!job || !marker) continue;
    out.jobs.add(job);
    if (seen.has(job)) continue;
    seen.add(job);
    const w = where.get(job);
    if (!w?.c) continue;
    const props = { job_num: job, label: w.label, marker, location: p.location || '', task: p.task || '' };
    if (labelField && !(labelField in props)) props[labelField] = job;
    out.features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: w.c }, properties: props });
  }
  return out;
}
/** A job layer's data without the points of the jobs on the schedule (those are drawn as symbols instead). Outlines and lines stay. */
export function _withoutCurrent(fc, jobs) {
  if (!jobs?.size || !fc?.features) return fc;
  return Object.assign({}, fc, { features: fc.features.filter(f => !(/Point$/.test(f?.geometry?.type || '') && jobs.has(_jobId(f.properties)))) });
}

/** Jobs that are not on the schedule are shown as their job number alone, no symbol: each point gets `_job` (the number) and `_dy` (how far down its label sits, px).
 *  Jobs on the same spot are stacked, one label each so each can be tapped; under a scheduled job's symbol the stack starts below it. Outlines get `_job` too. */
export function _jobLabels(fc, current = [], lab = {}, sym = {}) {
  if (!fc?.features) return fc;
  const row = Math.ceil((lab.size || 13) * 1.3) + 4, key = c => `${Number(c?.[0]).toFixed(6)},${Number(c?.[1]).toFixed(6)}`;
  const under = Math.max(sym.anchor === 'bottom' ? 0 : (sym.height || JOB_SYMBOL_PX) / 2, row + 3) + row / 2; // clear of the symbol and its label
  const taken = new Set(current.map(f => key(f.geometry.coordinates))), spots = new Map(), features = [];
  for (const f of fc.features) {
    const job = _jobId(f.properties), point = f.geometry?.type === 'Point';
    if (!job) { features.push(f); continue; }
    const copy = Object.assign({}, f, { properties: Object.assign({}, f.properties, { _job: String(job), _dy: 0 }) });
    if (!point) { features.push(copy); continue; }
    const k = key(f.geometry.coordinates), here = spots.get(k) || new Map();
    if (!here.has(job)) here.set(job, copy); // the same job twice on one spot is one label
    spots.set(k, here);
  }
  for (const [k, here] of spots) [...here.keys()].sort((a, b) => a - b).forEach((job, i) => {
    const f = here.get(job);
    f.properties._dy = taken.has(k) ? under + i * row : (i - (here.size - 1) / 2) * row;
    features.push(f);
  });
  return Object.assign({}, fc, { features });
}

// ---------- survey marks: two LINZ layers combined into one point per mark ----------
const MARK_FIELDS = { key: 'geodetic_code', heightField: 'normal_orthometric_height', systemField: 'coordinate_system', conditionField: 'mark_condition',
  nzvd: 'New Zealand Vertical Datum 2016', avd: 'Auckland Vertical Datum 1946', gone: ['Destroyed', 'Searched For and Not Found'] };
const norm = s => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const mm = h => h.toFixed(3);

/** Marks (`base`) and the heights layer (`joined`), both as GeoJSON in degrees, combined on the shared field (geodetic_code): one point per mark, whichever layer has it.
 *  Added to each mark: nzvd_height, nzvd_height_calc, and for the map `_above` ("10.302 NZVD"), `_below` ("10.278 Calc") and `_gone` (Destroyed / not found).
 *  A mark has one height record per coordinate system. Only NZVD2016 heights are ever shown: the record's own NZVD2016 height above the point, and, for a mark that has an
 *  Auckland 1946 height, that height minus LINZ's grid offset (converted to NZVD2016) below it as "Calc", whether or not the mark also has an NZVD2016 record.
 *  Outside the grid (Auckland, Hamilton, Tauranga) there is no conversion and nothing is shown for the Auckland 1946 height. */
export function _mergeMarks(base, joined, opt = {}) {
  const o = Object.assign({}, MARK_FIELDS, opt), entries = new Map();
  let anon = 0;
  const entry = (f, code, lite) => { const k = code == null || code === '' ? 'anon' + anon++ : String(code); let e = entries.get(k); if (!e) { e = { f, lite, nzvd: null, avd: null, hasAvd: false, condition: '' }; entries.set(k, e); } return e; }; // lite: the mark is known only from its heights record
  for (const f of base?.features || []) { const e = entry(f, f?.properties?.[o.key], false); if (!e.condition) e.condition = f.properties?.[o.conditionField] || ''; }
  for (const f of joined?.features || []) {
    const p = f?.properties || {}, code = p[o.key];
    if (code == null || code === '') continue;
    const e = entry(f, code, true), sys = norm(p[o.systemField]), h = p[o.heightField] == null || p[o.heightField] === '' ? NaN : Number(p[o.heightField]); // (a null height is no height, not 0)
    if (sys === norm(o.nzvd) && e.nzvd == null && Number.isFinite(h)) e.nzvd = h;
    if (sys === norm(o.avd)) { e.hasAvd = true; if (e.avd == null && Number.isFinite(h)) e.avd = h; }
    if (!e.condition) e.condition = p[o.conditionField] || '';
  }
  const gone = new Set((o.gone || []).map(norm)), features = [];
  for (const e of entries.values()) {
    const props = Object.assign({}, e.f.properties), c = _centre(e.f.geometry);
    if (e.lite) { delete props[o.heightField]; delete props[o.systemField]; props._lite = true; } // only the heights record is known: no raw height or datum shown; tapping fetches the mark's own record (_fullMark)
    if (e.nzvd != null) { props.nzvd_height = e.nzvd; props._above = `${mm(e.nzvd)} NZVD`; }
    const calc = e.avd != null && c ? nzvdFromAvd1946(e.avd, c[0], c[1]) : null; // Auckland 1946 height -> NZVD2016 (the AVD figure itself is never shown)
    if (calc != null) { props.nzvd_height_calc = calc; props._below = `${mm(calc)} Calc`; }
    if (e.nzvd != null || e.avd != null) props._height = true; // has a height (NZVD2016 or Auckland 1946), shown or not: drawn as a green triangle
    if (gone.has(norm(e.condition))) props._gone = true;
    features.push(Object.assign({}, e.f, { properties: props }));
  }
  return { type: 'FeatureCollection', features };
}

/** Which part of a survey-marks layer to load at this zoom: 'full' (every mark: marks layer + heights layer), 'heights' (only marks that have a height: the heights layer alone) or '' (nothing).
 *  d.minzoom (default 13) is where every mark loads; d.join.minzoom (default 15) is where the marks with heights start. */
export function _markPhase(zoom, d, heightsOnly) {
  if (heightsOnly) return d?.join && zoom >= Math.min(d.minzoom ?? 13, d.join.minzoom ?? 15) ? 'heights' : ''; // only the height button is on: load them wherever they are drawn
  const full = d?.minzoom ?? 13, heights = d?.join ? (d.join.minzoom ?? 15) : null;
  return zoom >= full ? 'full' : heights != null && zoom >= heights ? 'heights' : '';
}
/** WFS request for one mark's own record in the marks layer, by its code. */
export function _markUrl(d, code, key = MARK_FIELDS.key) {
  const u = new URL(d.url, location.href), p = u.searchParams, v = String(d.version || '2.0.0'), v1 = v.startsWith('1.');
  const name = d.typeName || p.get('typeNames') || p.get('typeName');
  if (!name) throw new Error('no WFS layer name');
  ['typeName', 'typeNames', 'bbox', 'count', 'maxFeatures', 'outputFormat', 'srsName', 'version', 'request', 'service', 'cql_filter'].forEach(k => { p.delete(k); p.delete(k.toUpperCase()); });
  p.set('service', 'WFS'); p.set('version', v); p.set('request', 'GetFeature'); p.set(v1 ? 'typeName' : 'typeNames', name);
  p.set('outputFormat', d.outputFormat || 'application/json'); p.set('srsName', 'EPSG:3857'); p.set('cql_filter', `${key}='${String(code).replace(/'/g, "''")}'`);
  p.set(v1 ? 'maxFeatures' : 'count', 5);
  return u;
}
/** A mark known only from its heights record, with the mark's own record from the marks layer: the same attributes as a mark loaded with both (the computed _above / _below / heights stay). */
export function _fullMark(lite, full) {
  const keep = {};
  for (const [k, v] of Object.entries(lite || {})) if ((k.startsWith('_') && k !== '_lite') || k.startsWith('nzvd_height')) keep[k] = v;
  return Object.assign({}, full?.properties || {}, keep);
}

/** WFS answers stop at the requested count (default 1000): a full answer is almost certainly cut off part-way. */
export function _capped(fc, max = 1000) { return fc?.capped ?? (fc?.features?.length ?? 0) >= max; } // (`capped` is set when built from squares)
/** What the survey marks layer shows from what was fetched. phase 'heights': the marks that have a height (`data` unused). phase 'full': every mark, unless the marks answer was cut off at the
 *  limit (too many in view): then the horizontal-only marks are dropped and only the marks with a height (the heights layer) are shown, with a note. `heights` null = that request failed (`failed` says why). */
export function _markView(phase, data, heights, d, failed = '') {
  const cap = d.maxFeatures ?? 1000, hcap = d.join?.maxFeatures ?? cap, none = { type: 'FeatureCollection', features: [] };
  const more = !_capped(heights, hcap) ? '' : heights.parts ? ' Some of those are not shown.' : ` Only the first ${heights.features.length} of those are shown.`;
  if (phase === 'heights') return { fc: _mergeMarks(null, heights, d.marks), note: more ? 'Zoom in to see more marks with heights.' + more : '' };
  if (_capped(data, cap)) {
    if (!heights) return { fc: none, note: 'Too many marks here, and the heights failed to load' + (failed ? ': ' + failed : '') + '. Zoom in.' };
    return { fc: _mergeMarks(null, heights, d.marks), note: 'Too many marks here, so only marks with a height are shown. Zoom in for all.' + more };
  }
  return { fc: _mergeMarks(data, heights, d.marks), note: failed ? 'heights failed: ' + failed : more ? 'Some heights are missing. Zoom in.' : '' };
}

/** Which parts of a layer are shown: `own` = the layer's own button is on (everything); `heights` = the layer's height marks, which also show when the layer's
 *  `heightGroup` button is on. `item` is an entry of the style's `info`. */
export function _visibility(item, cfg, saved) {
  const groups = cfg?.groups || [], on = id => { const g = groups.find(x => x.id === id); return !!g && isOn(g, saved); };
  const own = on(item.group), heightsOnly = !!item.def?.heightGroup && on(item.def.heightGroup);
  return { own, heights: own || heightsOnly, heightsOnly: !own && heightsOnly };
}

// ---------- road and place names over the aerial: a LINZ vector style (`basemap.labels` in layers.json) ----------
/** The parts of a LINZ style (labels-v2) that go over the basemap: its vector sources, their line / area / name layers, fonts and icons. Ids get a `bml:` prefix so
 *  they can never clash with the app's own. LINZ addresses that start with "/" or have no key are completed from the style's own URL. */
export function _labelStyle(json, styleUrl) {
  if (!json?.sources || !Array.isArray(json.layers)) throw new Error('not a map style');
  const base = new URL(styleUrl), api = base.searchParams.get('api');
  const full = u => {
    let s = String(u).replace('{tileMatrix}', 'WebMercatorQuad');
    if (s.startsWith('/')) s = base.origin + s;
    if (api && s.startsWith(base.origin + '/') && !/[?&]api=/.test(s)) s += (s.includes('?') ? '&' : '?') + 'api=' + encodeURIComponent(api);
    return s;
  };
  const sources = {}, layers = [];
  for (const l of json.layers) {
    const s = json.sources[l.source];
    if (s?.type !== 'vector') continue; // no background or imagery: the basemap stays as it is
    const src = 'bml:' + l.source;
    sources[src] ??= Object.assign({}, s, s.url ? { url: full(s.url) } : {}, s.tiles ? { tiles: s.tiles.map(full) } : {});
    layers.push(Object.assign({}, l, { id: 'bml:' + l.id, source: src }));
  }
  const extra = {};
  if (json.glyphs) extra.glyphs = full(json.glyphs);
  if (json.sprite) extra.sprite = Array.isArray(json.sprite) ? json.sprite.map(x => Object.assign({}, x, { url: full(x.url) })) : full(json.sprite);
  return { sources, layers, extra };
}

// ---------- style from layers.json (pure: no browser needed, so it can be tested) ----------
export function _buildStyle(cfg, fileTexts, saved, me, sel, names) {
  const keys = cfg?.keys || {}, sources = {}, layers = [], overlay = [], info = [], labels = {};
  const cur = _currentJobs(fileTexts, null);
  const bm = cfg?.basemap;
  if (bm) {
    sources.basemap = { type: 'raster', tiles: [resolve(bm.url, keys)], tileSize: bm.tileSize || 256, maxzoom: bm.maxzoom ?? 22, attribution: bm.attribution || '' };
    layers.push({ id: 'basemap', type: 'raster', source: 'basemap' });
  } else layers.push({ id: 'bg', type: 'background', paint: { 'background-color': '#1b2230' } });
  if (names) { Object.assign(sources, names.sources); layers.push(...names.layers); } // directly above the basemap, under everything of ours

  (cfg?.groups || []).forEach(g => {
    const vis = isOn(g, saved) ? 'visible' : 'none';
    (g.layers || []).forEach(d => {
      if (!d || !d.id || !d.type) return;
      const src = 'src:' + d.id, ids = [], url = resolve(d.url, keys), tok = d.token ? encodeURIComponent(resolve(d.token, keys)) : '';
      const jobsLayer = isJobsLayer(d), hmin = d.type === 'wfs' && d.join ? (d.join.minzoom ?? 15) : null,
        minz = hmin != null ? Math.min(d.minzoom ?? JOBS_MINZOOM, hmin) : d.minzoom ?? (jobsLayer ? JOBS_MINZOOM : undefined); // survey marks: the lower of 'every mark' and 'marks with heights'
      const zoom = o => Object.assign(o, minz != null ? { minzoom: minz } : {}, d.maxzoom != null ? { maxzoom: d.maxzoom } : {});
      const add = l => { overlay.push(l); ids.push(l.id); };
      // survey marks with a second button for just the marks that have a height: those parts (triangle, their labels) are listed in `hids` and show when either button is on
      const hg = d.heightGroup ? (cfg?.groups || []).find(x => x.id === d.heightGroup) : null, hids = [];
      const visH = !hg ? vis : (vis === 'visible' || isOn(hg, saved)) ? 'visible' : 'none';
      const addH = l => { add(l); if (hg) hids.push(l.id); };
      const raster = (tiles, tileSize, tiled) => {
        // tiled layers stop at the zoom their tiles exist at and are stretched beyond it; drawn-on-request layers (arcgis export) make an image at any zoom
        sources[src] = { type: 'raster', tiles: [tiles], tileSize, attribution: d.attribution || '' };
        if (d.tileMaxzoom != null || tiled) sources[src].maxzoom = d.tileMaxzoom ?? 19;
        add(zoom({ id: d.id + ':raster', type: 'raster', source: src, layout: { visibility: vis }, paint: { 'raster-opacity': d.opacity ?? 1 } }));
      };
      const q = (p, extra) => `${url.replace(/\/$/, '')}/${p}${tok ? (p.includes('?') ? '&' : '?') + 'token=' + tok : ''}${extra || ''}`;
      switch (d.type) {
        case 'raster-tiles': raster(url, d.tileSize || 256, true); break;
        case 'arcgis-tiles': raster(q('tile/{z}/{y}/{x}'), 256, true); break;
        case 'arcgis-dynamic': raster(q('export?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&format=' + (d.format || 'png32') + '&transparent=true&f=image' + (d.layers ? '&layers=show:' + d.layers.join(',') : '')), 512); break;
        case 'arcgis-image': raster(q('exportImage?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&format=png&f=image'), 512); break;
        case 'geojson-dropbox': case 'geojson': case 'wfs': case 'arcgis-features': {
          let data = GJ;
          if (d.type === 'geojson-dropbox') { try { data = JSON.parse(fileByName(fileTexts || {}, d.path) || 'null') || GJ; } catch (e) { data = GJ; } }
          const jlab = jobsLayer ? Object.assign({}, typeof d.label === 'string' ? {} : d.label, { color: '#ff9f0a', halo: '#ffffff' }) : null; // job numbers: the orange and white the job dots had
          if (jobsLayer) data = _jobLabels(_withoutCurrent(data, cur.jobs), cur.features, jlab, cfg?.jobSymbol);
          sources[src] = d.type === 'geojson' ? { type: 'geojson', data: url } : { type: 'geojson', data };
          const st = Object.assign({ color: '#ff9f0a', width: 2, opacity: 1, fillOpacity: 0.2, radius: 5 }, d.style);
          const isPoint = ['==', ['geometry-type'], 'Point'], notPoint = ['!=', ['geometry-type'], 'Point'];
          const marks = d.type === 'wfs' && (d.join || d.marks), notGone = ['!', ['to-boolean', ['get', '_gone']]];
          add(zoom({ id: d.id + ':fill', type: 'fill', source: src, filter: ['==', ['geometry-type'], 'Polygon'], layout: { visibility: vis },
            paint: { 'fill-color': st.fill || st.color, 'fill-opacity': st.fillOpacity } }));
          add(zoom({ id: d.id + ':line', type: 'line', source: src, filter: notPoint, layout: { visibility: vis, 'line-cap': 'round', 'line-join': 'round' },
            paint: Object.assign({ 'line-color': st.color, 'line-width': st.width, 'line-opacity': st.opacity }, st.dash ? { 'line-dasharray': st.dash } : {}) }));
          const hasHeight = ['to-boolean', ['get', '_height']];
          // Survey marks are drawn bottom to top: destroyed / not found (a red cross), then the ordinary marks (dots), then marks with a height (green upside-down
          // triangles), so a gone mark never covers one that can still be used. Labels come after all of them.
          if (marks) add(zoom({ id: d.id + ':gone', type: 'symbol', source: src, filter: ['all', isPoint, ['to-boolean', ['get', '_gone']]],
            layout: { visibility: vis, 'icon-image': 'cross:' + (st.goneColor || '#ff3b30'), 'icon-allow-overlap': true, 'icon-ignore-placement': true } }));
          add(zoom({ id: d.id + ':circle', type: 'circle', source: src, filter: marks ? ['all', isPoint, notGone, ['!', hasHeight]] : jobsLayer ? ['all', isPoint, ['!', ['has', '_job']]] : isPoint, layout: { visibility: vis },
            paint: { 'circle-radius': st.radius, 'circle-color': st.fill || st.color, 'circle-stroke-color': st.stroke || '#ffffff', 'circle-stroke-width': st.strokeWidth ?? 1.5, 'circle-opacity': st.opacity } }));
          if (marks) addH(zoom({ id: d.id + ':height', type: 'symbol', source: src, filter: ['all', isPoint, notGone, hasHeight],
            layout: { visibility: visH, 'icon-image': 'tri:' + (st.heightColor || '#2fb24c'), 'icon-allow-overlap': true, 'icon-ignore-placement': true } }));
          if (jobsLayer) { // the job number alone, always drawn (a label that was dropped to avoid a clash would hide the job)
            labels[d.id] = jlab;
            const img = ['concat', 'lbl:', d.id, ':', ['get', '_job']], lz = o => (jlab.minzoom != null ? Object.assign(o, { minzoom: Math.max(jlab.minzoom, o.minzoom ?? 0) }) : o);
            add(lz(zoom({ id: d.id + ':label-pt', type: 'symbol', source: src, filter: ['all', ['has', '_job'], isPoint],
              layout: { visibility: vis, 'icon-image': img, 'icon-anchor': 'center', 'icon-offset': ['interpolate', ['linear'], ['get', '_dy'], -10000, ['literal', [0, -10000]], 10000, ['literal', [0, 10000]]], 'icon-allow-overlap': true } })));
            add(lz(zoom({ id: d.id + ':label', type: 'symbol', source: src, filter: ['all', ['has', '_job'], notPoint], layout: { visibility: vis, 'icon-image': img, 'icon-anchor': 'center', 'icon-padding': 2 } })));
          } else if (d.label) {
            const lab = typeof d.label === 'string' ? { field: d.label } : d.label;
            labels[d.id] = lab;
            const img = ['concat', 'lbl:', d.id, ':', ['to-string', ['get', lab.field]]];
            const lz = o => (lab.minzoom != null ? Object.assign(o, { minzoom: Math.max(lab.minzoom, o.minzoom ?? 0) }) : o); // the label's own zoom, but never earlier than its layer's
            const hz = o => (lab.minzoom != null ? Object.assign(o, { minzoom: Math.max(Math.min(lab.minzoom, hmin ?? lab.minzoom), o.minzoom ?? 0) }) : o); // height labels: from the heights zoom, not the name's (never earlier than the layer's)
            const ptLayout = (v, a) => ({ visibility: v, 'icon-image': img, 'icon-anchor': 'left', 'icon-offset': [(st.radius || 5) + 3, 0], 'icon-padding': 2 });
            if (hg && marks) { // the name beside a mark that has a height follows the height button too; every other name only the layer's own
              const live = ['all', hasHeight, notGone];
              add(lz(zoom({ id: d.id + ':label-pt', type: 'symbol', source: src, filter: ['all', ['has', lab.field], isPoint, ['!', live]], layout: ptLayout(vis) })));
              addH(lz(zoom({ id: d.id + ':label-pth', type: 'symbol', source: src, filter: ['all', ['has', lab.field], isPoint, live], layout: ptLayout(visH) })));
            } else add(lz(zoom({ id: d.id + ':label-pt', type: 'symbol', source: src, filter: ['all', ['has', lab.field], isPoint], layout: ptLayout(vis) })));
            add(lz(zoom({ id: d.id + ':label', type: 'symbol', source: src, filter: ['all', ['has', lab.field], notPoint],
              layout: { visibility: vis, 'icon-image': img, 'icon-anchor': 'center', 'icon-padding': 2 } })));
            if (marks) { // heights: the NZVD2016 height above the point, the NZVD2016 height calculated from Auckland 1946 below it (the name stays beside it)
              const r = (st.radius || 5) + 3, h = f => ['concat', 'lbl:', d.id, ':', ['to-string', ['get', f]]];
              const above = (f, anchor, off, suffix, filter, v, adder) => adder(hz(zoom({ id: d.id + ':label-' + suffix, type: 'symbol', source: src, filter,
                layout: { visibility: v, 'icon-image': h(f), 'icon-anchor': anchor, 'icon-offset': [0, off], 'icon-padding': 2 } })));
              const gone = ['to-boolean', ['get', '_gone']];
              // (with a height button, the heights of gone marks stay with the layer's own button: a gone mark has no triangle to go with them)
              above('_above', 'bottom', -r, 'above', hg ? ['all', ['has', '_above'], isPoint, notGone] : ['all', ['has', '_above'], isPoint], hg ? visH : vis, hg ? addH : add);
              above('_below', 'top', r, 'below', hg ? ['all', ['has', '_below'], isPoint, notGone] : ['all', ['has', '_below'], isPoint], hg ? visH : vis, hg ? addH : add);
              if (hg) {
                above('_above', 'bottom', -r, 'above-g', ['all', ['has', '_above'], isPoint, gone], vis, add);
                above('_below', 'top', r, 'below-g', ['all', ['has', '_below'], isPoint, gone], vis, add);
              }
            }
          }
          if (jobsLayer) { // the jobs on the schedule: a picture each (named by `marker`), at every zoom, and with the same group button as the other jobs
            const csrc = 'src:current-jobs', cids = [], lab = d.label && (typeof d.label === 'string' ? { field: d.label } : d.label), sym = cfg?.jobSymbol || {};
            const cf = _currentJobs(fileTexts, lab?.field).features;
            sources[csrc] = { type: 'geojson', data: { type: 'FeatureCollection', features: cf } };
            const ca = l => { overlay.push(l); cids.push(l.id); };
            ca({ id: 'current-jobs:symbol', type: 'symbol', source: csrc, layout: { visibility: vis, 'icon-image': ['get', 'marker'], 'icon-anchor': sym.anchor || 'center', 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
            if (lab) ca(Object.assign({ id: 'current-jobs:label', type: 'symbol', source: csrc, filter: ['has', lab.field],
              layout: { visibility: vis, 'icon-image': ['concat', 'lbl:', d.id, ':', ['to-string', ['get', lab.field]]], 'icon-anchor': 'top', 'icon-offset': [0, 3], 'icon-padding': 2 } }, lab.minzoom != null ? { minzoom: lab.minzoom } : {}));
            info.push({ group: g.id, def: { id: 'current-jobs', name: d.name || 'Jobs', type: 'geojson', label: lab, currentJobs: true }, ids: cids, src: csrc });
          }
          break;
        }
        default: return;
      }
      info.push({ group: g.id, def: Object.assign({}, d, { url }, d.token ? { token: resolve(d.token, keys) } : {}, jobsLayer ? { jobsLayer: true } : {}, d.join ? { join: Object.assign({}, d.join, { url: resolve(d.join.url, keys) }) } : {}), ids, hids, src });
    });
  });

  // images first, then points/lines/areas/labels, so job labels are never hidden under a raster layer
  layers.push(...overlay.filter(l => l.type === 'raster'), ...overlay.filter(l => l.type !== 'raster'));

  // the item(s) selected by tapping: outlined on top of everything except your own position
  sources.sel = { type: 'geojson', data: sel || GJ };
  layers.push({ id: 'sel-fill', type: 'fill', source: 'sel', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#00e5ff', 'fill-opacity': 0.18 } });
  layers.push({ id: 'sel-line', type: 'line', source: 'sel', filter: ['!=', ['geometry-type'], 'Point'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#00e5ff', 'line-width': 4 } });
  layers.push({ id: 'sel-pt', type: 'circle', source: 'sel', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 11, 'circle-color': '#00e5ff', 'circle-opacity': 0.2, 'circle-stroke-color': '#00e5ff', 'circle-stroke-width': 3 } });

  // your position: a dot plus an accuracy circle whose radius is metres -> pixels at every zoom
  sources.me = { type: 'geojson', data: me || GJ };
  layers.push({ id: 'me-acc', type: 'circle', source: 'me', paint: {
    'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 0, ['get', 'r0'], 24, ['*', ['get', 'r0'], 16777216]],
    'circle-color': '#0a84ff', 'circle-opacity': 0.14, 'circle-stroke-color': '#0a84ff', 'circle-stroke-width': 1, 'circle-pitch-scale': 'map' } });
  layers.push({ id: 'me-dot', type: 'circle', source: 'me', paint: { 'circle-radius': 8, 'circle-color': '#0a84ff', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3 } });
  return { style: Object.assign({ version: 8, sources, layers }, names?.extra), info, labels };
}

// ---------- features fetched for the visible area (WFS, ArcGIS feature layers) ----------
const mercToLonLat = (x, y) => [x / 20037508.34 * 180, (2 * Math.atan(Math.exp(y / 6378137)) - Math.PI / 2) * 180 / Math.PI];
function reproject(c) {
  if (typeof c[0] === 'number') return Math.abs(c[0]) > 180 || Math.abs(c[1]) > 90 ? mercToLonLat(c[0], c[1]) : [c[0], c[1]];
  return c.map(reproject);
}
export function _fixCoords(fc) { (fc.features || []).forEach(f => { if (f.geometry && f.geometry.coordinates) f.geometry.coordinates = reproject(f.geometry.coordinates); }); return fc; }

export function _bboxUrl(d, b, only) { // only = { field, clause }: a server-side filter (WFS)
  const [[w, s], [e, n]] = [b[0], b[1]], max = d.maxFeatures ?? 1000;
  if (d.type === 'wfs') {
    const toM = (lon, lat) => [lon * 20037508.34 / 180, Math.log(Math.tan((90 + lat) * Math.PI / 360)) * 6378137];
    const [x1, y1] = toM(w, s), [x2, y2] = toM(e, n), u = new URL(d.url, location.href), p = u.searchParams, v = String(d.version || '2.0.0'), v1 = v.startsWith('1.');
    const name = d.typeName || p.get('typeNames') || p.get('typeName');
    if (!name) throw new Error('no WFS layer name');
    ['typeName', 'typeNames', 'bbox', 'count', 'maxFeatures', 'outputFormat', 'srsName', 'version', 'request', 'service'].forEach(k => { p.delete(k); p.delete(k.toUpperCase()); });
    p.set('service', 'WFS'); p.set('version', v); p.set('request', 'GetFeature'); p.set(v1 ? 'typeName' : 'typeNames', name);
    p.set('outputFormat', d.outputFormat || 'application/json'); p.set('srsName', 'EPSG:3857'); p.set('bbox', [x1, y1, x2, y2, 'EPSG:3857'].join(','));
    p.set(v1 ? 'maxFeatures' : 'count', max);
    if (only) { // bbox and cql_filter cannot be sent together, so the box goes inside the filter (LINZ: latitude first)
      const own = p.get('cql_filter');
      p.delete('bbox'); p.set('cql_filter', `bbox(${only.field},${s},${w},${n},${e}) AND ${only.clause}${own ? ` AND (${own})` : ''}`);
    }
    return u;
  }
  const u = new URL(d.url.replace(/\/$/, '') + '/query'), p = u.searchParams;
  p.set('f', 'geojson'); p.set('where', d.where || '1=1'); p.set('outFields', '*'); p.set('returnGeometry', 'true');
  p.set('geometry', [w, s, e, n].join(',')); p.set('geometryType', 'esriGeometryEnvelope'); p.set('inSR', '4326'); p.set('outSR', '4326');
  p.set('spatialRel', 'esriSpatialRelIntersects'); p.set('resultRecordCount', max);
  if (d.token) p.set('token', d.token);
  return u;
}

function setNote(name, text) { if (text) notes.set(name, text); else notes.delete(name); renderNote(); }
function renderNote() { const n = $('map-note'); if (n) n.textContent = [locText, ...[...notes].map(([k, v]) => `${k}: ${v}`)].filter(Boolean).slice(0, 3).join(' · '); }

async function fetchFeatures(url, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const data = await r.json().catch(e => { if (e.name === 'AbortError') throw e; throw new Error('not GeoJSON'); });
  if (!Array.isArray(data.features)) throw new Error(data.error?.message || 'not GeoJSON');
  return _fixCoords(data);
}
const tiles = _loader(fetchFeatures);
async function getTiles(def, bounds, zoom, signal, only, split = 0) {
  const cap = def.maxFeatures ?? 1000, urlFor = t => String(_bboxUrl(def, _tileBounds(t), only));
  const done = await Promise.allSettled(_tileList(bounds, zoom, urlFor, tiles.peek, cap).map(t => _loadSplit(t, urlFor, u => tiles.get(u, signal), cap, split)));
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const ok = done.filter(r => r.status === 'fulfilled'), bad = done.find(r => r.status === 'rejected');
  if (bad && !ok.length) throw bad.reason;
  return Object.assign(_mergeTiles(ok.flatMap(r => r.value), cap), bad ? { partial: bad.reason.message } : {}); // one failed square does not hold back the rest
}

// The heights are asked for by datum only. That is trusted only after the server's filtered answer has been seen to hold
// every wanted row of an unfiltered one (a wrong column name or axis order would otherwise hide heights without a word).
const filterOk = new Map(); // heights url -> true | false
export async function _getHeights(jd, marks, load) {
  const o = Object.assign({}, MARK_FIELDS, marks), want = [o.nzvd, o.avd];
  const only = { field: jd.geomField || 'shape', clause: `${o.systemField} IN (${want.map(x => `'${String(x).replace(/'/g, "''")}'`).join(',')})` };
  const state = jd.serverFilter === false ? false : filterOk.get(jd.url);
  const soft = e => { if (e.name === 'AbortError') throw e; return null; };
  if (state === false) return load();
  if (state) { const got = await load(only).catch(soft); if (got) return got; filterOk.set(jd.url, false); return load(); }
  const [all, some] = await Promise.all([load(), load(only).catch(soft)]);
  if (!some) { filterOk.set(jd.url, false); return all; }
  const key = f => JSON.stringify([f.properties?.[o.key], norm(f.properties?.[o.systemField]), f.properties?.[o.heightField]]);
  const need = all.features.filter(f => want.map(norm).includes(norm(f.properties?.[o.systemField])));
  if (!need.length || some.capped || some.partial || all.partial) return all; // nothing to judge by yet
  const have = new Set(some.features.map(key)), ok = need.every(f => have.has(key(f)));
  filterOk.set(jd.url, ok);
  return ok ? some : all;
}

/** Label pictures of a layer that no feature shown uses any more, once there are more than `max`. */
export function _staleLabels(ids, layer, fc, fields, max = 1200) {
  const prefix = `lbl:${layer}:`, mine = ids.filter(id => id.startsWith(prefix));
  if (mine.length <= max) return [];
  const used = new Set((fc.features || []).flatMap(f => fields.map(k => prefix + String(f.properties?.[k]))));
  return mine.filter(id => !used.has(id));
}

async function refresh(item) {
  const d = item.def, name = d.name || d.id, minz = d.minzoom ?? (d.type === 'wfs' ? 13 : 12), vis = _visibility(item, config, groupsOn());
  const zoom = map.getZoom(), phase = d.join ? _markPhase(zoom, d, vis.heightsOnly) : zoom >= minz ? 'full' : '';
  const old = ctl.get(d.id);
  if (!vis.heights || !phase) { old?.abort(); setNote(name, ''); return; } // not switched on, or too far out
  const c = new AbortController(); ctl.set(d.id, c); old?.abort();
  try {
    const bounds = map.getBounds().toArray(), signal = c.signal;
    let data = null, heights = null, failed = '';
    if (d.type !== 'wfs') data = await fetchFeatures(_bboxUrl(d, bounds), signal);
    else if (!d.join) data = await getTiles(d, bounds, zoom, signal);
    else {
      // survey marks: the marks and their heights are two layers; one point per mark
      const jd = Object.assign({}, d.join, { type: 'wfs', version: d.join.version ?? d.version, maxFeatures: d.join.maxFeatures ?? d.maxFeatures });
      const getH = () => _getHeights(jd, d.marks, only => getTiles(jd, bounds, zoom, signal, only, 2)); // (heights are never left cut off if quarters can help)
      if (phase === 'heights') heights = await getH();
      else [data, heights] = await Promise.all([getTiles(d, bounds, zoom, signal), getH().catch(e => { if (e.name === 'AbortError') throw e; failed = e.message; return null; })]);
    }
    if (signal.aborted) return;
    const source = map.getSource(item.src), parts = [...(data?.parts || [data]), ...(heights?.parts || [heights])], was = lastData.get(d.id);
    // the same squares as are on the map already: nothing to redraw
    if (source && !failed && was && was.source === source && was.phase === phase && was.parts.length === parts.length && was.parts.every((p, i) => p === parts[i])) { setNote(name, was.note); return; }
    const view = d.join ? _markView(phase, data, heights, d, failed)
      : { fc: data, note: data.capped ? 'Some features are not shown. Zoom in.' : '' };
    const partial = data?.partial || heights?.partial;
    source?.setData(view.fc); setNote(name, partial ? `Some areas did not load (${partial}). Move the map to retry.` : view.note);
    if (!source) return;
    lastData.set(d.id, { source: failed || partial ? null : source, phase, parts, note: view.note });
    const lab = built.labels[d.id];
    if (lab && map.listImages) _staleLabels(map.listImages(), d.id, view.fc, [lab.field, '_above', '_below']).forEach(id => map.removeImage(id));
  } catch (e) {
    if (e.name !== 'AbortError') setNote(name, 'failed: ' + e.message + (/fetch|network/i.test(e.message) ? ' (server may not allow browser access)' : ''));
  }
}
function refreshAll() {
  (built?.info || []).filter(i => VECTOR_FETCHED.has(i.def.type)).forEach(i => {
    clearTimeout(timers.get(i.def.id)); timers.set(i.def.id, setTimeout(() => refresh(i), 150));
  });
}

// Opens the connections to the map servers early. Their addresses are only known from layers.json.
const connected = new Set();
export function _origins(cfg) {
  const urls = [cfg?.basemap?.url, ...(cfg?.groups || []).flatMap(g => (g.layers || []).filter(l => l.type === 'wfs').flatMap(l => [l.url, l.join?.url]))];
  return [...new Set(urls.map(u => { try { const x = new URL(resolve(u, cfg?.keys)); return x.protocol === 'https:' ? x.origin : null; } catch (e) { return null; } }).filter(Boolean))];
}
function preconnect() {
  for (const href of _origins(config)) {
    if (connected.has(href)) continue;
    connected.add(href);
    document.head.append(Object.assign(document.createElement('link'), { rel: 'preconnect', href, crossOrigin: 'anonymous' }));
  }
}

// ---------- labels are drawn as small images, so no font server is needed and macrons etc. just work ----------
function labelImage(id) {
  const m = /^lbl:([^:]+):([\s\S]*)$/.exec(id);
  if (!m || !built) return null;
  const lab = built.labels[m[1]] || {}, text = m[2], dpr = Math.min(window.devicePixelRatio || 1, 3), size = lab.size || 13;
  const font = `${lab.bold === false ? '' : '700 '}${size * dpr}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  const c = document.createElement('canvas'), g = c.getContext('2d');
  g.font = font;
  const pad = Math.ceil(3 * dpr), w = Math.ceil(g.measureText(text).width) + 2 * pad, h = Math.ceil(size * dpr * 1.3) + 2 * pad;
  c.width = w; c.height = h;
  g.font = font; g.textBaseline = 'middle'; g.lineJoin = 'round'; g.lineWidth = 3 * dpr;
  g.strokeStyle = lab.halo || '#000000'; g.strokeText(text, pad, h / 2);
  g.fillStyle = lab.color || '#ffffff'; g.fillText(text, pad, h / 2);
  return { data: g.getImageData(0, 0, w, h), pixelRatio: dpr };
}

/** The red cross for destroyed / not found marks: `cross:#ff3b30`. A white outline keeps it visible on any aerial. */
function crossImage(id) {
  const m = /^cross:(.+)$/.exec(id);
  if (!m) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 3), size = 22 * dpr, c = document.createElement('canvas'), g = c.getContext('2d'), a = size * 0.2, b = size * 0.8;
  c.width = size; c.height = size; g.lineCap = 'round';
  for (const [w, col] of [[5.5 * dpr, '#ffffff'], [3 * dpr, m[1]]]) { g.lineWidth = w; g.strokeStyle = col; g.beginPath(); g.moveTo(a, a); g.lineTo(b, b); g.moveTo(b, a); g.lineTo(a, b); g.stroke(); }
  return { data: g.getImageData(0, 0, size, size), pixelRatio: dpr };
}

/** The green upside-down triangle for marks with a height: `tri:#2fb24c`. A white outline keeps it visible on any aerial. */
function triangleImage(id) {
  const m = /^tri:(.+)$/.exec(id);
  if (!m) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 3), size = 20 * dpr, c = document.createElement('canvas'), g = c.getContext('2d'), p = size * 0.1;
  c.width = size; c.height = size; g.lineJoin = 'round';
  g.beginPath(); g.moveTo(p, p + size * 0.06); g.lineTo(size - p, p + size * 0.06); g.lineTo(size / 2, size - p); g.closePath(); // point down
  g.lineWidth = 3 * dpr; g.strokeStyle = '#ffffff'; g.stroke();
  g.fillStyle = m[1]; g.fill();
  return { data: g.getImageData(0, 0, size, size), pixelRatio: dpr };
}

// ---------- tap an item: info panel at the bottom (tabs when several items are under the finger) ----------
function setHighlight(h) {
  selFC = h ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: h.geometry }] } : GJ;
  map?.getSource('sel')?.setData(selFC);
}
function closePanel() {
  hits = []; hitIdx = 0; jobNotes.clear();
  const p = $('map-panel'); if (p) p.hidden = true;
  $('tab-maps')?.classList.remove('has-panel');
  setHighlight(null);
}
function renderPanel() {
  const tabs = $('map-panel-tabs'), body = $('map-panel-body'), h = hits[hitIdx];
  tabs.hidden = hits.length < 2;
  tabs.replaceChildren(...hits.map((x, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'mp-tab-' + i; b.className = 'mp-tab'; b.textContent = x.tab;
    b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(i === hitIdx)); b.tabIndex = i === hitIdx ? 0 : -1;
    if (i === hitIdx) b.setAttribute('aria-controls', 'map-panel-body');
    b.onclick = () => selectHit(i);
    return b;
  }));
  const job = _jobId(h.props);
  // a job shows only its `label` (no attribute names, no table); anything else on the map shows its attributes as before
  const title = job ? (labelOf(h.props) || h.value || 'Job ' + job) : (h.value ? `${h.name}: ${h.value}` : h.name);
  body.innerHTML = `<h3 class="mp-title">${esc(title)}</h3>` + (h.note ? `<p class="hint mp-note">${esc(h.note)}</p>` : '')
    + (job ? '<div id="mp-job" class="mp-job" aria-live="polite"></div><div id="mp-mjf" class="mp-mjf"></div>' : popupHtml(h.props, h.fields));
  if (job) { lookUpNotes(job); mjf_mount($('mp-mjf'), job); }
  body.setAttribute('aria-labelledby', 'mp-tab-' + hitIdx);
  tabs.children[hitIdx]?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  body.scrollTop = 0;
}
// Job Notes: Rust finds the job's folder in Dropbox and the notes .docx inside it (names are matched loosely), then opens it in the document viewer.
function lookUpNotes(job) {
  if (!jobNotes.has(job)) { jobNotes.set(job, { state: 'loading', text: '' }); window.dispatchEvent(new CustomEvent('job-notes-find', { detail: { job } })); }
  renderJob();
}
function renderJob() {
  const box = $('mp-job'), h = hits[hitIdx], job = h && _jobId(h.props), n = job && jobNotes.get(job);
  if (!box || !n) return;
  const btn = (label, cls, onclick, disabled) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = cls; b.textContent = label; b.onclick = onclick; b.disabled = !!disabled;
    return b;
  };
  const say = (text, cls) => { const p = document.createElement('p'); p.className = 'hint' + (cls ? ' ' + cls : ''); p.textContent = text; return p; };
  // Notes, H&S and Map on one row, Navigate on the next. All blue except Notes: plain while it looks, hatched if there are none (tap to look again), blue when found.
  const row = document.createElement('div'); row.className = 'mp-actions';
  const notes = ev => () => window.dispatchEvent(new CustomEvent('job-notes-' + ev, { detail: { job } }));
  let status = null, nb;
  if (n.state === 'found') { nb = btn('Notes', 'primary', notes('open')); if (!/^job notes\.docx$/i.test(n.text)) status = say(n.text); }
  else if (n.state === 'opening') nb = btn('Opening…', 'primary', null, true);
  else if (n.state === 'loading') { nb = btn('Notes', 'searching', null); nb.setAttribute('aria-busy', 'true'); nb.title = 'Looking for Job Notes…'; }
  else {
    nb = btn('Notes', 'hatched', () => { jobNotes.delete(job); lookUpNotes(job); });
    nb.title = 'No Job Notes found: tap to look again';
    status = say(n.state === 'none' ? n.text : (n.text || 'Could not look for Job Notes'), n.state === 'none' ? '' : 'err');
  }
  row.append(nb);
  // H&S: open the Health & Safety form with this job filled in (xform.js listens)
  row.append(btn('H&S', 'primary', () => document.dispatchEvent(new CustomEvent('job-hs', { detail: { job } }))));
  // Map and Navigate: where this job is (its point, or the middle of its outline)
  const c = _centre(h.geometry);
  if (c) row.append(btn('Map', 'primary', () => jumpToMap(c)));
  // Emails: the job's Emails folder as a list in the document viewer (not on restricted devices: see html[data-restricted]).
  // Folder: the whole job folder to browse. Side by side, Folder on the left, above Navigate.
  if (!document.documentElement.dataset.restricted) {
    row.append(btn('Folder', 'primary mp-folder', () => window.dispatchEvent(new CustomEvent('job-folder-open', { detail: { job } }))));
    row.append(btn('Emails', 'primary mp-emails', () => window.dispatchEvent(new CustomEvent('job-emails-open', { detail: { job } }))));
  }
  if (c) {
    if (document.documentElement.dataset.nav) row.append(btn('Navigate', 'primary mp-nav', () => window.dispatchEvent(new CustomEvent('job-navigate', { detail: { lat: c[1], lon: c[0], label: h.value || h.name } })))); // Rust opens the phone's navigation app (nav.rs); it sets data-nav on phones only
  } else if (!status) status = say('This job is not on the map');
  box.replaceChildren(row, ...(status ? [status] : []));
}

/** Show the map at this spot (the info panel stays open, the item stays outlined). */
function jumpToMap(c) {
  pendingFocus = { lon: c[0], lat: c[1] };
  keepPanel = true; // changing tab normally closes the panel
  const nav = $('nav-maps');
  if (nav) nav.click(); else map_shown();
  keepPanel = false;
}
// New Zealand and all its islands: Auckland and Campbell Islands in the south-west, up to the Kermadecs, east past 180° to the Chathams.
export const NZ_BOUNDS = [[165, -53.2], [184.8, -28.8]];
/** Longitude on the same side of 180° as the box, so the camera can be sent to the Chathams (-176.5 is 183.5). */
export const _nzLon = lon => (lon < 0 ? lon + 360 : lon);

function applyFocus() {
  if (!pendingFocus || !map) return;
  const f = pendingFocus; pendingFocus = null;
  setFollow(false); // going to a job or address lets go of my location
  map.resize();
  map.jumpTo({ center: [_nzLon(f.lon), f.lat], zoom: Math.max(map.getZoom(), 17) });
  const p = $('map-panel'), narrow = matchMedia('(max-width:699px)').matches;
  if (narrow && p && !p.hidden) map.panBy([0, p.offsetHeight / 2], { duration: 0 }); // the panel covers the lower part: put the job in the middle of what is left
}

/** A job number was tapped somewhere (the schedule): open the same info panel as for a tap on the map, found by job_id. */
export function open_job(d) {
  const job = Number(d?.job);
  if (!Number.isInteger(job) || job <= 0) return;
  let list = _jobHits(config, files, job);
  const when = d.date ? new Date(d.date + 'T12:00').toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short' }) : '';
  const note = [d.location, d.task, when, d.struck ? 'struck through on the schedule' : ''].filter(Boolean).join(' · ');
  if (!list.length) { // not on the map (no point for this job): still show the job, with its notes
    const props = { job_id: job }; if (d.location) props.location = d.location; if (d.task) props.task = d.task; if (when) props.date = when;
    list = [{ name: 'Job', value: String(job), props, fields: undefined, geometry: null, tab: 'Job ' + job }];
  }
  list.forEach(h => { h.note = note; });
  openPanel(list, null);
}

/** Called by Rust with how the lookup went (see map_job_notes in lib.rs). Ignored if the panel has since been closed. */
export function map_job_notes(job, state, text) {
  document.dispatchEvent(new CustomEvent('job-notes-state', { detail: { job, state, text } })); // the form's "Job Notes Checked" question listens too
  if (!jobNotes.has(job)) return;
  jobNotes.set(job, { state, text });
  renderJob();
}
// A mark loaded from the heights layer alone (zoomed out): its own record is fetched when it is tapped, so the panel shows what it shows for any other mark.
const fullMarks = new Map();
async function completeMark(h) {
  if (!h?.props?._lite || !h.def?.join) return;
  const code = h.props[h.def.marks?.key ?? MARK_FIELDS.key]; if (code == null || code === '') return;
  const redraw = () => { if (hits.includes(h) && hits[hitIdx] === h) renderPanel(); };
  const apply = full => { h.props = _fullMark(h.props, full); delete h.note; redraw(); };
  if (fullMarks.has(code)) return apply(fullMarks.get(code));
  h.note = 'Loading the mark details…'; redraw();
  try {
    const r = await fetch(_markUrl(h.def, code, h.def.marks?.key));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const data = await r.json().catch(() => { throw new Error('not GeoJSON'); });
    if (!Array.isArray(data.features)) throw new Error(data.error?.message || 'not GeoJSON');
    const f = data.features.find(x => String(x?.properties?.[h.def.marks?.key ?? MARK_FIELDS.key]) === String(code)) || null;
    if (f) fullMarks.set(code, f); // (a mark not in the marks layer keeps the details it has)
    apply(f);
  } catch (e) { h.note = 'Could not load the rest of the details: ' + e.message; redraw(); }
}
function selectHit(i) {
  hitIdx = Math.max(0, Math.min(hits.length - 1, i));
  renderPanel(); setHighlight(hits[hitIdx]);
  $('mp-tab-' + hitIdx)?.focus({ preventScroll: true });
}
function openPanel(list, point) {
  wirePanel();
  hits = list; hitIdx = 0;
  $('map-panel').hidden = false; $('tab-maps').classList.add('has-panel');
  renderPanel(); setHighlight(hits[0]);
  if (!point || !map) return;
  // phone layout: the panel covers the bottom of the map, so slide the map up if the tapped spot would be hidden
  requestAnimationFrame(() => {
    const ph = $('map-panel').offsetHeight, H = map.getContainer().clientHeight;
    if (matchMedia('(max-width:699px)').matches && point.y > H - ph - 40) map.panBy([0, point.y - (H - ph) / 2], { duration: 300 });
  });
}
function wirePanel() {
  if (panelWired) return; panelWired = true;
  $('map-panel-close').addEventListener('click', closePanel);
  $('map-panel-tabs').addEventListener('keydown', e => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (d) { e.preventDefault(); selectHit((hitIdx + d + hits.length) % hits.length); }
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && hits.length) closePanel(); });
  if (window.ResizeObserver) new ResizeObserver(() => $('tab-maps').style.setProperty('--panel-h', $('map-panel').offsetHeight + 'px')).observe($('map-panel'));
}

// ---------- job search: the button at the top right opens a box that searches the `label` of the jobs in jobs.geojson ----------
let picked = 0; // counts search picks, so a late location fix does not pull the map away from the job just picked
function showSearch(on) {
  const box = $('map-search-box'), b = $('map-search-btn'), input = $('map-search-input');
  if (!box || box.hidden !== on) return;
  if (on) { closePanel(); pin?.remove(); pin = null; }
  box.hidden = !on;
  b.setAttribute('aria-expanded', String(on));
  b.setAttribute('aria-label', on ? 'Close search' : 'Search jobs');
  input.value = ''; $('map-search-results').replaceChildren();
  if (on) input.focus(); else input.blur();
}
let searchSeq = 0, pin = null;
function renderSearch() {
  const q = $('map-search-input').value, found = _searchJobs(files, q), seq = ++searchSeq;
  const item = (child) => { const li = document.createElement('li'); li.append(child); return li; };
  const button = (text, go) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.onclick = go; return item(b); };
  const draw = streets => { // jobs first, then addresses
    const rows = (found || []).map(x => button(x.label, () => pickJob(x))).concat((streets || []).map(a => button(a.label, () => pickAddress(a))));
    if (q.trim() && !rows.length) rows.push(item(streets ? 'No jobs or addresses match' : found ? 'No jobs match' : 'The job list has not loaded yet'));
    $('map-search-results').replaceChildren(...rows);
    $('map-search-results').scrollTop = 0;
  };
  draw(null);
  if (q.trim()) addresses_search(q).then(streets => { if (streets && seq === searchSeq && !$('map-search-box').hidden) draw(streets); });
}
function pickAddress(a) {
  showSearch(false); picked++; closePanel();
  if (map && window.maplibregl?.Marker) pin = new window.maplibregl.Marker().setLngLat([a.lon, a.lat]).addTo(map);
  pendingFocus = { lon: a.lon, lat: a.lat }; applyFocus();
}
/** Goes to the job and opens the same panel as a tap on it. */
function pickJob(x) {
  showSearch(false);
  picked++;
  const rank = h => (labelOf(h.props) === x.label ? 2 : 0) + (h.geometry?.type === 'Point' ? 1 : 0);
  let list = x.job ? _tabNames(_jobHits(config, files, x.job).sort((a, b) => rank(b) - rank(a))) : [];
  if (!list.length) list = [{ name: 'Job', value: x.label, props: x.props, geometry: x.geometry, tab: x.label }];
  openPanel(list, null);
  const c = _centre(x.geometry);
  if (c) { pendingFocus = { lon: c[0], lat: c[1] }; applyFocus(); }
}
function wireSearch() {
  const b = $('map-search-btn'); if (!b) return;
  b.addEventListener('click', () => showSearch($('map-search-box').hidden));
  $('map-search-input').addEventListener('input', renderSearch);
  $('map-search-input').addEventListener('keydown', e => {
    if (e.key === 'Escape') showSearch(false);
    if (e.key === 'Enter') $('map-search-results').querySelector('button')?.click();
  });
}

// ---------- map ----------
let nameStyle = null, nameUrl = ''; // the loaded labels style, and the URL it was (or is being) loaded from
/** Fetches `basemap.labels` when it is new or last failed, then redraws the map with it. Without it (offline, bad key) the map works as before. */
async function loadNames() {
  const url = resolve(config?.basemap?.labels || '', config?.keys);
  if (url === nameUrl) return;
  nameUrl = url; nameStyle = null; setNote('Place names', '');
  if (!url) return;
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const next = _labelStyle(await r.json(), url);
    if (url !== nameUrl) return; // layers.json changed while this was loading
    nameStyle = next;
    if (!map) return;
    built = _buildStyle(config, files, groupsOn(), meFC, selFC, nameStyle);
    map.setStyle(built.style, { diff: false }); // a full reload, so style.load fires and the fetched layers and pictures come back
  } catch (e) {
    if (url !== nameUrl) return;
    nameUrl = ''; // try again next time (back online, or the Map tab opened again)
    setNote('Place names', 'could not load: ' + e.message);
  }
}
function applyConfig() {
  const saved = groupsOn();
  closePanel();
  loadNames(); // (first: drops the old names at once if the setting changed)
  built = _buildStyle(config, files, saved, meFC, selFC, nameStyle);
  lastData.clear(); // a redrawn style starts with empty layers
  if (map) { preconnect(); map.setStyle(built.style); refreshAll(); }
  renderChips();
}

// ---------- the layer groups: one round symbol each, down the left-hand side ----------
const ICONS = { // 24x24, stroked with the button's colour
  pin: '<path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
  drop: '<path d="M12 3.5s6 6.4 6 10.6a6 6 0 0 1-12 0C6 9.9 12 3.5 12 3.5z"/>',
  contours: '<path d="M3 17c-1.500-4 1-7.500 4.500-9.500C10 6 11 3.500 15 4c4.500.6 7 4.500 6 9-1 4.500-4.500 6.500-9 6.500-3.500 0-7.800 0-9-2.500z"/><path d="M6.500 15.500c-.7-2.500.8-4.300 3-5.500 2-1.100 2.800-2.800 5.300-2.500 2.800.4 4.200 2.800 3.500 5.500-.7 2.800-3 3.700-5.800 3.700-2.300 0-5.400.3-6-1.200z"/><path d="M11 13.500c-.3-1.500 1.800-3.300 3.500-2.800 1.300.4 1.400 2.100.4 3-1.100 1-3.600 1.100-3.9-.2z"/>',
  mark: '<path d="M12 4l8 15H4z"/><circle cx="12" cy="14" r="1.5" fill="currentColor"/>',
  height: '<path d="M5 6.5h14L12 19z"/>', // an upside-down triangle: the survey marks that have a height
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 12.5l9 5 9-5"/><path d="M3 16.5l9 5 9-5"/>',
};
const ICON_WORDS = [['height', /height\s*marks?|vertical/i], ['pin', /job|site|project/i], ['drop', /drain|storm|sewer|waste|water|pipe|manhole/i], ['contours', /contour|height|elev|topo|level|terrain/i], ['mark', /survey|mark|control|bench|trig|cadastr/i]];

/** The symbol for a layer group. `"icon"` in layers.json picks one by name (pin, drop, contours, mark, height, layers) or is shown as it is (an emoji or 1-3 letters);
 *  without it the id and name are matched for the usual words, and anything else gets the layers symbol. */
export function _groupIcon(g) {
  const want = String(g?.icon ?? '').trim();
  if (want && ICONS[want.toLowerCase()]) return { kind: 'svg', name: want.toLowerCase(), svg: ICONS[want.toLowerCase()] };
  if (want) return { kind: 'text', text: [...want].slice(0, 3).join('') };
  const hay = `${g?.id ?? ''} ${g?.name ?? ''}`;
  const name = (ICON_WORDS.find(([, re]) => re.test(hay)) || ['layers'])[0];
  return { kind: 'svg', name, svg: ICONS[name] };
}

/** The data credits (LINZ, OpenStreetMap, ...) in plain text for the Settings screen, from the basemap and layer definitions in layers.json. */
export function _credits(cfg) {
  const plain = h => String(h || '').replace(/<[^>]*>/g, '').replace(/&copy;/gi, '©').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  const all = [cfg?.basemap?.attribution, ...(cfg?.groups || []).flatMap(g => (g.layers || []).map(l => l.attribution))];
  const out = [...new Set(all.map(plain).filter(Boolean))];
  if ((cfg?.groups || []).some(g => (g.layers || []).some(l => l.join))) out.push('NZVD2016 heights calculated from Auckland 1946 heights with the LINZ vertical datum relationship grid (CC BY 4.0)');
  return out;
}
function renderCredits() {
  const p = $('map-credits'); if (!p) return;
  const list = _credits(config);
  p.textContent = list.length ? 'Map data: ' + list.join(' · ') + ' · Map software: MapLibre' : '';
  p.hidden = !list.length;
}

/** Shows and hides every layer's parts to match the buttons (a layer's height marks show when its own button or its height button is on). */
function applyVisibility() {
  const s = groupsOn();
  (built?.info || []).forEach(i => {
    const v = _visibility(i, config, s), hs = new Set(i.hids || []);
    i.ids.forEach(id => { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', (hs.has(id) ? v.heights : v.own) ? 'visible' : 'none'); });
  });
}

function renderChips() {
  renderCredits();
  const box = $('map-groups'), saved = groupsOn();
  box.replaceChildren();
  (config?.groups || []).forEach(g => {
    const b = document.createElement('button'), ic = _groupIcon(g), label = g.name || g.id;
    b.type = 'button'; b.className = 'map-grp'; b.title = label; b.setAttribute('aria-label', label);
    if (ic.kind === 'svg') b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ic.svg}</svg>`; // (fixed strings above, never the config's text)
    else { const t = document.createElement('span'); t.textContent = ic.text; b.append(t); }
    b.setAttribute('aria-pressed', String(isOn(g, saved)));
    b.onclick = () => {
      const s = groupsOn(), on = !isOn(g, s); s[g.id] = on; localStorage.setItem(LS_GROUPS, JSON.stringify(s));
      b.setAttribute('aria-pressed', String(on));
      applyVisibility();
      refreshAll();
    };
    box.append(b);
  });
}

// ---------- the symbols of the jobs on the schedule ----------
let symbolFiles = {};            // "symbols/pin_day1_partyB.webp" -> base64, synced from the LORPflow/symbols folder
const imageKeys = new Map();     // marker -> what was last added to the map under that name
const MIME = { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif' };
const symbolFor = name => { const k = Object.keys(symbolFiles).find(n => n.toLowerCase() === String(name).toLowerCase()); return k ? symbolFiles[k] : ''; };

/** A plain yellow ring for a marker whose picture is missing or cannot be read, centred like the real pictures, so the job is still on the map. */
function fallbackSymbol(h) {
  const dpr = 2, w = h * dpr, c = document.createElement('canvas'), g = c.getContext('2d');
  c.width = w; c.height = w;
  g.lineWidth = Math.max(2, w * 0.06); g.strokeStyle = '#000'; g.fillStyle = 'rgba(255,214,10,.55)';
  g.beginPath(); g.arc(w / 2, w / 2, w * 0.3, 0, 7); g.fill(); g.stroke();
  g.fillStyle = '#000'; g.beginPath(); g.arc(w / 2, w / 2, w * 0.05, 0, 7); g.fill();
  return { data: g.getImageData(0, 0, w, w), pixelRatio: dpr };
}
async function decodeSymbol(name) {
  const b64 = symbolFor(name);
  if (!b64) return null;
  try {
    const bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return await createImageBitmap(new Blob([bytes], { type: MIME[String(name).split('.').pop().toLowerCase()] || 'image/png' }));
  } catch (e) { return null; }
}
/** Adds a picture to the map for every marker in use (a pin of its own if the file is not there). Shown height = `jobSymbol.height` px (default 88). */
async function ensureImages() {
  if (!map) return;
  const h = config?.jobSymbol?.height || JOB_SYMBOL_PX, cur = _currentJobs(files, null);
  for (const name of new Set(cur.features.map(f => f.properties.marker))) {
    const key = name + '|' + symbolFor(name).length + '|' + h;
    if (imageKeys.get(name) === key && map.hasImage(name)) continue;
    const bmp = await decodeSymbol(name);
    if (!map) return;
    const im = bmp ? { data: bmp, pixelRatio: Math.max(0.1, bmp.height / h) } : fallbackSymbol(h);
    if (map.hasImage(name)) map.removeImage(name);
    map.addImage(name, im.data, { pixelRatio: im.pixelRatio });
    imageKeys.set(name, key);
  }
}
/** The synced files changed: redraw the jobs layer and the schedule's symbols without rebuilding the whole map style. */
function refreshJobSources() {
  if (!map || !built) return;
  for (const i of built.info) {
    if (i.def.jobsLayer) {
      const cur = _currentJobs(files, null);
      try { map.getSource(i.src)?.setData(_jobLabels(_withoutCurrent(JSON.parse(fileByName(files, i.def.path) || 'null') || GJ, cur.jobs), cur.features, built.labels[i.def.id], config?.jobSymbol)); } catch (e) { /* keep what is shown */ }
    }
    if (i.def.currentJobs) map.getSource(i.src)?.setData({ type: 'FeatureCollection', features: _currentJobs(files, i.def.label?.field).features });
  }
  ensureImages();
}
/** Called by Rust with the map symbols synced from Dropbox ({ "symbols/x.webp": base64 }). */
export function map_symbols(all) {
  const next = all || {};
  if (JSON.stringify(Object.keys(next).map(k => k + next[k].length)) === JSON.stringify(Object.keys(symbolFiles).map(k => k + symbolFiles[k].length))) return;
  symbolFiles = next;
  ensureImages();
}

/** Called by Rust with every file synced from Dropbox ({ name: text }); picks out layers.json and the GeoJSON files. */
export function map_config(all) {
  const text = fileByName(all, 'layers.json');
  const geo = Object.fromEntries(Object.entries(all).filter(([n]) => /\.geojson$/i.test(n)));
  let next = null; configError = '';
  if (text) { try { next = JSON.parse(text); } catch (e) { configError = 'layers.json could not be read: ' + e.message; } }
  const key = JSON.stringify(next);
  const changedConfig = key !== configKey;
  const changedFiles = Object.keys(geo).filter(n => geo[n] !== files[n]);
  files = geo; config = next; configKey = key;
  if (!map) return;
  if (changedConfig) { applyConfig(); }
  else {
    changedFiles.forEach(n => (built?.info || []).filter(i => i.def.type === 'geojson-dropbox' && !i.def.jobsLayer && String(i.def.path).toLowerCase() === n.toLowerCase())
      .forEach(i => { try { map.getSource(i.src)?.setData(JSON.parse(geo[n])); } catch (e) { /* bad file: keep what is shown */ } }));
    if (changedFiles.length) refreshJobSources();
  }
  if (configError) { locText = configError; renderNote(); }
}

/** The tile source used for the location map inside PDFs. */
export function map_pdf_source() {
  const k = config?.keys, p = config?.pdfMap;
  return p ? { url: resolve(p.url, k), zoom: p.zoom ?? 17, attribution: p.attribution || '' }
    : { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', zoom: 17, attribution: '© OpenStreetMap contributors' };
}

// The blue dot follows the app's one live position (geo.js), so it moves as you walk; the locate button just centres on it.
let following = false; // locked onto my location (the button is blue) until the map is moved by hand
function setFollow(on) {
  following = on;
  $('map-locate')?.setAttribute('aria-pressed', String(on));
}
function showMe(f) {
  meFC = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { r0: f.acc / (78271.517 * Math.cos(f.lat * Math.PI / 180)) }, geometry: { type: 'Point', coordinates: [f.lon, f.lat] } }] };
  map?.getSource('me')?.setData(meFC);
  if (following && map && !map.isEasing?.()) map.easeTo({ center: [_nzLon(f.lon), f.lat], duration: 500 }); // (not over a move still under way)
  if (locText.startsWith('Could not get your location')) { locText = ''; renderNote(); } // (the accuracy is no longer shown: only real problems are)
}
if (typeof window !== 'undefined') {
  window.addEventListener('geo-fix', e => showMe(e.detail));
  window.addEventListener('geo-lost', e => { locText = 'Could not get your location: ' + e.detail.message; renderNote(); });
}
function locate(centre) {
  geo_start();
  const at = picked;
  const go = f => { showMe(f); if (centre && at === picked) map.easeTo({ center: [_nzLon(f.lon), f.lat], zoom: Math.max(map.getZoom(), 17), duration: 600 }); };
  const f = geo_last();
  if (f) return go(f);
  geo_current(15000, 30000).then(([lat, lon, , acc]) => go({ lat, lon, acc }), e => { setFollow(false); locText = 'Could not get your location: ' + e; renderNote(); });
}

export function map_shown() {
  const ml = window.maplibregl, box = $('map');
  if (!ml) { box.textContent = 'The map library did not load. Check your connection and reload.'; return; }
  preconnect();
  loadNames();
  if (!map) {
    built = _buildStyle(config, files, groupsOn(), meFC, selFC, nameStyle);
    // No zoom buttons and no rotation: pinch / double-tap / scroll to zoom, drag to pan, north always up.
    try {
      map = new ml.Map({ container: box, style: built.style, center: [173, -41], zoom: 4.5, maxBounds: NZ_BOUNDS, attributionControl: false,
        dragRotate: false, pitchWithRotate: false, touchPitch: false, maxZoom: 22, fadeDuration: 0 });
    } catch (e) { // MapLibre 6 needs WebGL2 and throws when the phone or browser has none
      map = null; built = null; box.textContent = 'The map needs WebGL2, which this browser does not provide (' + (e?.message || e) + ').'; return;
    }
    map.touchZoomRotate.disableRotation();
    map.setMissingStyleImageResolver(id => { if (!map.hasImage(id)) { const im = labelImage(id) || crossImage(id) || triangleImage(id); if (im) map.addImage(id, im.data, { pixelRatio: im.pixelRatio }); } }); // (v6: the styleimagemissing event only notifies)
    map.on('error', e => {
      const it = (built?.info || []).find(i => i.src === e.sourceId);
      if (!it) return;
      const name = it.def.name || it.def.id;
      setNote(name, 'could not load (the service may block browser access)');
      setTimeout(() => setNote(name, ''), 8000);
    });
    map.on('moveend', refreshAll);
    map.on('style.load', refreshAll);
    map.on('style.load', () => { imageKeys.clear(); ensureImages(); }); // a new style forgets the pictures added to the old one
    map.on('click', e => {
      showSearch(false);
      const ids = (built?.info || []).filter(i => i.def.popup !== false).flatMap(i => i.ids).filter(id => !id.endsWith(':raster') && map.getLayer(id));
      const list = ids.length ? _hits(map.queryRenderedFeatures([[e.point.x - 10, e.point.y - 10], [e.point.x + 10, e.point.y + 10]], { layers: ids }), built.info) : [];
      if (list.length) { openPanel(list, e.point); list.forEach(completeMark); } else closePanel(); // tapping empty map dismisses the panel
    });
    $('map-locate').addEventListener('click', () => { setFollow(true); locate(true); });
      map.on('movestart', e => { if (e.originalEvent) setFollow(false); }); // a finger or mouse moved it; the app's own moves carry no event
    wirePanel();
    wireSearch();
    renderChips();
    if (!config) { locText = 'Map layers load from Dropbox after sign-in'; renderNote(); }
    locate(!pendingFocus);
  }
  setTimeout(() => map.resize(), 0); // the container was hidden while it was created
  applyFocus();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('job-open', e => open_job(e.detail));
  window.addEventListener('online', () => { if (map) loadNames(); });
  // leaving for another tab closes the panel (except when the panel itself sent us to the map)
  document.addEventListener('click', e => { if (!e.target.closest?.('#bottom button')) return; showSearch(false); if (!keepPanel && hits.length) closePanel(); }, true);
}
