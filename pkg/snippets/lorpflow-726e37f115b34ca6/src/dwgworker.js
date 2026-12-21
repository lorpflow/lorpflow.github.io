// Runs in a worker: reads a .dwg off the page's thread (see `_job` in dwgview.js). Started by `dwg_open`; one file per worker, then it is shut down.
import { _job } from './dwgview.js';
self.postMessage({ ready: true }); // (the page gives up on a worker that does not say this soon)
self.onmessage = async e => {
  let r;
  try { r = await _job(e.data); } catch (err) { r = { error: String(err?.message || err) }; }
  self.postMessage(r);
};
