// The clock. Play the next hour the feed predicted, or grab the playhead and scrub it 1:1.
import { hm, hms } from './fmt.js';
import { clamp } from './anim.js';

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
        <div class="rail"><div class="band"></div><div class="fill"></div></div>
        <div class="marks"></div>
        <div class="head"></div>
        <div class="axis"></div>
      </div>
      <p class="time-reason" hidden>Live clock: play and scrubbing are off.</p>`;
    this.btn = root.querySelector('.play');
    this.clockT = root.querySelector('.clock-t');
    this.clockRel = root.querySelector('.clock-rel');
    this.track = root.querySelector('.track');
    this.fill = root.querySelector('.fill');
    this.band = root.querySelector('.band');
    this.head = root.querySelector('.head');
    this.marksEl = root.querySelector('.marks');
    this.axis = root.querySelector('.axis');
    this.btn.addEventListener('click', () => this.onToggle());
    this.bindScrub();
  }

  setRange(t0, t1, marks, benchSeconds = 1200) {
    const step = this.track.clientWidth < 220 ? 1200 : 600;
    this.t0 = t0; this.t1 = t1; this.benchSeconds = benchSeconds;
    this.track.setAttribute('aria-valuemin', t0);
    this.track.setAttribute('aria-valuemax', t1);
    const pct = (t) => `${(((t - t0) / (t1 - t0)) * 100).toFixed(3)}%`;
    this.band.style.width = pct(Math.min(t1, t0 + benchSeconds));
    this.band.title = 'Connecting departures in the next 20 minutes';
    this.marksEl.replaceChildren();
    this.marks = marks.map((m) => {
      const d = document.createElement('button');
      d.type = 'button';
      d.className = 'mark';
      d.style.left = pct(m.t);
      d.setAttribute('aria-label', m.label);
      d.addEventListener('click', (e) => { e.stopPropagation(); m.onPick?.(); });
      this.marksEl.appendChild(d);
      return { el: d, t: m.t, fired: null };
    });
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

  setTime(t, live = true) {
    if (this.t0 == null) { this.clockT.textContent = hm(t); this.clockRel.textContent = 'at capture'; return; }
    const p = clamp((t - this.t0) / (this.t1 - this.t0), 0, 1);
    this.band.style.left = `${(p * 100).toFixed(3)}%`;
    this.band.style.width = `${((Math.min(this.t1, t + this.benchSeconds) - Math.max(this.t0, t)) / (this.t1 - this.t0) * 100).toFixed(3)}%`;
    this.fill.style.transform = `scaleX(${p.toFixed(4)})`;
    this.head.style.left = `calc(9px + ${(p * 100).toFixed(3)}% - ${(p * 18).toFixed(2)}px)`;   // the knob stays inside the track
    const label = this.realtime ? hms(t) : hm(t);
    if (label !== this.lastLabel) {
      this.clockT.textContent = label;
      const m = Math.round((t - this.t0) / 60);
      this.clockRel.textContent = this.realtime ? 'Boston now' : m <= 0 ? 'at capture' : `+${m} min`;
      this.track.setAttribute('aria-valuenow', Math.round(t));
      this.track.setAttribute('aria-valuetext', label);
      this.lastLabel = label;
    }
    for (const m of this.marks ?? []) {
      const fired = live && t >= m.t;
      if (fired !== m.fired) { m.el.classList.toggle('fired', fired); m.fired = fired; }
    }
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
      if (this.realtime || e.target.closest('.mark')) return;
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
