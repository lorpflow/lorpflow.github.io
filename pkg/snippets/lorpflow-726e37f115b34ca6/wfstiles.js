// WFS by fixed web-map squares: a small pan asks for nothing new, and HTTP/2 carries the missing squares side by side.
const merc = lat => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2;
const latOf = (y, n) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;
export function _tileBounds({ z, x, y }) {
  const n = 2 ** z, i = ((x % n) + n) % n;
  return [[i / n * 360 - 180, latOf(y + 1, n)], [(i + 1) / n * 360 - 180, latOf(y, n)]];
}
/** The squares covering the view, nearest the middle first: one zoom finer than the view (at most 15), coarser on very big screens. */
export function _viewTiles([[w, s], [e, n]], zoom) {
  for (let z = Math.min(15, Math.floor(zoom) + 1); ; z--) {
    const k = 2 ** z, x0 = Math.floor((w + 180) / 360 * k), x1 = Math.floor((e + 180) / 360 * k), y0 = Math.floor(merc(n) * k), y1 = Math.floor(merc(s) * k);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 30 && z > 0) continue;
    const out = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push({ z, x, y });
    const d = t => Math.hypot(t.x - (x0 + x1) / 2, t.y - (y0 + y1) / 2);
    return out.sort((a, b) => d(a) - d(b));
  }
}
/** The addresses to load. A complete (not cut off) bigger square already held stands in for the smaller ones inside it. */
export function _tileList(bounds, zoom, urlFor, peek, cap) {
  return [...new Set(_viewTiles(bounds, zoom).map(t => {
    for (let up = 1; up <= 3 && t.z - up >= 0; up++) {
      const u = urlFor({ z: t.z - up, x: t.x >> up, y: t.y >> up }), had = peek(u);
      if (had && had.features.length < cap) return JSON.stringify({ z: t.z - up, x: t.x >> up, y: t.y >> up });
    }
    return JSON.stringify(t);
  }))].map(t => JSON.parse(t));
}
/** A square, or (when its answer is cut off) its four quarters, `depth` times at most, so nothing in it is left out. */
export async function _loadSplit(t, urlFor, get, cap, depth) {
  const data = await get(urlFor(t));
  if (data.features.length < cap || depth <= 0) return [data];
  const quarters = [0, 1, 2, 3].map(i => ({ z: t.z + 1, x: t.x * 2 + (i & 1), y: t.y * 2 + (i >> 1) }));
  return (await Promise.all(quarters.map(q => _loadSplit(q, urlFor, get, cap, depth - 1)))).flat();
}
/** One collection from many squares; a feature on a shared edge counts once. `capped`: some square was cut off. */
export function _mergeTiles(parts, cap) {
  const seen = new Map();
  for (const p of parts) for (const f of p.features) seen.set(JSON.stringify([f.geometry, f.properties]), f);
  return { type: 'FeatureCollection', features: [...seen.values()], capped: parts.some(p => p.features.length >= cap), parts };
}
const aborted = () => new DOMException('Aborted', 'AbortError');
/** Cached requests, `max` at a time. A request is shared by everyone wanting it and cancelled only when nobody does. */
export function _loader(load, { max = 6, ttl = 3600e3, size = 200, timeout = 30000 } = {}) {
  const cache = new Map(), jobs = new Map(), queue = [];
  let active = 0;
  const peek = url => { const c = cache.get(url); return c && Date.now() - c.at < ttl ? c.data : null; };
  function pump() {
    while (active < max && queue.length) {
      const j = queue.shift(); active++;
      let late = false;
      const timer = setTimeout(() => { late = true; j.ctrl.abort(); }, timeout);
      load(j.url, j.ctrl.signal).then(data => {
        cache.delete(j.url); cache.set(j.url, { data, at: Date.now() });
        if (cache.size > size) cache.delete(cache.keys().next().value);
        j.ok(data);
      }, e => j.fail(late ? new Error('timed out') : e))
        .finally(() => { clearTimeout(timer); active--; if (jobs.get(j.url) === j) jobs.delete(j.url); pump(); });
    }
  }
  function get(url, signal) {
    if (signal?.aborted) return Promise.reject(aborted());
    const had = peek(url);
    if (had) return Promise.resolve(had);
    let j = jobs.get(url);
    if (!j) {
      j = { url, ctrl: new AbortController(), waiting: 0 };
      j.promise = new Promise((ok, fail) => { j.ok = ok; j.fail = fail; });
      j.promise.catch(() => {});
      jobs.set(url, j); queue.push(j);
    }
    j.waiting++;
    const job = j;
    return new Promise((ok, fail) => {
      const stop = () => {
        fail(aborted());
        // (looked at a moment later: the next view usually wants the same square again straight away)
        if (--job.waiting === 0) queueMicrotask(() => {
          if (job.waiting || jobs.get(url) !== job) return;
          jobs.delete(url); const i = queue.indexOf(job); if (i >= 0) queue.splice(i, 1);
          job.ctrl.abort();
        });
      };
      signal?.addEventListener('abort', stop, { once: true });
      job.promise.then(ok, fail).finally(() => signal?.removeEventListener('abort', stop));
      pump();
    });
  }
  return { get, peek };
}
