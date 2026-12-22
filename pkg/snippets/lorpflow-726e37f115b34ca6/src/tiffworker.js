// Reads TIFF files off the main thread (browsers other than Safari cannot draw them). Used by docmedia.js; the decoder (utif2 + pako) is in vendor/utif/.
// Messages: {open: bytes, base} -> {pages}; {page: n} -> {bmp, width, height}. A failure -> {error}. One page is decoded at a time and handed back as a BMP,
// which every browser can show. Big scans are shrunk to MAX_OUT pixels, so a phone can hold them.
const MAX_OUT = 18e6, MAX_IN = 140e6, MAX_IN_FULL = 45e6; // FULL: colour and grey pages, unpacked to 4 bytes a pixel
let buf = null, ifds = [], pages = [];

const tag = (p, t, d) => (p['t' + t] ? p['t' + t][0] : d);

function open(bytes) {
  buf = bytes.buffer.byteLength === bytes.byteLength ? bytes.buffer : bytes.slice().buffer;
  ifds = self.UTIF.decode(buf);
  const real = ifds.filter(p => tag(p, 256) && tag(p, 257));
  const full = real.filter(p => !(tag(p, 254, 0) & 1)); // (leave out thumbnails and reduced copies)
  pages = full.length ? full : real;
  if (!pages.length) throw new Error('no pictures in it');
  return { pages: pages.length };
}

/** Page `n` as BMP bytes: 8-bit grey for black-and-white and grey scans, 24-bit for colour; shrunk by averaging and turned the way it says. */
function page(n) {
  const p = pages[n], w = tag(p, 256), h = tag(p, 257);
  const photo = tag(p, 262, 0), grey = photo < 2;
  const bilevel = grey && tag(p, 258, 1) === 1 && tag(p, 277, 1) === 1; // most scanned plans: read the bits directly, 1/32 of the memory
  if (w * h > (bilevel ? MAX_IN : MAX_IN_FULL)) throw new Error(`the page is ${w} × ${h}, too big for a phone`);
  self.UTIF.decodeImage(buf, p, ifds);
  if (!p.data?.length) throw new Error('this kind of TIFF is not supported');
  const data = p.data;
  const rgba = bilevel ? null : self.UTIF.toRGBA8(p);
  const channels = grey ? 1 : 3, rowIn = Math.ceil(w / 8), white = photo === 1 ? 1 : 0;
  const k = Math.max(1, Math.ceil(Math.sqrt(w * h / MAX_OUT)));
  const sw = Math.ceil(w / k), sh = Math.ceil(h / k), turn = tag(p, 274, 1);
  const side = turn === 6 || turn === 8, width = side ? sh : sw, height = side ? sw : sh;
  const stride = Math.ceil(width * channels) + 3 & ~3, head = 54 + (grey ? 1024 : 0);
  const bmp = new Uint8Array(head + stride * height), dv = new DataView(bmp.buffer);
  bmp[0] = 66; bmp[1] = 77;
  dv.setUint32(2, bmp.length, true); dv.setUint32(10, head, true); dv.setUint32(14, 40, true); dv.setInt32(18, width, true); dv.setInt32(22, -height, true); // (top row first)
  dv.setUint16(26, 1, true); dv.setUint16(28, channels * 8, true);
  if (grey) for (let i = 0; i < 256; i++) bmp.fill(i, 54 + i * 4, 57 + i * 4);
  const sum = new Float64Array(sw * channels);
  for (let y = 0; y < sh; y++) {
    sum.fill(0);
    const rows = Math.min(k, h - y * k);
    for (let yy = y * k; yy < y * k + rows; yy++) {
      for (let x = 0; x < w; x++) {
        const at = (x / k | 0) * channels;
        if (bilevel) { if (((data[yy * rowIn + (x >> 3)] >> (7 - (x & 7))) & 1) === white) sum[at] += 255; continue; }
        const i = (yy * w + x) * 4, a = rgba[i + 3] / 255, paper = 255 * (1 - a); // see-through shows as white
        if (grey) sum[at] += rgba[i] * a + paper;
        else { sum[at] += rgba[i + 2] * a + paper; sum[at + 1] += rgba[i + 1] * a + paper; sum[at + 2] += rgba[i] * a + paper; } // (BMP is blue first)
      }
    }
    for (let x = 0; x < sw; x++) {
      const dx = turn === 3 ? sw - 1 - x : turn === 6 ? sh - 1 - y : turn === 8 ? y : x;
      const dy = turn === 3 ? sh - 1 - y : turn === 6 ? x : turn === 8 ? sw - 1 - x : y;
      const count = rows * Math.min(k, w - x * k), out = head + dy * stride + dx * channels;
      for (let c = 0; c < channels; c++) bmp[out + c] = sum[x * channels + c] / count;
    }
  }
  delete p.data;
  return { bmp, width, height };
}

self.onmessage = e => {
  try {
    if (e.data.open) {
      self.window = self; // (the decoder's CMYK branch looks for `window`)
      if (!self.UTIF) importScripts(e.data.base + 'utif/pako_inflate.min.js', e.data.base + 'utif/UTIF.js');
      self.postMessage(open(e.data.open));
    } else {
      const r = page(e.data.page);
      self.postMessage(r, [r.bmp.buffer]);
    }
  } catch (x) { self.postMessage({ error: String(x?.message || x) }); }
};
