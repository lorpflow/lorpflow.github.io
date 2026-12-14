// The location map for a form PDF: stitches map tiles around a point, draws a red marker, returns JPEG bytes.
// The browser decodes the tiles and encodes the JPEG; Rust embeds the result in the PDF.

/** Which tiles cover a w x h pixel window centred on (lat, lon) at this zoom, and where each is drawn. */
export function tile_plan(lat, lon, zoom, w, h) {
  const n = 2 ** zoom, rad = lat * Math.PI / 180;
  const px = (lon + 180) / 360 * n * 256, py = (1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2 * n * 256;
  const left = px - w / 2, top = py - h / 2, tiles = [];
  for (let ty = Math.floor(top / 256); ty <= Math.floor((top + h - 1) / 256); ty++) {
    if (ty < 0 || ty >= n) continue;
    for (let tx = Math.floor(left / 256); tx <= Math.floor((left + w - 1) / 256); tx++)
      tiles.push({ x: ((tx % n) + n) % n, y: ty, dx: tx * 256 - left, dy: ty * 256 - top });
  }
  return tiles;
}

/** Resolves to Uint8Array (JPEG) or null when no tile could be loaded (offline). */
export async function map_image(lat, lon, template, zoom, w, h, attribution) {
  const plan = tile_plan(lat, lon, zoom, w, h);
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = canvas.getContext('2d');
  g.fillStyle = '#e6e6e6'; g.fillRect(0, 0, w, h);
  const abort = new AbortController(), timer = setTimeout(() => abort.abort(), 10000);
  let loaded = 0;
  await Promise.all(plan.map(async t => {
    try {
      const url = template.replace('{z}', zoom).replace('{x}', t.x).replace('{y}', t.y);
      const r = await fetch(url, { signal: abort.signal });
      if (!r.ok) return;
      const bmp = await createImageBitmap(await r.blob());
      g.drawImage(bmp, Math.round(t.dx), Math.round(t.dy));
      loaded++;
    } catch (e) { /* tile missing: leave grey */ }
  }));
  clearTimeout(timer);
  if (!loaded) return null;
  g.fillStyle = '#ff0000'; g.beginPath(); g.arc(w / 2, h / 2, 9, 0, 2 * Math.PI); g.fill();
  g.lineWidth = 2; g.strokeStyle = '#ffffff'; g.stroke();
  if (attribution) {
    g.font = '12px sans-serif';
    const tw = g.measureText(attribution).width + 8;
    g.fillStyle = 'rgba(255,255,255,0.8)'; g.fillRect(w - tw, h - 18, tw, 18);
    g.fillStyle = '#000'; g.fillText(attribution, w - tw + 4, h - 5);
  }
  const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })
    : await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85));
  return new Uint8Array(await blob.arrayBuffer());
}
