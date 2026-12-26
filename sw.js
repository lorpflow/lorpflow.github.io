// Offline-first app cache. EVERY file of the app (page, scripts, wasm, MapLibre, icons) is stored when the service worker installs and is then
// served from the cache without asking the network, so the app starts at once and works with nothing but Dropbox behind it.
// An update is picked up when the files change: tools/mksw (run by build.bat) writes the two lines below with a fingerprint of every file, so a new
// deploy is a new service worker; it fetches ONLY the files whose fingerprint changed (the others are copied from the old cache), checks each
// download against its fingerprint, and waits. The page offers "Update" (pwa.js); the old version keeps running until then, so nothing changes under
// a form that is half filled in. Dropbox, map tiles and other sites are never cached here (the synced Dropbox files live in the encrypted vault).
const VERSION = '91e95a66c8782bf2';
const FILES = {
  "icons/apple-touch-icon.png": "1cd711ea7ff14262",
  "icons/favicon-32.png": "fa9f71dc17a7a279",
  "icons/favicon.svg": "e5f7e6c361c8721a",
  "icons/icon-192.png": "3cf148e24c1ae0e2",
  "icons/icon-512.png": "01872b23d406e2af",
  "icons/maskable-512.png": "b6afadfa4f5d9ce8",
  "index.html": "ce82b88847683ed6",
  "manifest.webmanifest": "4725c7464e3964ec",
  "pkg/lorpflow.js": "35c4aa5cc0c3be4a",
  "pkg/lorpflow_bg.wasm": "56a7f7a0cc865e22",
  "pkg/snippets/lorpflow-726e37f115b34ca6/addresses.js": "54697bb53dd5c326",
  "pkg/snippets/lorpflow-726e37f115b34ca6/avd.js": "dd4b332684108f04",
  "pkg/snippets/lorpflow-726e37f115b34ca6/backnav.js": "387a8ceccec1e769",
  "pkg/snippets/lorpflow-726e37f115b34ca6/compass.js": "aa9096af04f36aab",
  "pkg/snippets/lorpflow-726e37f115b34ca6/docframe.js": "1f6ea1b37ea14a6f",
  "pkg/snippets/lorpflow-726e37f115b34ca6/docmedia.js": "ea1271f2fa72a6ad",
  "pkg/snippets/lorpflow-726e37f115b34ca6/dwg3d.js": "186441cb80c3ddcc",
  "pkg/snippets/lorpflow-726e37f115b34ca6/dwgview.js": "6e54428d75199d8a",
  "pkg/snippets/lorpflow-726e37f115b34ca6/dwgworker.js": "98232a5543aad941",
  "pkg/snippets/lorpflow-726e37f115b34ca6/dxf.js": "def82742cdbf8a1e",
  "pkg/snippets/lorpflow-726e37f115b34ca6/editor.js": "aede210f167ecca0",
  "pkg/snippets/lorpflow-726e37f115b34ca6/filecache.js": "509872365e495e31",
  "pkg/snippets/lorpflow-726e37f115b34ca6/geo.js": "5cc66acad49796a0",
  "pkg/snippets/lorpflow-726e37f115b34ca6/hsblink.js": "6538c4ff98d5805c",
  "pkg/snippets/lorpflow-726e37f115b34ca6/imgzoom.js": "ae442c46aa2b4746",
  "pkg/snippets/lorpflow-726e37f115b34ca6/inline0.js": "f99da473e6bc601a",
  "pkg/snippets/lorpflow-726e37f115b34ca6/map.js": "9d2c1d07dd47bc0e",
  "pkg/snippets/lorpflow-726e37f115b34ca6/mapimg.js": "7d6a9c2252598958",
  "pkg/snippets/lorpflow-726e37f115b34ca6/mjf.js": "4882742d0ea6f28b",
  "pkg/snippets/lorpflow-726e37f115b34ca6/pdfview.js": "64f13c800852aa0d",
  "pkg/snippets/lorpflow-726e37f115b34ca6/photojob.js": "8bf22c5104f365c2",
  "pkg/snippets/lorpflow-726e37f115b34ca6/pwa.js": "067091287314bd9e",
  "pkg/snippets/lorpflow-726e37f115b34ca6/regname.js": "6687067faf5efd6b",
  "pkg/snippets/lorpflow-726e37f115b34ca6/scan.js": "6b86055c4e54ebda",
  "pkg/snippets/lorpflow-726e37f115b34ca6/schedule.js": "b1526d24b99e3221",
  "pkg/snippets/lorpflow-726e37f115b34ca6/sheetedit.js": "5f8fed804bb38d5f",
  "pkg/snippets/lorpflow-726e37f115b34ca6/sheets.js": "a7f82a839061d604",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/addresses.js": "54697bb53dd5c326",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/avd.js": "dd4b332684108f04",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/backnav.js": "387a8ceccec1e769",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/compass.js": "aa9096af04f36aab",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/docframe.js": "1f6ea1b37ea14a6f",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/docmedia.js": "ea1271f2fa72a6ad",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/dwg3d.js": "186441cb80c3ddcc",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/dwgview.js": "6e54428d75199d8a",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/dwgworker.js": "98232a5543aad941",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/dxf.js": "def82742cdbf8a1e",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/editor.js": "aede210f167ecca0",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/filecache.js": "509872365e495e31",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/geo.js": "5cc66acad49796a0",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/hsblink.js": "6538c4ff98d5805c",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/imgzoom.js": "ae442c46aa2b4746",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/map.js": "9d2c1d07dd47bc0e",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/mapimg.js": "7d6a9c2252598958",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/mjf.js": "4882742d0ea6f28b",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/pdfview.js": "64f13c800852aa0d",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/photojob.js": "8bf22c5104f365c2",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/pwa.js": "067091287314bd9e",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/regname.js": "6687067faf5efd6b",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/scan.js": "6b86055c4e54ebda",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/schedule.js": "b1526d24b99e3221",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/sheetedit.js": "5f8fed804bb38d5f",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/sheets.js": "a7f82a839061d604",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/stickman.js": "100829dc73e9d62b",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/tiffworker.js": "472078ae6bae3e51",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/vault.js": "67104a7789bb294a",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/video.js": "acd074e238650449",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/wfstiles.js": "1d0b6710c3733de6",
  "pkg/snippets/lorpflow-726e37f115b34ca6/src/xform.js": "94ff86b90640f6fb",
  "pkg/snippets/lorpflow-726e37f115b34ca6/stickman.js": "100829dc73e9d62b",
  "pkg/snippets/lorpflow-726e37f115b34ca6/tiffworker.js": "472078ae6bae3e51",
  "pkg/snippets/lorpflow-726e37f115b34ca6/vault.js": "67104a7789bb294a",
  "pkg/snippets/lorpflow-726e37f115b34ca6/video.js": "acd074e238650449",
  "pkg/snippets/lorpflow-726e37f115b34ca6/wfstiles.js": "1d0b6710c3733de6",
  "pkg/snippets/lorpflow-726e37f115b34ca6/xform.js": "94ff86b90640f6fb",
  "vendor/libredwg/dist/libredwg-web.js": "b899f620c5a095cb",
  "vendor/libredwg/wasm/libredwg-web.js": "b20b30f207317536",
  "vendor/libredwg/wasm/libredwg-web.wasm": "f9725369005ddb76",
  "vendor/maplibre/maplibre-gl-worker.mjs": "78b01401a8039263",
  "vendor/maplibre/maplibre-gl.css": "969aed1676cadc1d",
  "vendor/maplibre/maplibre-gl.mjs": "f81dd40d264a7234",
  "vendor/pdfjs/iccs/CGATS001Compat-v2-micro.icc": "0c84f8efe3167a53",
  "vendor/pdfjs/pdf.min.mjs": "72327ff53356c830",
  "vendor/pdfjs/pdf.worker.min.mjs": "5ebcd867ca416d61",
  "vendor/pdfjs/standard_fonts/FoxitDingbats.pfb": "5acd62325297157d",
  "vendor/pdfjs/standard_fonts/FoxitFixed.pfb": "8e35e00895b37646",
  "vendor/pdfjs/standard_fonts/FoxitFixedBold.pfb": "5f78914d20f724e4",
  "vendor/pdfjs/standard_fonts/FoxitFixedBoldItalic.pfb": "fdf6785d8b3aaa47",
  "vendor/pdfjs/standard_fonts/FoxitFixedItalic.pfb": "0d0a0540c14544be",
  "vendor/pdfjs/standard_fonts/FoxitSerif.pfb": "4c3f02ada8d5f2e5",
  "vendor/pdfjs/standard_fonts/FoxitSerifBold.pfb": "d987605d5f7b42d5",
  "vendor/pdfjs/standard_fonts/FoxitSerifBoldItalic.pfb": "08feea27ea5d96a9",
  "vendor/pdfjs/standard_fonts/FoxitSerifItalic.pfb": "332ba8b5f0838528",
  "vendor/pdfjs/standard_fonts/FoxitSymbol.pfb": "ceb7181604e2aba5",
  "vendor/pdfjs/standard_fonts/LiberationSans-Bold.ttf": "83c1f626222c7aad",
  "vendor/pdfjs/standard_fonts/LiberationSans-BoldItalic.ttf": "032f097a6d414cb2",
  "vendor/pdfjs/standard_fonts/LiberationSans-Italic.ttf": "ba0df03e54a9797d",
  "vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf": "2d9c430b55a83820",
  "vendor/pdfjs/wasm/jbig2.wasm": "eac46fd5cc80de48",
  "vendor/pdfjs/wasm/jbig2_nowasm_fallback.js": "f74178d75141f345",
  "vendor/pdfjs/wasm/openjpeg.wasm": "e86aa0b269bcfe42",
  "vendor/pdfjs/wasm/openjpeg_nowasm_fallback.js": "fe856503c00dfaff",
  "vendor/pdfjs/wasm/qcms_bg.wasm": "ba07e09daac74f5e",
  "vendor/utif/UTIF.js": "7dcc25d4d8fa07aa",
  "vendor/utif/pako_inflate.min.js": "20409a8f461b3852"
};

const PREFIX = 'lorpflow-', CACHE = PREFIX + VERSION, META = 'sw-manifest.json';
const PATHS = Object.keys(FILES);
const abs = p => new URL(p, self.registration.scope).href;
const ANY = { ignoreSearch: true, ignoreVary: true }; // a CDN's Vary header must never make a stored file "not match"

/** Fingerprint of some bytes: two 32-bit hashes side by side. Must match `fingerprint` in tools/mksw/src/main.rs. */
function fingerprint(buf) {
  const b = new Uint8Array(buf);
  let h1 = 0x811c9dc5, h2 = 0x9747b28c;
  for (let i = 0; i < b.length; i++) {
    h1 = Math.imul(h1 ^ b[i], 0x01000193);
    const t = Math.imul(h2 + b[i], 0x9e3779b1);
    h2 = t ^ (t >>> 15);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

/** The newest earlier version that finished installing: its cache and what each of its files was. */
async function previous() {
  for (const name of await caches.keys()) {
    if (!name.startsWith(PREFIX) || name === CACHE) continue;
    const cache = await caches.open(name), m = await cache.match(abs(META));
    if (m) { try { return { cache, files: await m.json() }; } catch (e) { /* unreadable: ignore */ } }
  }
  return null;
}

async function install() {
  if (!PATHS.length) return;
  const cache = await caches.open(CACHE), old = await previous();
  try {
    await Promise.all(PATHS.map(async p => {
      const url = abs(p);
      if (old && old.files[p] === FILES[p]) { // unchanged: no download
        const hit = await old.cache.match(url, ANY);
        if (hit) { await cache.put(url, hit); return; }
      }
      // ?h= makes the address new, so neither the browser's cache nor GitHub's CDN can hand back an older copy of the file
      const res = await fetch(url + '?h=' + FILES[p], { cache: 'reload' });
      if (!res.ok) throw new Error(p + ': ' + res.status);
      if (fingerprint(await res.clone().arrayBuffer()) !== FILES[p]) throw new Error(p + ': not the file this version was built with (deploy still in progress?)');
      await cache.put(url, res);
    }));
    await cache.put(abs(META), new Response(JSON.stringify(FILES)));  // last: a cache without it is an unfinished install
  } catch (e) {
    await caches.delete(CACHE); // all or nothing; the version that is running stays, and the next update check tries again
    throw e;
  }
}

self.addEventListener('install', e => e.waitUntil(install())); // (no skipWaiting: the page asks for it when the person taps Update)
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('message', e => { if (e.data === 'skip-waiting') self.skipWaiting(); });

self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (!PATHS.length || r.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // every page load is the app (an OAuth sign-in comes back to ./?code=...)
    const hit = r.mode === 'navigate' ? await cache.match(abs('index.html'), ANY) : await cache.match(r, ANY);
    return hit || fetch(r);
  })());
});
