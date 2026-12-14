
let stream = null;
export function cam_stop() {
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null;
}
export async function cam_start(video, facing) {
  cam_stop();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw 'Camera access needs HTTPS and a modern browser';
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: facing }, width: { ideal: 4096 }, height: { ideal: 3072 } }
  });
  video.srcObject = stream;
  video.muted = true;
  video.setAttribute('playsinline', '');
  await video.play();
}
export function cam_snap(video) {
  return new Promise((resolve, reject) => {
    const w = video.videoWidth, h = video.videoHeight;
    if (!w) return reject('Camera is not ready yet');
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(video, 0, 0, w, h);
    c.toBlob(b => {
      if (!b) return reject('Could not capture the photo');
      const t = new Date(), p = n => String(n).padStart(2, '0');
      const name = 'IMG_' + t.getFullYear() + p(t.getMonth() + 1) + p(t.getDate()) + '_' +
        p(t.getHours()) + p(t.getMinutes()) + p(t.getSeconds()) + '_' + String(t.getMilliseconds()).padStart(3, '0') + '.jpg';
      resolve(new File([b], name, { type: 'image/jpeg', lastModified: Date.now() }));
    }, 'image/jpeg', 0.92);
  });
}
