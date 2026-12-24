// Street addresses for map search, from addresses.sqlite in the LORPflow folder. It is an FTS5 file whose stored rows are
// (street, zlib block of house numbers and points), so only those rows are read and no SQLite engine is needed.
const utf8 = new TextDecoder();
export function _readRows(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (utf8.decode(bytes.subarray(0, 15)) !== 'SQLite format 3') throw new Error('not a SQLite file');
  const size = v.getUint16(16) === 1 ? 65536 : v.getUint16(16), use = size - bytes[20];
  let at = 0;
  const varint = () => { let n = 0; for (let i = 0; i < 9; i++) { const b = bytes[at++]; if (i === 8) return n * 256 + b; n = n * 128 + (b & 127); if (b < 128) break; } return n; };
  function record(p) { // one cell's payload -> its values
    let i = 0;
    const next = () => { let n = 0, b; do { b = p[i++]; n = n * 128 + (b & 127); } while (b & 128); return n; };
    const head = next(), types = [], out = [];
    while (i < head) types.push(next());
    for (const t of types) {
      const len = t >= 12 ? (t - 12) >> 1 : [0, 1, 2, 3, 4, 6, 8, 8, 0, 0][t], part = p.subarray(i, i + len);
      i += len;
      out.push(t >= 12 ? (t & 1 ? utf8.decode(part) : part.slice()) : t === 8 ? 0 : t === 9 ? 1 : part.reduce((n, b) => n * 256 + b, 0));
    }
    return out;
  }
  function walk(page, each) {
    const base = (page - 1) * size, h = base + (page === 1 ? 100 : 0), leaf = bytes[h] === 13, cells = v.getUint16(h + 3);
    for (let c = 0; c < cells; c++) {
      at = base + v.getUint16(h + (leaf ? 8 : 12) + c * 2);
      if (!leaf) { walk(v.getUint32(at), each); continue; }
      const total = varint(); varint();
      let local = total;
      if (total > use - 35) { const min = Math.floor((use - 12) * 32 / 255) - 23, k = min + (total - min) % (use - 4); local = k <= use - 35 ? k : min; }
      let p = bytes.subarray(at, at + local);
      if (local < total) { // the rest is on overflow pages
        const all = new Uint8Array(total); all.set(p);
        for (let done = local, next = v.getUint32(at + local); done < total; next = v.getUint32((next - 1) * size)) {
          const n = Math.min(use - 4, total - done), from = (next - 1) * size + 4;
          all.set(bytes.subarray(from, from + n), done); done += n;
        }
        p = all;
      }
      each(record(p));
    }
    if (!leaf) walk(v.getUint32(h + 8), each);
  }
  let root = 0;
  walk(1, r => { if (r[1] === 'places_content') root = r[3]; });
  if (!root) throw new Error('no address table');
  const rows = [];
  walk(root, r => rows.push({ name: r[1], find: ' ' + fold(r[1]), data: r[2] }));
  return rows;
}
const fold = s => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** A block: count, longitudes, latitudes (1e-5 degrees, each after the first as the step from the one before), numbers. */
export async function _unpack(data) {
  const raw = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const v = new DataView(raw.buffer), n = v.getUint32(0, true), nums = utf8.decode(raw.subarray(4 + 8 * n)).split('\n');
  let x = 0, y = 0;
  return nums.map((num, i) => ({ num, lon: (x += v.getInt32(4 + 4 * i, true)) / 1e5, lat: (y += v.getInt32(4 + 4 * (n + i), true)) / 1e5 }));
}
const SHORT = { rd: 'road', st: 'street', dr: 'drive', ave: 'avenue', av: 'avenue', pl: 'place', cr: 'crescent', cres: 'crescent', tce: 'terrace', hwy: 'highway', ln: 'lane', mt: 'mount' };
/** "12 lunn ave" or "2/14 smith st": streets holding every word (as the start of a word), those with that number first. */
export async function _findAddresses(rows, query, limit = 20) {
  const m = String(query).trim().match(/^(?:(\d+[a-z]?)\s*\/\s*)?(\d+[a-z]?)(?:[\s,]+|$)(.*)$/i);
  const [unit, num, street] = m ? [m[1], m[2].toLowerCase(), m[3]] : [null, '', query];
  const text = fold(street), words = text.split(' ').map(w => [' ' + w, ' ' + (SHORT[w] || w)]);
  if (text.length < 2) return [];
  const first = [], rest = [];
  for (const r of rows) {
    if (!words.every(([a, b]) => r.find.includes(a) || r.find.includes(b))) continue;
    (r.find.startsWith(words[0][0]) ? first : rest).push(r);
    if (first.length >= 200) break;
  }
  const exact = [], near = [], others = [], want = unit ? `${unit}/${num}`.toLowerCase() : num;
  for (const r of first.concat(rest).slice(0, num ? 200 : limit)) {
    const all = await _unpack(r.data), by = n => all.find(a => a.num.toLowerCase() === n);
    const hit = num && by(want), at = hit || (num && (unit ? by(num) : all.find(a => a.num.toLowerCase().endsWith('/' + num))));
    const p = at || all[all.length >> 1];
    (hit ? exact : at ? near : others).push({ label: at ? `${at.num} ${r.name}` : r.name, lon: p.lon, lat: p.lat });
    if (exact.length >= limit) break;
  }
  return exact.concat(near, others).slice(0, limit);
}

// ---------- kept on the device (IndexedDB: too big for the text files' store) ----------
let rows = null; // read once, on the first search
const store = (mode, run) => new Promise((ok, no) => {
  const open = indexedDB.open('lorpflow-addresses', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('f');
  open.onerror = () => no(open.error);
  open.onsuccess = () => {
    const tx = open.result.transaction('f', mode), req = run(tx.objectStore('f'));
    tx.oncomplete = () => { open.result.close(); ok(req.result); };
    tx.onerror = tx.onabort = () => { open.result.close(); no(tx.error); };
  };
});
const DAY = 864e5;
/** True when a day has passed since the file was last fetched or confirmed, or nothing is kept. */
let failedAt = 0; // a download that failed waits an hour, so it cannot run over and over and crowd out everything else
export function addresses_failed() { failedAt = Date.now(); }
export async function addresses_due() { if (Date.now() - failedAt < 36e5) return false; try { return !(Date.now() - (await store('readonly', s => s.get('checked'))) < DAY); } catch (e) { return true; } }
export async function addresses_have(hash) {
  try {
    if ((await store('readonly', s => s.get('hash'))) !== hash) return false;
    await store('readwrite', s => s.put(Date.now(), 'checked'));
    return true;
  } catch (e) { return false; }
}
export async function addresses_save(bytes, hash) {
  const copy = bytes.slice(); // before any wait: `bytes` is a window into the app's memory
  try { _readRows(copy); await store('readwrite', s => { s.put(copy, 'file'); s.put(Date.now(), 'checked'); return s.put(hash, 'hash'); }); rows = null; return true; } catch (e) { return false; }
}
export async function addresses_clear() { rows = null; try { await store('readwrite', s => s.clear()); } catch (e) { /* nothing kept */ } }
/** null = there is no address file on this device. */
export async function addresses_search(query) {
  try {
    if (!rows) { const bytes = await store('readonly', s => s.get('file')); if (!bytes) return null; rows = _readRows(bytes); }
    return await _findAddresses(rows, query);
  } catch (e) { return null; }
}
