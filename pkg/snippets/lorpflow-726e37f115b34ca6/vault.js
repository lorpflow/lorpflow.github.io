// Encrypted storage for the login token and synced data.
// Everything is AES-GCM encrypted with a 256-bit key that is generated once per device and kept in IndexedDB as a
// NON-EXTRACTABLE CryptoKey: the raw key bytes can never be read back, so opening DevTools -> Application shows only
// ciphertext, and the key cannot be copied out. Code running inside this page can still use the key to decrypt (the app
// has to), so this stops casual inspection and copying, not a determined attacker running their own script here.

const DB = 'fieldvault', KEYS = 'keys', DATA = 'data';
const te = new TextEncoder(), td = new TextDecoder();
let dbp = null, keyp = null, chain = Promise.resolve();

const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const db = () => (dbp ||= new Promise((res, rej) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => { r.result.createObjectStore(KEYS); r.result.createObjectStore(DATA); };
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
}));

function key() {
  return (keyp ||= (async () => {
    const d = await db();
    let k = await req(d.transaction(KEYS).objectStore(KEYS).get('k'));
    if (!k) {
      k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      await req(d.transaction(KEYS, 'readwrite').objectStore(KEYS).put(k, 'k'));
    }
    return k;
  })());
}

async function seal(name, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(name) }, await key(), te.encode(text));
  return { iv, ct };
}
const open = async (name, rec) =>
  td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv, additionalData: te.encode(name) }, await key(), rec.ct));

/** Every stored entry, decrypted, as { name: text }. Entries that cannot be decrypted are dropped. */
export async function vault_load_all() {
  const d = await db(), out = {};
  const names = await req(d.transaction(DATA).objectStore(DATA).getAllKeys());
  for (const n of names) {
    try { out[n] = await open(n, await req(d.transaction(DATA).objectStore(DATA).get(n))); } catch (e) { /* unreadable: skip */ }
  }
  return out;
}

// Writes are queued so two quick saves of the same name cannot finish out of order.
export function vault_put(name, text) {
  return (chain = chain.then(async () => {
    const rec = await seal(name, text), d = await db();
    await req(d.transaction(DATA, 'readwrite').objectStore(DATA).put(rec, name));
  }).catch(() => {}));
}
export function vault_del(name) {
  return (chain = chain.then(async () => { const d = await db(); await req(d.transaction(DATA, 'readwrite').objectStore(DATA).delete(name)); }).catch(() => {}));
}
