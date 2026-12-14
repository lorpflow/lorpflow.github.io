// The job picker at the top of the Photos tab. Rust gives it the jobs that have a finished form (Forms/Field in Dropbox) and every synced file;
// the job points in jobs.geojson give each job its name (`label`) and place, so the list can be sorted nearest first.
// Photos and videos are saved in the picked job's folder, in "Site Photos" (Rust does the saving: photo_job_selected). There is nowhere else for them to go:
// until a job is picked every way of adding photos is switched off, and a job is only on the list once its H&S form has been filled in.
import { geo_last } from './geo.js';
import { _centre } from './map.js';
import { jobIdOf, labelsFrom } from './jobs_today.js';

const $ = id => document.getElementById(id);
const GATED = ['file', 'btn-mark', 'btn-mh', 'btn-live', 'btn-photo', 'btn-video']; // everything that adds photos or videos
const RESORT_M = 100; // the list is sorted again when the phone has moved this far since it was last sorted

/** job number -> { label, lon, lat } from every geojson file (lon / lat are null when the job has no usable shape). */
export function jobPlaces(texts) {
  const labels = labelsFrom(texts), out = new Map();
  for (const name of Object.keys(texts || {}).sort()) {
    if (!/\.geojson$/i.test(name)) continue;
    let fc; try { fc = JSON.parse(texts[name]); } catch (e) { continue; }
    for (const f of fc?.features || []) {
      const job = jobIdOf(f?.properties);
      if (!job) continue;
      const p = out.get(job) || { label: labels.get(job) || '', lon: null, lat: null };
      if (p.lon == null) { const c = _centre(f.geometry); if (c) { p.lon = c[0]; p.lat = c[1]; } }
      out.set(job, p);
    }
  }
  return out;
}

/** Metres between two [lat, lon] points (haversine). */
export function distanceM(a, b) {
  const r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function distanceText(m) {
  if (m < 950) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  if (m < 10000) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.round(m / 1000)} km`;
}

/** [{ job, label, m }]: nearest first when the position is known (jobs with no place last, newest number first), else newest job number first. */
export function rankJobs(jobs, places, here) {
  const rows = [...new Set(jobs)].filter(j => Number.isInteger(j) && j > 0).map(job => {
    const p = places.get(job);
    const m = here && p && p.lon != null ? distanceM([here.lat, here.lon], [p.lat, p.lon]) : null;
    return { job, label: p?.label || '', m };
  });
  return rows.sort((a, b) => (a.m == null) - (b.m == null) || (a.m ?? 0) - (b.m ?? 0) || b.job - a.job);
}

export const optionText = r => `${r.label || r.job}${r.m != null ? ` · ${distanceText(r.m)}` : ''}`;

// ---------- the page ----------
let jobs = [], places = new Map(), sortedFrom = null;

function render() {
  const sel = $('photo-job');
  if (!sel) return;
  const keep = sel.value, here = geo_last();
  const rows = rankJobs(jobs, places, here);
  const none = document.createElement('option'); none.value = ''; none.textContent = rows.length ? 'Pick a job to add photos…' : 'No jobs yet';
  sel.replaceChildren(none, ...rows.map(r => { const o = document.createElement('option'); o.value = String(r.job); o.textContent = optionText(r); return o; }));
  sel.value = rows.some(r => String(r.job) === keep) ? keep : '';
  sortedFrom = here ? [here.lat, here.lon] : null;
  gate();
}

/** Photos can only be added once a job is picked. */
export function gate() {
  const on = photo_job_selected() > 0;
  for (const id of GATED) { const e = $(id); if (e) e.disabled = !on; }
  $('drop')?.classList.toggle('off', !on);
}

/** Rust: the job numbers with a finished form, and every synced file by name. */
export function photo_jobs_set(list, files) {
  jobs = Array.from(list || [], Number);
  places = jobPlaces(files || {});
  render();
}

/** Rust: a line under the picker ("" hides it). */
export function photo_jobs_status(text) {
  const p = $('photo-job-note');
  if (p) { p.textContent = text || ''; p.hidden = !text; }
}

/** The job number picked, or 0 for none. */
export function photo_job_selected() {
  const sel = $('photo-job');
  return sel ? Number(sel.value) || 0 : 0;
}

if (typeof document !== 'undefined') document.addEventListener('change', e => { if (e.target?.id === 'photo-job') gate(); });
if (typeof window !== 'undefined' && window.addEventListener) {
  // the first position, and every time the phone has moved a fair way, puts the nearest job first
  window.addEventListener('geo-fix', e => {
    const d = e.detail;
    if (!jobs.length || !Number.isFinite(d?.lat) || !Number.isFinite(d?.lon)) return;
    if (!sortedFrom || distanceM(sortedFrom, [d.lat, d.lon]) > RESORT_M) render();
  });
}
