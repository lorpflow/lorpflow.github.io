// The form's "jobs_today.csv" list, built on the phone from files that are already synced from Dropbox:
//   currentJobs.geojson  the schedule: which job is on which day. Each feature has `job_num`, `day` ("Monday") and `date` ("14th", the day of the month); its own
//                        coordinates are ignored. Entries without a job number are skipped, and so are any marked `struck`.
//   the other *.geojson  the job points: `job_id` (also job_no / job_num / job_number) and `label`, the text shown in the form
// Nothing here touches the page, so it is unit-tested on its own (dev/checks/jobs-today.mjs).
// If currentJobs.geojson is not in the folder the form falls back to a jobs_today.csv in Dropbox, as before.

/** How many days after today are listed as well. 1 = today and tomorrow (the evening before, crews already know the next job). 0 = today only. */
export const DAYS_AHEAD = 1;

export const OTHER_ROW = { name: 'other', label: 'Other / not listed' };

/** Today's date in New Zealand as yyyy-mm-dd, whatever the phone's own time zone is set to. */
export function nzDate(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

export const isCurrentJobsFile = name => /^currentjobs\.geojson$/i.test(String(name));
const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** [{ day: 'monday', dom: 14 }] for today and the days after it (NZ calendar), to match against the schedule's `day` and `date` ("14th"). */
export function _targets(today, daysAhead = DAYS_AHEAD) {
  return Array.from({ length: daysAhead + 1 }, (_, i) => {
    const iso = addDays(today, i), [y, m, d] = iso.split('-').map(Number);
    return { day: DAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()], dom: d };
  });
}

/** yyyy-mm-dd plus n days (calendar arithmetic only, so daylight saving cannot shift it). */
export function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Same rule as map.js `_jobId`: job_id first, then job_no / job_num / job_number. Returns a positive integer or null. */
export function jobIdOf(props) {
  const keys = Object.keys(props || {});
  for (const re of [/^job[ _-]?id$/i, /^job[ _-]?(no|num|number)$/i]) {
    const k = keys.find(x => re.test(x)), m = k && /\d{1,9}/.exec(String(props[k]));
    if (m && Number(m[0]) > 0) return Number(m[0]);
  }
  return null;
}

/** job number -> label, from every geojson file. The first non-empty `label` for a job wins (a job may have a point and an outline). */
export function labelsFrom(texts) {
  const out = new Map();
  for (const name of Object.keys(texts || {}).sort()) {
    if (!/\.geojson$/i.test(name) || isCurrentJobsFile(name)) continue; // (the schedule's own points are not job points)
    let fc; try { fc = JSON.parse(texts[name]); } catch (e) { continue; }
    for (const f of fc?.features || []) {
      const p = f?.properties || {}, job = jobIdOf(p);
      const k = Object.keys(p).find(x => x.toLowerCase() === 'label');
      const label = k && p[k] != null ? String(p[k]).trim() : '';
      if (job && label && !out.has(job)) out.set(job, label);
    }
  }
  return out;
}

/** The schedule entries from the text of currentJobs.geojson: [{ job, day, dom, struck, location }]. Throws if it cannot be read. */
export function parseSchedule(text) {
  const v = JSON.parse(text);
  if (!Array.isArray(v?.features)) throw new Error('currentJobs.geojson is not a list of features');
  return v.features.map(f => {
    const p = f?.properties || {}, m = /\d{1,9}/.exec(String(p.job_num ?? p.job_id ?? p.job_no ?? '')), dom = /\d{1,2}/.exec(String(p.date ?? ''));
    return { job: m ? Number(m[0]) : 0, day: String(p.day ?? '').trim().toLowerCase(), dom: dom ? Number(dom[0]) : 0, struck: p.struck === true || p.struck === 'true', location: p.location || '' };
  });
}

/** [{ name, label }] for the jobs on the schedule from today to today + daysAhead (NZ dates), lowest job number first. "Other" is always last. */
export function jobRows(schedule, labels, today, daysAhead = DAYS_AHEAD) {
  const targets = _targets(today, daysAhead), seen = new Map();
  for (const e of schedule || []) {
    if (!e || e.struck || !e.job || !targets.some(t => t.day === e.day && t.dom === e.dom)) continue;
    if (!seen.has(e.job)) seen.set(e.job, e);
  }
  const rows = [...seen.keys()].sort((a, b) => a - b).map(job => {
    const e = seen.get(job);
    // not on the job map yet: still selectable, labelled from the schedule so the crew can tell which job it is
    return { name: String(job), label: labels.get(job) || [job, e.location].filter(Boolean).join(' ') };
  });
  rows.push(OTHER_ROW);
  return rows;
}

const q = s => (/[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
export const toCsv = rows => 'name,label\r\n' + rows.map(r => q(r.name) + ',' + q(r.label)).join('\r\n') + '\r\n';

/**
 * The text of jobs_today.csv for the form, or null when there is no currentJobs.json (or it is unreadable) so the caller keeps
 * whatever jobs_today.csv Dropbox has. `files` = every synced file by name; `now` is injectable for tests.
 */
export function buildJobsCsv(files, now = new Date()) {
  const name = Object.keys(files || {}).find(isCurrentJobsFile);
  if (!name) return null;
  let schedule; try { schedule = parseSchedule(files[name]); } catch (e) { return null; }
  return toCsv(jobRows(schedule, labelsFrom(files), nzDate(now)));
}
