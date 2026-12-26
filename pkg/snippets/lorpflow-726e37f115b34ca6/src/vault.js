// Encrypted storage for the login token and synced data.
// Everything is AES-GCM encrypted with a 256-bit key that is generated once per device and kept in IndexedDB as a
// NON-EXTRACTABLE CryptoKey: the raw key bytes can never be read back, so opening DevTools -> Application shows only
// ciphertext, and the key cannot be copied out. Code running inside this page can still use the key to decrypt (the app
// has to), so this stops casual inspection and copying, not a determined attacker running their own script here.

const DB = 'fieldvault', KEYS = 'keys', DATA = 'data', BLOBS = 'blobs'; // BLOBS: photos waiting to be sent (encrypted bytes, one record each)
const te = new TextEncoder(), td = new TextDecoder();
let dbp = null, keyp = null, chain = Promise.resolve();

const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
// A failed open (private mode, a blocked upgrade) is not remembered: the next call tries again.
const db = () => (dbp ||= new Promise((res, rej) => {
  const r = indexedDB.open(DB, 2);
  r.onupgradeneeded = () => { for (const n of [KEYS, DATA, BLOBS]) if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n); };
  r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); dbp = null; }; res(r.result); };
  r.onerror = () => rej(r.error);
}).catch(e => { dbp = null; throw e; }));

function key() {
  return (keyp ||= (async () => {
    const d = await db();
    const have = await req(d.transaction(KEYS).objectStore(KEYS).get('k'));
    if (have) return have;
    const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    // Looking and storing happen in ONE transaction, so two tabs starting together cannot each keep their own key (the loser's data would be unreadable).
    return new Promise((res, rej) => {
      const tx = d.transaction(KEYS, 'readwrite'), st = tx.objectStore(KEYS), g = st.get('k');
      let winner = fresh;
      g.onsuccess = () => { if (g.result) winner = g.result; else st.put(fresh, 'k'); };
      tx.oncomplete = () => res(winner);
      tx.onerror = tx.onabort = () => rej(tx.error);
    });
  })().catch(e => { keyp = null; throw e; }));
}

async function seal(name, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(name) }, await key(), bytes);
  return { iv, ct };
}
const unseal = async (name, rec) => crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv, additionalData: te.encode(name) }, await key(), rec.ct);
const open = async (name, rec) => td.decode(await unseal(name, rec));

/** Every stored entry, decrypted, as { name: text }. An entry that cannot be decrypted is left in the database untouched and is listed, as JSON, under `__unreadable`. */
export async function vault_load_all() {
  const d = await db(), out = {}, bad = [];
  const names = await req(d.transaction(DATA).objectStore(DATA).getAllKeys());
  for (const n of names) {
    try { out[n] = await open(n, await req(d.transaction(DATA).objectStore(DATA).get(n))); } catch (e) { bad.push(String(n)); }
  }
  if (bad.length) out.__unreadable = JSON.stringify(bad);
  return out;
}

// Writes are queued so two quick saves of the same name cannot finish out of order. A write that fails is reported to the caller (the queue goes on).
export function vault_put(name, text) {
  const run = chain.then(async () => {
    const rec = await seal(name, te.encode(text)), d = await db();
    await req(d.transaction(DATA, 'readwrite').objectStore(DATA).put(rec, name));
  });
  chain = run.catch(() => {});
  return run;
}
/** One entry, decrypted, or undefined when there is none. Waits for saves already queued. */
export async function vault_get(name) {
  await chain;
  const d = await db(), rec = await req(d.transaction(DATA).objectStore(DATA).get(name));
  return rec ? open(name, rec) : undefined;
}
export function vault_del(name) {
  const run = chain.then(async () => { const d = await db(); await req(d.transaction(DATA, 'readwrite').objectStore(DATA).delete(name)); });
  chain = run.catch(() => {});
  return run;
}

// Photos waiting to be sent: the bytes, encrypted with the same key, kept apart from the small entries above (those are all read at start-up; these are read one at a time).
export async function blob_put(id, bytes) {
  const rec = await seal('blob:' + id, bytes), d = await db();
  await req(d.transaction(BLOBS, 'readwrite').objectStore(BLOBS).put(rec, id));
}
/** The bytes (Uint8Array), or undefined when there are none under this id. */
export async function blob_get(id) {
  const d = await db(), rec = await req(d.transaction(BLOBS).objectStore(BLOBS).get(id));
  return rec ? new Uint8Array(await unseal('blob:' + id, rec)) : undefined;
}
export async function blob_del(id) {
  const d = await db();
  await req(d.transaction(BLOBS, 'readwrite').objectStore(BLOBS).delete(id));
}
