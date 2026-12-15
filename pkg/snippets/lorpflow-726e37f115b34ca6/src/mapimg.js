// The location map for a form PDF: stitches map tiles around a point, draws a red marker, returns JPEG bytes.
// The browser decodes the tiles and encodes the JPEG; Rust embeds the result in the PDF.

// Which tiles cover the window, and where each is drawn, is worked out in Rust (src/tiles.rs) and passed in as `plan`:
// JSON [{ x, y, dx, dy }, ...] (tile column and row, and its pixel position in the picture).

/** Resolves to Uint8Array (JPEG) or null when no tile could be loaded (offline). */
export async function map_image(planJson, template, zoom, w, h, attribution) {
  const plan = JSON.parse(planJson);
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
