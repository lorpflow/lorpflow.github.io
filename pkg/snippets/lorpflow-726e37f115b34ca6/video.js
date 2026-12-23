// Video player over the app. It plays a Dropbox temporary link, so only what is watched is fetched. The link is never stored.
const $ = id => document.getElementById(id);
let link = '', file = '', saving = null, wired = false;
const say = text => { $('video-msg').textContent = text; };
const CANT = 'This device cannot play this format. Save it and open it in a player such as VLC.';

export function video_close() {
  saving?.abort(); saving = null; link = '';
  const v = $('video-el'); v.pause(); v.removeAttribute('src'); v.load();
  $('video').hidden = true;
}
async function save() {
  if (saving || !link) return;
  const job = saving = new AbortController(), name = file, url = link;
  say('Downloading…');
  try {
    const r = await fetch(url, { signal: job.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    say('Sent to this device’s downloads.');
  } catch (e) { if (e.name !== 'AbortError') say('Could not download it: ' + e.message); }
  if (saving === job) saving = null;
}
export function video_show(name, url) {
  const v = $('video-el');
  if (!wired) {
    wired = true;
    $('video-close').addEventListener('click', video_close);
    $('video-save').addEventListener('click', save);
    v.addEventListener('error', () => { if (link) say(v.error?.code === 2 ? 'The connection was lost. Close and open it again.' : CANT); });
    v.addEventListener('loadedmetadata', () => { if (!v.videoWidth) say(CANT); }); // sound but no picture: codec not supported
  }
  saving?.abort(); saving = null; // a new video drops an unfinished save of the last one
  file = name; link = url;
  $('video-name').textContent = name; say('');
  $('video').hidden = false;
  v.src = url;
  v.play()?.catch(() => {}); // (autoplay may be refused: the controls are there)
}
