// The clock. Play the next hour the feed predicted, or grab the playhead and scrub it 1:1.
import { hm, hms } from './fmt.js';
import { clamp, reducedMotion } from './anim.js';

const ICON = `<svg viewBox="0 0 20 20" aria-hidden="true">
  <path class="i-play" d="M6.5 4.2v11.6c0 .6.7 1 1.2.7l9-5.8c.5-.3.5-1 0-1.3l-9-5.8c-.5-.4-1.2 0-1.2.6z"/>
  <g class="i-pause"><rect x="5" y="4" width="3.6" height="12" rx="1.2"/><rect x="11.4" y="4" width="3.6" height="12" rx="1.2"/></g>
  <path class="i-replay" d="M10 4.5a5.5 5.5 0 1 1-5.2 3.7" fill="none" stroke-width="2" stroke-linecap="round"/><path class="i-replay" d="M3.6 4.3l1.5 3.9 3.8-1.6z"/>
</svg>`;

export class Timeline {
  constructor(root, { onSeek, onToggle }) {
    this.root = root;
    this.onSeek = onSeek;
    this.onToggle = onToggle;
    root.innerHTML = `
      <button class="play" type="button" aria-label="Play the next hour">${ICON}</button>
      <div class="clock" aria-live="off"><span class="clock-t">--:--</span><span class="clock-rel"></span></div>
      <div class="track" role="slider" tabindex="0" aria-label="Time in Boston">
        <div class="tl-bars" aria-hidden="true"></div>
        <div class="rail"><div class="band"></div><div class="fill"></div></div>
        <div class="head"></div>
        <div class="axis"></div>
        <div class="bar-tip" aria-hidden="true" hidden></div>
      </div>
      <p class="time-reason" hidden>Live clock: play and scrubbing are off.</p>`;
    this.btn = root.querySelector('.play');
    this.clockT = root.querySelector('.clock-t');
    this.clockRel = root.querySelector('.clock-rel');
    this.track = root.querySelector('.track');
    this.fill = root.querySelector('.fill');
    this.band = root.querySelector('.band');
    this.head = root.querySelector('.head');
    this.barsEl = root.querySelector('.tl-bars');
    this.tip = root.querySelector('.bar-tip');
    this.axis = root.querySelector('.axis');
    this.btn.addEventListener('click', () => this.onToggle());
    this.bindScrub();
    this.bindTip();
  }

  // bars: [{ t, count, costly } | { t, pending }], one per `step` seconds from t0 (presentation.js riskSeries)
  setRange(t0, t1, bars = [], benchSeconds = 1200) {
    const w = this.track.clientWidth, step = w < 320 ? 1800 : w < 520 ? 1200 : 600;   // labels never touch
    this.t0 = t0; this.t1 = t1; this.benchSeconds = benchSeconds;
    this.track.setAttribute('aria-valuemin', t0);
    this.track.setAttribute('aria-valuemax', t1);
    const pct = (t) => `${(((t - t0) / (t1 - t0)) * 100).toFixed(3)}%`;
    this.band.style.width = pct(Math.min(t1, t0 + benchSeconds));
    this.band.title = 'Connecting departures in the next 20 minutes';
    this.drawBars(bars);
    this.axis.innerHTML = '';
    const first = Math.ceil(t0 / step) * step;
    for (let t = first; t <= t1; t += step) {
      const p = (t - t0) / (t1 - t0);
      if (p < 0.05 || p > 0.95) continue;                 // never clip an edge label
      const s = document.createElement('span');
      s.style.left = `${(p * 100).toFixed(2)}%`;
      s.textContent = hm(t).replace(/ (AM|PM)$/, '');
      this.axis.appendChild(s);
    }
  }

  drawBars(bars) {
    const el = this.barsEl, span = this.t1 - this.t0;
    if (!el) return;
    const barStep = bars.length > 1 ? bars[1].t - bars[0].t : 120;
    const first = !this.bars?.some((b) => !b.pending) && bars.some((b) => !b.pending);   // the first counts grow in, once
    const max = Math.max(10, ...bars.map((b) => b.count ?? 0));
    while (el.children.length < bars.length) el.appendChild(Object.assign(document.createElement('i'), { className: 'tl-bar', innerHTML: '<b></b>' }));
    while (el.children.length > bars.length) el.lastChild.remove();
    const stub = 0.07;
    bars.forEach((b, i) => {
      const bar = el.children[i];
      bar.style.left = `${(((b.t - this.t0) / span) * 100).toFixed(3)}%`;
      bar.style.width = `calc(${((barStep / span) * 100).toFixed(3)}% - 2px)`;
      bar.style.setProperty('--i', i);
      bar.style.setProperty('--c', b.count ? (b.costly / b.count).toFixed(3) : 0);
      bar.classList.toggle('tl-pending', !!b.pending);
      bar.classList.toggle('tl-zero', !b.pending && !b.count);
      const h = b.pending ? 0.3 : !b.count ? stub : Math.max(stub, b.count / max);   // pending: a placeholder, not a zero
      if (first) bar.style.setProperty('--h', stub);
      bar.dataset.h = h;
    });
    if (first && !reducedMotion()) {
      el.classList.add('tl-enter');
      void el.offsetHeight;                                   // commit the stubs so the bars grow from them
      clearTimeout(this.enterTimer);
      this.enterTimer = setTimeout(() => el.classList.remove('tl-enter'), 1400);
    }
    for (const bar of el.children) bar.style.setProperty('--h', bar.dataset.h);
    this.bars = bars;
    this.barStep = barStep;
    this.barState = bars.map(() => null);
    this.root.classList.toggle('no-bars', !bars.length);
    if (this.lastT != null) this.markBars(this.lastT);
  }

  markBars(t) {
    (this.bars ?? []).forEach((b, i) => {
      const state = t < b.t ? 'ahead' : t < b.t + this.barStep ? 'now' : 'past';
      if (state === this.barState[i]) return;
      const bar = this.barsEl.children[i];
      bar.classList.toggle('tl-past', state === 'past');
      bar.classList.toggle('tl-now', state === 'now');
      this.barState[i] = state;
    });
  }

  barAt(clientX) {
    if (!this.bars?.length) return -1;
    const r = this.track.getBoundingClientRect();
    const t = this.t0 + clamp((clientX - r.left - 9) / (r.width - 18), 0, 1) * (this.t1 - this.t0);
    const i = Math.floor((t - this.bars[0].t) / this.barStep);
    return i >= 0 && i < this.bars.length ? i : -1;
  }

  showTip(i) {
    const prev = this.hot;
    if (prev != null && prev !== i) this.barsEl.children[prev]?.classList.remove('tl-hot');
    this.hot = i < 0 ? null : i;
    if (i < 0) { this.tip.hidden = true; return; }
    const b = this.bars[i], bar = this.barsEl.children[i];
    bar.classList.add('tl-hot');
    const at = hm(b.t);
    this.tip.textContent = b.pending ? `${at} · Relate is still running this forecast`
      : !b.count ? `${at} · nothing at risk` : `${at} · ${b.count} at risk · ${b.costly} cost 10+ min`;
    this.tip.hidden = false;
    const tw = this.tip.offsetWidth, w = this.track.clientWidth;
    const x = bar.offsetLeft + 9 + bar.offsetWidth / 2;
    this.tip.style.left = `${clamp(x, tw / 2, w - tw / 2).toFixed(1)}px`;
  }

  bindTip() {
    this.track.addEventListener('pointermove', (e) => {
      if (this.realtime || (e.pointerType !== 'mouse' && !this.track.classList.contains('scrubbing'))) return;
      this.showTip(this.barAt(e.clientX));
    });
    this.track.addEventListener('pointerleave', () => this.showTip(-1));
  }

  setTime(t, live = true) {
    if (this.t0 == null) { this.clockT.textContent = hm(t); this.clockRel.textContent = 'start'; return; }
    const p = clamp((t - this.t0) / (this.t1 - this.t0), 0, 1);
    this.band.style.left = `${(p * 100).toFixed(3)}%`;
    this.band.style.width = `${((Math.min(this.t1, t + this.benchSeconds) - Math.max(this.t0, t)) / (this.t1 - this.t0) * 100).toFixed(3)}%`;
    this.fill.style.transform = `scaleX(${p.toFixed(4)})`;
    this.head.style.left = `calc(9px + ${(p * 100).toFixed(3)}% - ${(p * 18).toFixed(2)}px)`;   // the knob stays inside the track
    const label = this.realtime ? hms(t) : hm(t);
    if (label !== this.lastLabel) {
      this.clockT.textContent = label;
      const m = Math.round((t - this.t0) / 60);
      this.clockRel.textContent = this.realtime ? 'Boston now' : m <= 0 ? 'start' : `${m} min in`;
      this.track.setAttribute('aria-valuenow', Math.round(t));
      const bar = this.bars?.find((b) => t >= b.t && t < b.t + this.barStep && !b.pending);
      this.track.setAttribute('aria-valuetext', bar ? `${label}, ${bar.count} at risk` : label);
      this.lastLabel = label;
    }
    this.lastT = t;
    this.markBars(t);
    this.root.classList.toggle('live', live);
  }

  setRealtime(on) {
    this.realtime = on;
    this.lastLabel = null;
    this.btn.disabled = on;
    this.btn.classList.remove('invite');
    this.track.setAttribute('aria-disabled', String(on));
    this.track.tabIndex = on ? -1 : 0;
    this.root.classList.toggle('realtime', on);
    this.root.querySelector('.time-reason').hidden = !on;
  }

  setPlaying(playing, atEnd) {
    this.root.classList.toggle('playing', playing);
    this.root.classList.toggle('at-end', !playing && atEnd);
    this.btn.setAttribute('aria-label', playing ? 'Pause' : atEnd ? 'Play the hour again' : 'Play the next hour');
  }

  bindScrub() {
    const tr = this.track;
    const timeAt = (x) => {
      const r = tr.getBoundingClientRect();
      return this.t0 + clamp((x - r.left - 9) / (r.width - 18), 0, 1) * (this.t1 - this.t0);
    };
    let dragging = false;
    tr.addEventListener('pointerdown', (e) => {
      if (this.realtime) return;
      dragging = true;
      tr.setPointerCapture(e.pointerId);
      tr.classList.add('scrubbing');
      this.onSeek(timeAt(e.clientX), { scrub: true });     // jump on press, not on release
    });
    tr.addEventListener('pointermove', (e) => { if (dragging) this.onSeek(timeAt(e.clientX), { scrub: true }); });
    const end = () => { if (!dragging) return; dragging = false; tr.classList.remove('scrubbing'); this.onSeek(null, { end: true }); };
    tr.addEventListener('pointerup', end);
    tr.addEventListener('pointercancel', end);
    tr.addEventListener('keydown', (e) => {
      if (this.realtime) return;
      const now = +tr.getAttribute('aria-valuenow');
      const step = e.shiftKey ? 300 : 60;
      const to = { ArrowRight: now + step, ArrowLeft: now - step, Home: this.t0, End: this.t1 }[e.key];
      if (to == null) return;
      e.preventDefault();
      this.onSeek(clamp(to, this.t0, this.t1), { scrub: true });
    });
  }
}
