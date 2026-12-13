// Camera helpers for the in-app QR scanner (decoding itself is done in Rust).
export function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

let canvas = null;
/** One downscaled RGBA frame from a playing <video>, or null if the camera is not ready. */
export function scan_frame(video) {
  if (!video.videoWidth) return null;
  const k = Math.min(1, 640 / video.videoWidth), w = Math.round(video.videoWidth * k), h = Math.round(video.videoHeight * k);
  canvas ||= document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(video, 0, 0, w, h);
  return { width: w, height: h, data: g.getImageData(0, 0, w, h).data };
}
