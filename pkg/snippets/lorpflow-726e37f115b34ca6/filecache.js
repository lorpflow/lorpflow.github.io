// Files already opened from Dropbox, kept by content hash: the same contents are never fetched twice. A changed file has a new hash.
const NAME = 'opened-files', KEEP = 60, MAX = 15e6; // at most this many files, none bigger than this
const key = hash => new URL('__file/' + hash, location.href).href;

export async function file_get(hash) {
  try {
    const hit = await (await caches.open(NAME)).match(key(hash));
    return hit ? new Uint8Array(await hit.arrayBuffer()) : null;
  } catch (e) { return null; }
}
export async function file_put(hash, bytes) {
  if (bytes.length > MAX) return;
  const copy = bytes.slice(); // before any wait: `bytes` is a window into the app's memory
  try {
    const c = await caches.open(NAME);
    await c.put(key(hash), new Response(copy));
    const all = await c.keys();
    for (const old of all.slice(0, Math.max(0, all.length - KEEP))) await c.delete(old);
  } catch (e) { /* no room: it is fetched again next time */ }
}
export async function file_clear() { try { await caches.delete(NAME); } catch (e) { /* nothing kept */ } }
