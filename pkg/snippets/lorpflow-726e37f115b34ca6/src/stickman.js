// Little stick-figure scenes drawn over the app. They never take a tap, and they stop at once if what they are about goes away.
// A scene is { ms, draw(t, look) -> SVG markup } on a W x H stage whose bottom edge is the top of the bottom bar (the panel with the Schedule, Photos, Forms, Maps ... buttons): whatever is below that edge is "behind the panel".
// `look` = [x, y] on the stage of the thing being pointed at.
//
// The one scene so far: after a minute on screen, if the Forms button is flashing and the bottom bar is in view, a figure puts up a ladder behind the bar,
// climbs it, points at the Forms button, waves, points again and climbs back down. Once each time the app is opened or brought back.

export const W = 120, H = 150;
const SCALE = 1.35; // drawn this much bigger on the screen
const WAIT = 60000; // ms on screen before it may appear

const clamp = v => Math.max(0, Math.min(1, v));
const ease = v => { const k = clamp(v); return k * k * (3 - 2 * k); };
const mix = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];

/** A two-part limb (each part `len` long) from `a` towards `b`, bent to one side: the elbow or knee, and where it really ends. */
export function _limb(a, b, len, side) {
  const dx = b[0] - a[0], dy = b[1] - a[1], far = Math.hypot(dx, dy) || 1, d = Math.min(far, 2 * len - 0.01), ux = dx / far, uy = dy / far;
  const out = Math.sqrt(len * len - (d / 2) ** 2) * side;
  return { mid: [a[0] + ux * d / 2 - uy * out, a[1] + uy * d / 2 + ux * out], end: [a[0] + ux * d, a[1] + uy * d] };
}

// ---------- the ladder scene ----------
const STEPS = [['raise', 500], ['climb', 2000], ['point', 1800], ['wave', 1100], ['again', 1500], ['descend', 1800], ['lower', 500]];
export const LADDER_MS = STEPS.reduce((n, [, ms]) => n + ms, 0);
const CX = W / 2, RUNG = 11, STRIDE = 2 * RUNG, TOP = H - 94; // TOP: the top of the ladder once it is up
const HIP_LOW = H + 70, HIP_HIGH = H - 44, CLIMB = HIP_LOW - HIP_HIGH; // LOW: all of the figure is behind the panel

/** Where everything is at time `t` (ms). */
export function _pose(t, look) {
  let step = 'lower', p = 1;
  for (let i = 0, from = 0; i < STEPS.length; from += STEPS[i][1], i++) if (t < from + STEPS[i][1]) { step = STEPS[i][0]; p = (t - from) / STEPS[i][1]; break; }
  const raised = step === 'raise' ? ease(p) : step === 'lower' ? 1 - ease(p) : 1;
  const up = step === 'raise' || step === 'lower' ? 0 : step === 'climb' ? p : step === 'descend' ? 1 - p : 1;
  const side = look[0] < CX ? -1 : 1, arm = side < 0 ? 0 : 1; // the arm nearer the button does the gesturing
  const pointing = step === 'point' ? ease(p * 5) : step === 'again' ? ease(p * 5) * ease((1 - p) * 5) : step === 'wave' ? 1 - ease(p * 4) : 0;
  const waving = step === 'wave' ? ease(p * 4) : step === 'again' ? 1 - ease(p * 5) : 0;
  const lean = side * 16 * Math.max(pointing, waving); // leaning out from the ladder, so the arm is clear of it
  const climbed = CLIMB * up, hip = [CX + Math.sin(climbed / STRIDE * Math.PI) * 3 + lean * 0.5, HIP_LOW - climbed];
  // hands and feet hold a rung, then reach two rungs on; left hand moves with right foot
  const held = phase => { const u = climbed / STRIDE + phase, n = Math.floor(u); return (n + ease((u - n - 0.5) * 2) - phase) * STRIDE; };
  const feet = [[CX - 9, HIP_LOW + 34 - held(0)], [CX + 9, HIP_LOW + 34 - held(0.5)]];
  const neck = [hip[0] + lean * 0.5, hip[1] - 28];
  let hands = [[CX - 12, HIP_LOW - 40 - held(0.5)], [CX + 12, HIP_LOW - 40 - held(0)]];

  const dx = look[0] - neck[0], dy = look[1] - neck[1], far = Math.hypot(dx, dy) || 1;
  if (pointing || waving) {
    const jab = step === 'point' || step === 'again' ? 1 - 0.2 * (1 - Math.cos(p * Math.PI * 6)) / 2 : 1;
    const atIt = [neck[0] + dx / far * 33 * jab, neck[1] + dy / far * 33 * jab];
    const hello = [neck[0] + side * (19 + Math.sin(p * Math.PI * 6) * 7), neck[1] - 20];
    let hand = mix(hands[arm], atIt, pointing);
    hand = mix(hand, hello, waving);
    hands = hands.map((h, i) => i === arm ? hand : h);
  }
  return { step, raised, hip, neck, feet, hands, arm, gaze: pointing > 0.5 ? [dx / far * 3, dy / far * 3] : [0, 0] };
}

function drawLadder(t, look) {
  const { raised, hip, neck, feet, hands, gaze } = _pose(t, look);
  const xy = ([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`;
  const limb = (a, b, len, side) => { const { mid, end } = _limb(a, b, len, side); return `M${xy(a)}L${xy(mid)}L${xy(end)}`; };
  const sink = (1 - raised) * (H - TOP + 8);
  let ladder = `M${CX - 14} ${TOP + sink}V${H + 8 + sink}M${CX + 14} ${TOP + sink}V${H + 8 + sink}`;
  for (let y = TOP + 8; y < H + 8; y += RUNG) ladder += `M${CX - 14} ${y + sink}h28`;
  const body = `M${xy(hip)}L${xy(neck)}` + limb(neck, hands[0], 17, 1) + limb(neck, hands[1], 17, -1) + limb(hip, feet[0], 18, 1) + limb(hip, feet[1], 18, -1);
  const head = [neck[0] + gaze[0], neck[1] - 10];
  // each line is drawn twice, a wide white one underneath, so it shows on photos, dark maps and light ones
  const line = (d, colour, w) => `<path d="${d}" fill="none" stroke="#fff" stroke-width="${w + 3}" stroke-linecap="round" stroke-linejoin="round"/>`
    + `<path d="${d}" fill="none" stroke="${colour}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  return line(ladder, '#9a6a2f', 2.5) + line(body, '#111', 3)
    + `<circle cx="${head[0].toFixed(1)}" cy="${head[1].toFixed(1)}" r="9" fill="#fff" stroke="#111" stroke-width="2.5"/>`
    + [-3, 3].map(x => `<circle cx="${(head[0] + x + gaze[0]).toFixed(1)}" cy="${(head[1] - 1 + gaze[1]).toFixed(1)}" r="1.4" fill="#111"/>`).join('');
}

// ---------- when, and where ----------
/** The bottom bar and the flashing button's icon, or null when the button is not flashing or something covers the bar. */
export function _scene() {
  const bar = document.getElementById('bottom'), button = document.getElementById('nav-form');
  if (document.visibilityState !== 'visible' || !bar || !button?.classList.contains('blink')) return null;
  const box = bar.getBoundingClientRect(), icon = (button.querySelector('svg') || button).getBoundingClientRect();
  if (!box.width || !box.height || !icon.width) return null;
  const at = [icon.left + icon.width / 2, icon.top + icon.height / 2];
  if (!bar.contains(document.elementFromPoint(...at))) return null;
  return { box, icon: at };
}

let stage = null;
export function stick_stop() { stage?.remove(); stage = null; }

function play() {
  const el = stage = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.id = 'stick-stage';
  el.setAttribute('viewBox', `0 0 ${W} ${H}`);
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = `position:fixed;z-index:6;width:${W * SCALE}px;height:${H * SCALE}px;overflow:hidden;pointer-events:none`;
  document.body.append(el);
  let start = null;
  const frame = now => {
    if (stage !== el) return;
    const scene = _scene(), t = now - (start ??= now);
    if (!scene || t >= LADDER_MS) return stick_stop();
    const { box, icon } = scene;
    // the ladder goes up a little way along from the button, so that pointing down at it reads; on whichever side has room
    const half = W * SCALE / 2, along = icon[0] + 120 + half <= box.right ? icon[0] + 120 : icon[0] - 120;
    const left = Math.max(box.left, Math.min(along - half, box.right - 2 * half)), top = box.top - H * SCALE;
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.innerHTML = drawLadder(Math.max(0, t), [(icon[0] - left) / SCALE, (icon[1] - top) / SCALE]);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

let watching = false;
export function stick_watch() {
  if (watching) return;
  watching = true;
  let since = Date.now(), done = false;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { since = Date.now(); done = false; } else stick_stop();
  });
  setInterval(() => {
    if (done || stage || Date.now() - since < WAIT || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || !_scene()) return;
    done = true;
    play();
  }, 1000);
}
