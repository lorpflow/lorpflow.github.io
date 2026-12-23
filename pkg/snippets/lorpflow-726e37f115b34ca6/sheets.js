// Reading and editing Google Sheets (Sheets API v4).  Wired in so far: `sheets_check` (Settings > Check Google Sheet). HANDOVER.md has the setup.
//
//   const key = JSON.parse(text of the service account's .json key file);
//   const sheets = new SheetsClient({ tokens: new ServiceAccount(key) });
//   const id = sheetIdFromUrl(pastedAddressOrId);
//   await sheets.meta(id);                                      // { title, sheets: [{ id, title, rows, cols }] }
//   await sheets.read(id, "'Job List'!A1:F50");                 // rows of cells
//   await sheets.write(id, "'Job List'!C7", [['Done']]);        // overwrite cells
//   await sheets.append(id, "'Job List'!A:F", [[17251, 'Smith', ...]]);   // a new row after the last one
//   const hits = await sheets.findRows(id, 'Job List', 'A', 17251);        // row numbers where column A is 17251
//
// How it signs in: a Google *service account* (a robot user made in the Google Cloud console). Its key file holds a private key; the phone signs a short-lived request
// with it and Google hands back a one-hour access token, so there is no person to log in, which is what a phone app needs (a normal Google login is a redirect that
// phones in standalone mode do not return from reliably, and its tokens last an hour with no way to renew them quietly). The robot can only touch spreadsheets that
// were shared with its e-mail address (client_email in the key file), as Editor. Anyone who can read the key file can use it: keep it only where the team's other
// private files are, and give the robot nothing else. Any other way of getting a token can be used instead: `tokens` is anything with `token()` and `invalidate()`.
//
// Safety rules built in:
//  * Values are written as plain data (RAW): text that starts with = is stored as text, never run as a formula (a formula such as =IMPORTXML(...) could send the sheet's
//    contents away). Pass { formulas: true } to write real formulas, only with text the app wrote itself.
//  * Rejected requests (too many requests) are retried; a request that failed after it may have been sent is retried only when sending it twice is harmless (reading, overwriting
//    cells). Appending a row and structural changes are not retried then: the error says `uncertain`, and the caller looks before trying again.
//  * Google allows about 60 writes a minute for all devices together (they share the robot): write many rows in one call (`writeMany`, `append` with several rows).

const API = 'https://sheets.googleapis.com/v4';
export const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';

// ---------- A1 ranges ----------
/** 1 -> "A", 27 -> "AA". */
export function colName(n) {
  if (!Number.isInteger(n) || n < 1) throw new RangeError('column numbers start at 1');
  let s = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s;
  return s;
}
/** "A" -> 1, "AA" -> 27. */
export function colIndex(name) {
  if (!/^[A-Za-z]{1,3}$/.test(name)) throw new RangeError(`not a column: ${name}`);
  return [...name.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
}
/** A sheet's name made safe to put in front of a range: 'Job List' (with any ' doubled). */
export function quoteSheet(title) { return "'" + String(title).replace(/'/g, "''") + "'"; }
/** A range from numbers (1-based; leave the end out for one cell): a1('Job List', 7, 3) -> 'Job List'!C7 ; a1('Jobs', 1, 1, 50, 6) -> 'Jobs'!A1:F50 */
export function a1(sheet, row1, col1, row2, col2) {
  const cell = (r, c) => colName(c) + r;
  return (sheet ? quoteSheet(sheet) + '!' : '') + cell(row1, col1) + (row2 ? ':' + cell(row2, col2 ?? col1) : '');
}
/** Takes a range apart: { sheet, c1, r1, c2, r2 } (numbers, 1-based; undefined where the range leaves it open, as in A:A or 3:3). */
export function parseA1(range) {
  const m = /^(?:(?:'((?:[^']|'')+)'|([^'!]+))!)?(.+)$/.exec(String(range).trim());
  if (!m) throw new RangeError(`not a range: ${range}`);
  const sheet = m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2];
  const part = s => { const p = /^\$?([A-Za-z]{1,3})?\$?(\d+)?$/.exec(s); if (!p || (!p[1] && !p[2])) throw new RangeError(`not a range: ${range}`); return { c: p[1] ? colIndex(p[1]) : undefined, r: p[2] ? +p[2] : undefined }; };
  const [a, b] = m[3].split(':');
  if (m[3].split(':').length > 2) throw new RangeError(`not a range: ${range}`);
  const s = part(a), e = b !== undefined ? part(b) : s;
  return { sheet, c1: s.c, r1: s.r, c2: e.c, r2: e.r };
}
/** The id out of a spreadsheet's address (https://docs.google.com/spreadsheets/d/<id>/edit#gid=0), or the id itself. */
export function sheetIdFromUrl(text) {
  const t = String(text).trim(), m = /\/spreadsheets\/d\/([A-Za-z0-9_-]+)/.exec(t);
  if (m) return m[1];
  if (/^[A-Za-z0-9_-]{20,}$/.test(t)) return t;
  throw new SheetsError(`This is not the address of a Google spreadsheet: ${t.slice(0, 80)}`, { status: 400, reason: 'BAD_ADDRESS' });
}

// ---------- values ----------
const MAX_CELL = 50000; // characters in a cell (Google's limit)
/** What goes into a cell: text, a number, true / false, or '' for nothing. Dates become "2026-12-14 08:15:42" (UTC); other things become text. */
export function cell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? v : '';
  if (typeof v === 'boolean') return v;
  let s = v instanceof Date ? (Number.isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 19).replace('T', ' ')) : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (s.length > MAX_CELL) throw new SheetsError(`A cell can hold ${MAX_CELL} characters at most; this one has ${s.length}.`, { status: 400, reason: 'TOO_LONG' });
  return s;
}
const grid = rows => {
  if (!Array.isArray(rows) || rows.some(r => !Array.isArray(r))) throw new TypeError('rows must be an array of arrays');
  return rows.map(r => r.map(cell));
};
const same = (a, b) => String(a ?? '') === String(b ?? '');
const trimmed = rows => { const out = rows.map(r => { const x = r.slice(); while (x.length && x[x.length - 1] === '') x.pop(); return x; }); while (out.length && !out[out.length - 1].length) out.pop(); return out; };

// ---------- errors ----------
export class SheetsError extends Error {
  /** status: HTTP status (0 = no answer); reason: Google's reason text; uncertain: it may have been carried out although there was no answer; retryAfter: seconds. */
  constructor(message, { status = 0, reason = '', uncertain = false, retryAfter = 0 } = {}) {
    super(message); this.name = 'SheetsError'; Object.assign(this, { status, reason, uncertain, retryAfter });
  }
}
function explain(status, body, account) {
  const g = body?.error, text = (g?.message || (typeof body?.error === 'string' ? body.error : '') || '').toString().slice(0, 300), reason = g?.status || g?.errors?.[0]?.reason || '';
  const who = account ? ` (${account})` : '';
  let m;
  if (status === 400) m = `Google did not accept that request${text ? ': ' + text : ''}.`;
  else if (status === 401) m = 'Google refused the sign-in of the robot account. Check that its key file is the current one and the phone\'s clock is right.';
  else if (status === 403 && /rate|quota/i.test(reason + text)) m = 'Google says there have been too many requests. Wait a minute and try again.';
  else if (status === 403) m = `This spreadsheet is not shared with the robot account${who} as an Editor, or the Sheets API is not switched on for its project.`;
  else if (status === 404) m = `Google cannot find that spreadsheet or sheet. Check the address, and that it is shared with the robot account${who}.`;
  else if (status === 409) m = 'Someone else changed those cells first.';
  else if (status === 429) m = 'Google says there have been too many requests. Wait a minute and try again.';
  else if (status >= 500) m = 'Google had a problem. Try again shortly.';
  else m = `Google answered with an error (${status})${text ? ': ' + text : ''}.`;
  return new SheetsError(m, { status, reason });
}

// ---------- signing in as a service account ----------
const b64url = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const utf8 = s => new TextEncoder().encode(s);
function pemToDer(pem) {
  const m = /-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/.exec(String(pem).replace(/\\n/g, '\n'));
  if (!m) throw new SheetsError('The key file has no private key in the expected form (PKCS#8, "BEGIN PRIVATE KEY").', { reason: 'BAD_KEY' });
  const bin = atob(m[1].replace(/\s+/g, ''));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

/** The robot account: gives out one-hour access tokens, asking Google for a new one only when it needs to. `key`: the key file's content (text or the parsed object). */
export class ServiceAccount {
  constructor(key, { scope = SCOPE, fetch: f, now = () => Date.now(), subtle } = {}) {
    let k = key;
    if (typeof k === 'string') { try { k = JSON.parse(k); } catch { throw new SheetsError('The key file is not valid JSON.', { reason: 'BAD_KEY' }); } }
    if (!k || k.type !== 'service_account') throw new SheetsError('This is not a service account key file (it should say "type": "service_account"). Make a key for a service account in the Google Cloud console.', { reason: 'BAD_KEY' });
    if (!k.client_email || !k.private_key) throw new SheetsError('The key file is missing client_email or private_key.', { reason: 'BAD_KEY' });
    this.email = k.client_email; this.scope = scope; this.now = now;
    this.tokenUri = k.token_uri || 'https://oauth2.googleapis.com/token';
    this.kid = k.private_key_id; this.pem = k.private_key;
    this.fetch = f || ((...a) => globalThis.fetch(...a)); this.subtle = subtle || globalThis.crypto?.subtle;
    this.cached = null; this.pending = null; this.cryptoKey = null;
  }
  async signer() {
    if (!this.subtle) throw new SheetsError('This browser cannot sign (no crypto support).', { reason: 'NO_CRYPTO' });
    return (this.cryptoKey ||= this.subtle.importKey('pkcs8', pemToDer(this.pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']).catch(() => {
      this.cryptoKey = null; throw new SheetsError('The private key in the key file could not be read.', { reason: 'BAD_KEY' });
    }));
  }
  /** The signed request Google exchanges for a token: a JWT (header.claims.signature). */
  async assertion() {
    const iat = Math.floor(this.now() / 1000) - 10; // (a few seconds back: a phone clock that is slightly fast is still accepted)
    const header = { alg: 'RS256', typ: 'JWT', ...(this.kid ? { kid: this.kid } : {}) }, claims = { iss: this.email, scope: this.scope, aud: this.tokenUri, iat, exp: iat + 3600 };
    const input = b64url(utf8(JSON.stringify(header))) + '.' + b64url(utf8(JSON.stringify(claims)));
    const sig = new Uint8Array(await this.subtle.sign('RSASSA-PKCS1-v1_5', await this.signer(), utf8(input)));
    return input + '.' + b64url(sig);
  }
  async token() {
    if (this.cached && this.cached.until > this.now()) return this.cached.value;
    return (this.pending ||= this.fetchToken().finally(() => { this.pending = null; }));
  }
  invalidate() { this.cached = null; }
  async fetchToken() {
    const assertion = await this.assertion();
    let res;
    try {
      res = await this.fetch(this.tokenUri, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString() });
    } catch { throw new SheetsError('Could not reach Google to sign in (no signal?).', { status: 0, reason: 'NETWORK' }); }
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) {
      const why = [body.error, body.error_description].filter(Boolean).join(': ').slice(0, 200);
      throw new SheetsError(`Google would not sign the robot account in${why ? ' (' + why + ')' : ''}. Check the phone's clock, and that the key has not been deleted in the Google Cloud console.`, { status: res.status || 400, reason: body.error || 'TOKEN' });
    }
    this.cached = { value: body.access_token, until: this.now() + Math.max(60, (body.expires_in || 3600) - 60) * 1000 };
    return this.cached.value;
  }
}

// ---------- the client ----------
export class SheetsClient {
  /** tokens: { token(): Promise<string>, invalidate(): void, email? }. fetch / sleep / random can be replaced (tests). */
  constructor({ tokens, fetch: f, retries = 3, sleep = ms => new Promise(r => setTimeout(r, ms)), random = Math.random, base = API } = {}) {
    if (!tokens?.token) throw new TypeError('SheetsClient needs tokens (a ServiceAccount, or anything with token() and invalidate())');
    Object.assign(this, { tokens, retries, sleep, random, base });
    this.fetch = f || ((...a) => globalThis.fetch(...a));
  }

  /**
   * One call to the API. `idempotent`: doing it twice is the same as doing it once (reading, overwriting cells). If it may have been carried out although no answer came,
   * only an idempotent call is tried again; the error says `uncertain` otherwise.
   */
  async request(method, path, { query, body, idempotent = method === 'GET' || method === 'PUT' } = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query || {})) for (const x of Array.isArray(v) ? v : [v]) if (x !== undefined) qs.append(k, x);
    const url = this.base + path + (qs.toString() ? '?' + qs : '');
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const token = await this.tokens.token();
      let res, text = '';
      try {
        res = await this.fetch(url, { method, headers: { Authorization: 'Bearer ' + token, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
        text = await res.text();
      } catch {
        const e = new SheetsError('Could not reach Google (no signal?).', { status: 0, reason: 'NETWORK', uncertain: !idempotent && method !== 'GET' });
        if (idempotent && attempt < this.retries) { await this.sleep(this.delay(attempt, 0)); continue; }
        throw e;
      }
      let data = {};
      try { data = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
      if (res.ok) return data;
      const retryAfter = Number(res.headers?.get?.('retry-after')) || 0, err = explain(res.status, data, this.tokens.email);
      err.retryAfter = retryAfter;
      if (res.status === 401 && !refreshed) { refreshed = true; this.tokens.invalidate?.(); continue; } // the token ran out or was withdrawn: get a new one, once
      const rejected = res.status === 429 || (res.status === 403 && /rate|quota/i.test(err.reason + (data?.error?.message || '')));
      if (rejected && attempt < this.retries) { await this.sleep(this.delay(attempt, retryAfter)); continue; } // turned away before anything was done: safe for every call
      if (res.status >= 500) {
        err.uncertain = !idempotent;
        if (idempotent && attempt < this.retries) { await this.sleep(this.delay(attempt, retryAfter)); continue; }
      }
      throw err;
    }
  }
  delay(attempt, retryAfter) { return retryAfter ? Math.min(60000, retryAfter * 1000) : Math.min(30000, 500 * 2 ** attempt) * (0.5 + this.random() * 0.5); }

  // ----- looking -----
  /** { id, title, sheets: [{ id, title, index, rows, cols }] } */
  async meta(id) {
    const r = await this.request('GET', `/spreadsheets/${enc(id)}`, { query: { fields: 'spreadsheetId,properties.title,sheets.properties(sheetId,title,index,gridProperties(rowCount,columnCount))' } });
    return { id: r.spreadsheetId || id, title: r.properties?.title || '', sheets: (r.sheets || []).map(s => ({ id: s.properties.sheetId, title: s.properties.title, index: s.properties.index, rows: s.properties.gridProperties?.rowCount, cols: s.properties.gridProperties?.columnCount })) };
  }
  /** The cells of a range, as rows (Google leaves out empty cells at the end of a row and empty rows at the end: they are not there). render: 'FORMATTED_VALUE' (as shown), 'UNFORMATTED_VALUE', 'FORMULA'. */
  async read(id, range, { render = 'FORMATTED_VALUE' } = {}) {
    const r = await this.request('GET', `/spreadsheets/${enc(id)}/values/${enc(range)}`, { query: { majorDimension: 'ROWS', valueRenderOption: render, dateTimeRenderOption: 'FORMATTED_STRING' } });
    return r.values || [];
  }
  /** Several ranges at once: an array of rows-arrays in the order asked. */
  async readMany(id, ranges, { render = 'FORMATTED_VALUE' } = {}) {
    const r = await this.request('GET', `/spreadsheets/${enc(id)}/values:batchGet`, { query: { ranges, majorDimension: 'ROWS', valueRenderOption: render, dateTimeRenderOption: 'FORMATTED_STRING' } });
    return (r.valueRanges || []).map(v => v.values || []);
  }
  /** A sheet as a table: the row `headerRow` gives the column names; each row below is { row: its number in the sheet, values: { name: cell } }. */
  async readTable(id, sheet, { headerRow = 1, lastColumn = 'ZZ', render } = {}) {
    const rows = await this.read(id, `${quoteSheet(sheet)}!A${headerRow}:${lastColumn}`, { render });
    const head = rows[0] || [];
    return { headers: head, rows: rows.slice(1).map((r, i) => ({ row: headerRow + 1 + i, values: Object.fromEntries(head.map((h, c) => [h, r[c] ?? ''])) })).filter(r => Object.values(r.values).some(v => v !== '')) };
  }
  /** The numbers of the rows whose cell in `column` (a letter) is `value` (compared as text). */
  async findRows(id, sheet, column, value, { fromRow = 1 } = {}) {
    const col = (await this.read(id, `${quoteSheet(sheet)}!${column}${fromRow}:${column}`, { render: 'UNFORMATTED_VALUE' }));
    const hits = [];
    col.forEach((r, i) => { if (same(r[0], cell(value))) hits.push(fromRow + i); });
    return hits;
  }

  // ----- editing -----
  /** Writes `rows` into the cells from the top left of `range` (a single cell is enough). Overwrites: doing it twice is the same as once. */
  async write(id, range, rows, { formulas = false } = {}) {
    const r = await this.request('PUT', `/spreadsheets/${enc(id)}/values/${enc(range)}`, { query: { valueInputOption: formulas ? 'USER_ENTERED' : 'RAW' }, body: { range, majorDimension: 'ROWS', values: grid(rows) } });
    return { range: r.updatedRange, rows: r.updatedRows || 0, columns: r.updatedColumns || 0, cells: r.updatedCells || 0 };
  }
  /** Several writes in one request (one count against Google's per-minute limit): entries are { range, rows }. */
  async writeMany(id, entries, { formulas = false } = {}) {
    const r = await this.request('POST', `/spreadsheets/${enc(id)}/values:batchUpdate`, { idempotent: true, body: { valueInputOption: formulas ? 'USER_ENTERED' : 'RAW', data: entries.map(e => ({ range: e.range, majorDimension: 'ROWS', values: grid(e.rows) })) } });
    return { cells: r.totalUpdatedCells || 0, rows: r.totalUpdatedRows || 0 };
  }
  /** Adds rows after the last row of the table that starts in `range` (e.g. 'Jobs'!A:F). NOT safe to repeat: after an uncertain failure look at the sheet before trying again. */
  async append(id, range, rows, { formulas = false } = {}) {
    const r = await this.request('POST', `/spreadsheets/${enc(id)}/values/${enc(range)}:append`, { idempotent: false, query: { valueInputOption: formulas ? 'USER_ENTERED' : 'RAW', insertDataOption: 'INSERT_ROWS' }, body: { majorDimension: 'ROWS', values: grid(rows) } });
    return { range: r.updates?.updatedRange, rows: r.updates?.updatedRows || 0, cells: r.updates?.updatedCells || 0 };
  }
  async clear(id, range) {
    const r = await this.request('POST', `/spreadsheets/${enc(id)}/values/${enc(range)}:clear`, { idempotent: true, body: {} });
    return { range: r.clearedRange };
  }
  /**
   * Writes only if the cells still hold what the caller last saw (`expected`, rows). Not airtight: Google has no way to lock cells, so someone can still write between
   * the look and the write; it narrows the gap to a moment. Throws a SheetsError with status 409 if the cells have changed.
   */
  async updateIf(id, range, expected, rows, opts = {}) {
    const now = trimmed(await this.read(id, range, { render: 'UNFORMATTED_VALUE' })), want = trimmed(grid(expected));
    const equal = now.length === want.length && now.every((r, i) => r.length === want[i].length && r.every((c, j) => same(c, want[i][j])));
    if (!equal) throw new SheetsError('Someone else changed those cells first.', { status: 409, reason: 'CHANGED' });
    return this.write(id, range, rows, opts);
  }
  /** Structural changes and formatting: the spreadsheets.batchUpdate requests, as Google documents them. Not repeated after an uncertain failure unless you say `idempotent`. */
  async batch(id, requests, { idempotent = false } = {}) {
    const r = await this.request('POST', `/spreadsheets/${enc(id)}:batchUpdate`, { idempotent, body: { requests } });
    return r.replies || [];
  }
  /** Adds a sheet (tab) and gives its id. */
  async addSheet(id, title, { rows = 1000, cols = 26 } = {}) {
    const [r] = await this.batch(id, [{ addSheet: { properties: { title, gridProperties: { rowCount: rows, columnCount: cols } } } }]);
    return r.addSheet.properties.sheetId;
  }
}
const enc = s => encodeURIComponent(s);

/** Settings > Check Google Sheet: signs in and reads the sheet's name and tabs; changes nothing. `text` = {"sheet": address or id, "key": the key file}. */
export async function sheets_check(text) {
  const { sheet, key } = JSON.parse(text);
  const found = await new SheetsClient({ tokens: new ServiceAccount(key) }).meta(sheetIdFromUrl(sheet));
  return `Connected to “${found.title}”. Tabs: ${found.sheets.map(s => s.title).join(', ')}`;
}
