// Motion primitives. Everything is cancellable mid-flight and starts from the live on-screen value
// (apple-design §3), so no animation ever locks out input.

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const ease = {
  inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  out: (t) => 1 - Math.pow(1 - t, 3),
  outQuint: (t) => 1 - Math.pow(1 - t, 5),
  smooth: (t) => t * t * (3 - 2 * t),
};

// A fixed-duration tween for things the user did not grab (camera flights, counters).
export function tween(duration, onUpdate, { ease: curve = ease.inOut, onDone } = {}) {
  let start, raf, alive = true;
  const step = (now) => {
    if (!alive) return;
    start ??= now;
    const p = duration <= 0 ? 1 : Math.min(1, (now - start) / duration);
    onUpdate(curve(p), p);
    if (p < 1) raf = requestAnimationFrame(step);
    else { alive = false; onDone?.(); }
  };
  raf = requestAnimationFrame(step);
  return { cancel() { alive = false; cancelAnimationFrame(raf); }, get alive() { return alive; } };
}

// Momentum after a flick, using the exponential decay Apple ships for scroll views (§6):
// displacement(t) = v * tau * (1 - rate^t), tau = -1/ln(rate). v in px/ms.
export function decay(vx, vy, onDelta, { rate = 0.998, onDone } = {}) {
  const tau = -1 / Math.log(rate);
  const tx = vx * tau, ty = vy * tau;
  let start, raf, alive = true, lx = 0, ly = 0;
  const step = (now) => {
    if (!alive) return;
    start ??= now;
    const f = 1 - Math.pow(rate, now - start);
    const x = tx * f, y = ty * f;
    onDelta(x - lx, y - ly);
    lx = x; ly = y;
    if (Math.hypot(tx - x, ty - y) > 0.4) raf = requestAnimationFrame(step);
    else { alive = false; onDone?.(); }
  };
  raf = requestAnimationFrame(step);
  return { cancel() { alive = false; cancelAnimationFrame(raf); }, get alive() { return alive; } };
}

// A spring in Apple's terms: `response` (seconds) and `damping` ratio (1 = no overshoot).
// It takes the gesture's release velocity, so there is no seam between drag and animation (§5).
export function spring(from, to, onUpdate, { velocity = 0, response = 0.42, damping = 1, onDone } = {}) {
  const k = Math.pow((2 * Math.PI) / response, 2);
  const c = (4 * Math.PI * damping) / response;
  let x = from - to, v = velocity, last, raf, alive = true;
  const step = (now) => {
    if (!alive) return;
    const dt = Math.min(0.032, last ? (now - last) / 1000 : 1 / 60);
    last = now;
    for (let i = 0; i < 4; i++) {           // sub-steps keep stiff springs stable
      const h = dt / 4;
      v += (-k * x - c * v) * h;
      x += v * h;
    }
    onUpdate(to + x, v);
    if (Math.abs(x) > 0.25 || Math.abs(v) > 2) raf = requestAnimationFrame(step);
    else { alive = false; onUpdate(to, 0); onDone?.(); }
  };
  raf = requestAnimationFrame(step);
  return { cancel() { alive = false; cancelAnimationFrame(raf); }, get alive() { return alive; } };
}
