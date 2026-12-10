// Phone layout: the board and search live in a bottom sheet you can drag between three heights.
// Drag tracks the finger 1:1, resists past the ends, and on release projects the flick's momentum
// to pick a detent, then settles there with a spring that starts at the finger's velocity.
import { spring, clamp, reducedMotion } from './anim.js';

const project = (v, rate = 0.998) => ((v / 1000) * rate) / (1 - rate);   // px/s -> px (apple-design §6)
const rubber = (over, dim, c = 0.55) => (over * dim * c) / (dim + c * Math.abs(over));

export class Sheet {
  constructor(el, handle, { detents, onSettle }) {
    this.el = el;
    this.handle = handle;
    this.detents = detents;          // () => translateY values, most open first
    this.onSettle = onSettle;
    this.y = 0;
    this.on = false;
    this.bind();
  }

  enable(on) {
    this.on = on;
    this.anim?.cancel();
    if (!on) { this.el.style.transform = ''; return; }
    const d = this.detents();
    this.index = Math.min(1, d.length - 1); // show the first row with the map on load
    this.set(d[this.index]);
  }

  set(y) { this.y = y; this.el.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0)`; }

  snap(i, velocity = 0) {
    const d = this.detents();
    this.anim?.cancel();
    if (reducedMotion()) {
      this.set(d[i]); this.index = i; this.onSettle?.(i); return;
    }
    this.anim = spring(this.y, d[i], (y) => this.set(y), { velocity, response: 0.38, damping: velocity ? 0.86 : 1, onDone: () => this.onSettle?.(i) });
    this.index = i;
  }

  bind() {
    let startY, startT, samples = [], dragging = false;
    this.handle.addEventListener('pointerdown', (e) => {
      if (!this.on || e.target.closest('button, [role="slider"], a')) return;
      dragging = true;
      this.anim?.cancel();
      this.handle.setPointerCapture(e.pointerId);
      startY = e.clientY - this.y;
      startT = this.y;
      samples = [{ t: e.timeStamp, y: e.clientY }];
    });
    this.handle.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const d = this.detents(), lo = d[0], hi = d.at(-1);
      let y = e.clientY - startY;
      if (y < lo) y = lo + rubber(y - lo, window.innerHeight);
      if (y > hi) y = hi + rubber(y - hi, window.innerHeight);
      this.set(y);
      samples.push({ t: e.timeStamp, y: e.clientY });
      while (samples.length > 2 && e.timeStamp - samples[0].t > 90) samples.shift();
    });
    const end = (e) => {
      if (!dragging) return;
      dragging = false;
      const a = samples[0], b = samples.at(-1);
      const v = b.t > a.t ? ((b.y - a.y) / (b.t - a.t)) * 1000 : 0;        // px/s
      const d = this.detents();
      const target = clamp(this.y + project(v), d[0], d.at(-1));
      let best = 0;
      d.forEach((y, i) => { if (Math.abs(y - target) < Math.abs(d[best] - target)) best = i; });
      if (Math.abs(this.y - startT) < 4 && Math.abs(v) < 50) best = this.index === d.length - 1 ? 1 : d.length - 1;  // tap toggles
      this.snap(best, v);
    };
    this.handle.addEventListener('pointerup', end);
    this.handle.addEventListener('pointercancel', end);
  }
}
