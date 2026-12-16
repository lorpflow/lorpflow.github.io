// Photo markup editor: draw with a finger, place typed text, then flatten everything into a JPEG File.
// Text tool: dragging the picture moves it so the part you want can be brought above the phone's keyboard; a tap (no drag) places the typed text there.
// It can only move along an axis where it overflows the part of the screen it is seen in (the photo area minus the keyboard); with the keyboard closed it all fits, so it sits in place again.
// Resolves with the File, or null if the user cancels. Driven by the #editor markup in index.html.
// `north` (optional) comes from compass.js: {ok:true, arrowDeg} draws a north arrow top right (arrowDeg = clockwise turn from the picture's
// "up" to north); {ok:false, reason} draws nothing and shows the reason on a bar, so a missing arrow is never a surprise.

const MAX_SIDE = 3072; // longest edge of the saved image
const DRAG_PX = 8;     // a finger that moves less than this is a tap
let color = '#ff3b30', edge = '#ffffff', size = 1; // remembered between photos

export async function annotate(file, north = null) {
  const $ = id => document.getElementById(id);
  const ed = $('editor'), cv = $('ed-canvas'), input = $('ed-text');
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const W = Math.round(bmp.width * k), H = Math.round(bmp.height * k), unit = Math.max(W, H);
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');

  const items = [];
  let tool = 'draw', cur = null, drag = null, panX = 0, panY = 0; // pan: how far the picture has been dragged on screen (CSS px) in the text tool
  const lineW = () => unit / [500, 250, 120][size];
  const fontPx = () => unit / [50, 30, 18][size];

  function drawItem(it) {
    if (it.t === 's') {
      ctx.strokeStyle = it.c; ctx.lineWidth = it.w; ctx.lineCap = ctx.lineJoin = 'round';
      ctx.beginPath();
      it.p.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
    } else {
      ctx.font = '700 ' + it.f + 'px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
      ctx.lineWidth = it.f / 6; ctx.strokeStyle = it.e; ctx.strokeText(it.s, it.p[0], it.p[1]);
      ctx.fillStyle = it.c; ctx.fillText(it.s, it.p[0], it.p[1]);
    }
  }
  function segment(it) { // draw only the newest piece of a stroke while the finger moves
    const a = it.p[it.p.length - 2], b = it.p[it.p.length - 1];
    ctx.strokeStyle = it.c; ctx.lineWidth = it.w; ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
  }
  function drawNorth() { // always the last thing drawn, so markup can never hide it
    if (!north || north.ok !== true) return;
    const R = unit / 22, m = unit / 45, c = R * 1.65, rot = north.arrowDeg * Math.PI / 180;
    ctx.save();
    ctx.translate(W - m - c, m + c);
    ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.beginPath(); ctx.arc(0, 0, c, 0, Math.PI * 2); ctx.fill();
    ctx.save(); ctx.rotate(rot);
    ctx.beginPath(); ctx.moveTo(0, -R * 0.85); ctx.lineTo(R * 0.5, R * 0.75); ctx.lineTo(0, R * 0.35); ctx.lineTo(-R * 0.5, R * 0.75); ctx.closePath();
    ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineJoin = 'round'; ctx.lineWidth = R / 14; ctx.strokeStyle = '#000'; ctx.stroke();
    ctx.restore();
    ctx.font = '700 ' + R * 0.55 + 'px system-ui, -apple-system, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff'; ctx.fillText('N', Math.sin(rot) * R * 1.25, -Math.cos(rot) * R * 1.25); // the N stays upright beside the tip
    ctx.restore();
  }
  function redraw() { ctx.drawImage(bmp, 0, 0, W, H); items.forEach(drawItem); drawNorth(); }

  return new Promise(resolve => {
    const ac = new AbortController();
    const on = (el, ev, fn) => el.addEventListener(ev, fn, { signal: ac.signal });
    const finish = v => { ac.abort(); ed.hidden = true; cv.style.transform = ''; cv.style.cursor = ''; bmp.close(); resolve(v); };
    const press = (list, chosen) => list.forEach(x => x.setAttribute('aria-pressed', x === chosen));
    const swatches = [...ed.querySelectorAll('.sw')], sizes = [...ed.querySelectorAll('.sz')];

    const showPan = () => { cv.style.transform = panX || panY ? `translate(${panX}px, ${panY}px)` : ''; };
    const vv = globalThis.visualViewport; // the part of the page the phone is showing (the keyboard shrinks it)
    const clamp = (v, [lo, hi]) => Math.max(lo, Math.min(hi, v));
    /** How far the picture may be moved on each axis: only as far as it overflows what can be seen, so the visible area stays covered. Fits on an axis: no range (0). */
    const panRange = () => {
      const r = cv.getBoundingClientRect(), box = (cv.parentElement || cv).getBoundingClientRect();
      const L = r.left - panX, T = r.top - panY; // where the picture sits with no pan
      let a = box.left, b = box.top, c = box.left + box.width, d = box.top + box.height;
      if (vv) { a = Math.max(a, vv.offsetLeft); b = Math.max(b, vv.offsetTop); c = Math.min(c, vv.offsetLeft + vv.width); d = Math.min(d, vv.offsetTop + vv.height); }
      const axis = (p0, size, lo, hi) => (size <= hi - lo + 0.5 ? [0, 0] : [hi - (p0 + size), lo - p0]);
      return { x: axis(L, r.width, a, c), y: axis(T, r.height, b, d) };
    };
    const fitPan = () => { // (ignored once the editor is closed)
      if (ac.signal.aborted) return;
      // the keyboard came or went, or the phone was turned: keep the picture inside its range (back in place when it all fits again)
      if (tool !== 'text') panX = panY = 0; else { const g = panRange(); panX = clamp(panX, g.x); panY = clamp(panY, g.y); }
      showPan();
    };
    const setTool = t => {
      tool = t; drag = null;
      if (t !== 'text') { panX = panY = 0; showPan(); } // drawing always starts with the picture back in place
      cv.style.cursor = t === 'text' ? 'grab' : '';
      if (t === 'text') setTimeout(fitPan, 350); // (the keyboard is on its way up)
      $('ed-draw').setAttribute('aria-pressed', t === 'draw');
      $('ed-type').setAttribute('aria-pressed', t === 'text');
      $('ed-text-row').hidden = t !== 'text';
      if (t === 'text') input.focus();
    };
    const pt = e => {
      const r = cv.getBoundingClientRect();
      return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height];
    };

    const place = e => {
      const s = input.value.trim();
      if (!s) { input.focus(); return; }
      const it = { t: 'x', s, c: color, e: edge, f: fontPx(), p: pt(e) };
      items.push(it); drawItem(it); input.value = '';
    };
    on(cv, 'pointerdown', e => {
      e.preventDefault(); // (this also keeps the keyboard up while the picture is dragged and tapped)
      if (tool === 'text') {
        if (drag) return; // one finger at a time
        cv.setPointerCapture(e.pointerId);
        drag = { id: e.pointerId, x: e.clientX, y: e.clientY, px: panX, py: panY, moved: false };
        return;
      }
      cv.setPointerCapture(e.pointerId);
      const [x, y] = pt(e);
      cur = { t: 's', c: color, w: lineW(), p: [[x, y], [x + 0.01, y]] }; // a tap leaves a dot
      segment(cur);
    });
    on(cv, 'pointermove', e => {
      if (drag) {
        if (e.pointerId !== drag.id) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) < DRAG_PX) return; // a wobbling tap is still a tap
        drag.moved = true;
        const g = panRange();
        panX = clamp(drag.px + dx, g.x); panY = clamp(drag.py + dy, g.y);
        showPan();
      } else if (cur) { cur.p.push(pt(e)); segment(cur); }
    });
    const end = () => { if (cur) { items.push(cur); cur = null; } };
    on(cv, 'pointerup', e => {
      if (drag) { const d = drag; drag = null; if (e.pointerId === d.id && !d.moved) place(e); return; } // tap, not drag: place the text here
      end();
    });
    on(cv, 'pointercancel', () => { drag = null; end(); });

    swatches.forEach(b => on(b, 'click', () => { color = b.dataset.c; edge = b.dataset.o; press(swatches, b); }));
    sizes.forEach(b => on(b, 'click', () => { size = +b.dataset.i; press(sizes, sizes[size]); }));
    on($('ed-draw'), 'click', () => setTool('draw'));
    on($('ed-type'), 'click', () => setTool('text'));
    on(input, 'keydown', e => { if (e.key === 'Enter') input.blur(); });
    if (vv) { on(vv, 'resize', fitPan); on(vv, 'scroll', fitPan); }
    if (globalThis.addEventListener) on(globalThis, 'resize', fitPan);
    on(input, 'blur', () => setTimeout(fitPan, 300)); // (keyboard closing: the viewport events usually say so first)
    on($('ed-undo'), 'click', () => { items.pop(); redraw(); });
    on($('ed-cancel'), 'click', () => finish(null));
    on($('ed-done'), 'click', () => { redraw(); cv.toBlob(b => finish(b
      ? new File([b], file.name.replace(/\.[^.]+$/, '') + '_marked.jpg', { type: 'image/jpeg', lastModified: Date.now() })
      : null), 'image/jpeg', 0.92); });

    press(swatches, swatches.find(b => b.dataset.c === color) || swatches[0]);
    press(sizes, sizes[size]);
    input.value = ''; panX = panY = 0; showPan();
    const note = $('ed-note');
    if (note) {
      note.hidden = !north;
      if (north && north.ok === true) { note.className = 'enote ok'; note.textContent = 'North arrow added from the compass at the time of the photo (true north).'; }
      else if (north) { note.className = 'enote bad'; note.textContent = `No north arrow: ${north.reason}. Cancel to retake, or Done to save without it.`; }
    }
    redraw();
    setTool('draw');
    ed.hidden = false;
  });
}
