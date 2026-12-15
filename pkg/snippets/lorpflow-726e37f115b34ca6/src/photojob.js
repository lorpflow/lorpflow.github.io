// The job picker at the top of the Photos tab. Rust gives it the jobs that have a finished form (Forms/Field in Dropbox) and every synced file;
// the job points in jobs.geojson give each job its name (`label`) and place, so the list can be sorted nearest first.
// Photos and videos are saved in the picked job's folder, in "Site Photos" (Rust does the saving: photo_job_selected). There is nowhere else for them to go:
// until a job is picked every way of adding photos is switched off, and a job is only on the list once its H&S form has been filled in.
// Which jobs are offered, in what order and what each line says is worked out in Rust (src/photojob.rs); this file draws the list it is given
// and switches the photo buttons on and off.

const $ = id => document.getElementById(id);
const GATED = ['file', 'btn-mark', 'btn-mh', 'btn-live', 'btn-photo', 'btn-video']; // everything that adds photos or videos

/** Rust: the ranked list as JSON, [{ job, text }, ...] (nearest first when the phone's position is known). */
export function photo_jobs_set(json) {
  const sel = $('photo-job');
  if (!sel) return;
  let rows; try { rows = JSON.parse(json); } catch (e) { rows = []; }
  if (!Array.isArray(rows)) rows = [];
  const keep = sel.value;
  const none = document.createElement('option'); none.value = ''; none.textContent = rows.length ? 'Pick a job to add photos…' : 'No jobs yet';
  sel.replaceChildren(none, ...rows.map(r => { const o = document.createElement('option'); o.value = String(r.job); o.textContent = r.text; return o; }));
  sel.value = rows.some(r => String(r.job) === keep) ? keep : '';
  gate();
}

/** Photos can only be added once a job is picked. */
export function gate() {
  const on = photo_job_selected() > 0;
  for (const id of GATED) { const e = $(id); if (e) e.disabled = !on; }
  $('drop')?.classList.toggle('off', !on);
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
