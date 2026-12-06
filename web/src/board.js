// The departure board: every connection the live feed says will be missed, in the order they
// happen. Each row opens to show the proof: timetable vs live, to the second.
import { hm, hms, mss, mins } from './fmt.js';
import { lineOf, pillHTML as pill } from './map.js';
import { CASCADE } from './engine.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ARROW = '<svg class="arrow" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6h7M6.5 3l3 3-3 3"/></svg>';
const BENCH = 1200;   // the benchmark's headline range: 3-20 minutes ahead (eval/RESULTS.md)

export class Board {
  constructor(list, hooks) {
    this.list = list;
    this.scroller = list.closest('.pane') ?? list;
    this.hooks = hooks;
    this.mode = 'live';
    this.userScrolled = 0;
    this.scroller.addEventListener('wheel', () => { this.userScrolled = performance.now(); }, { passive: true });
    this.scroller.addEventListener('touchmove', () => { this.userScrolled = performance.now(); }, { passive: true });
  }

  set(missed, { t0 }) {
    this.missed = missed;
    this.t0 = t0;
    let html = '', later = false;
    html += `<li class="divider">Next 20 minutes</li>`;
    missed.forEach((m, i) => {
      if (!later && m.fireAt - t0 > BENCH) {
        later = true;
        html += `<li class="divider">Later this hour <span>Less certain this far ahead: on held-out data, F1 is 0.83 for 3 to 20 minutes and 0.70 for 20 to 30.</span></li>`;
      }
      html += `<li class="row" data-i="${i}">
        <button class="row-main" type="button" aria-expanded="false">
          <span class="r1">${pill(m.feeder)}${ARROW}${pill(m.connect)}<span class="stn">${esc(m.at)}</span></span>
          <span class="st-a"></span>
          <span class="r2"></span>
          <span class="st-b"></span>
        </button>
        <div class="row-more" hidden></div>
      </li>`;
    });
    this.list.innerHTML = html;
    this.now = document.createElement('li');
    this.now.className = 'now';
    this.rows = [...this.list.querySelectorAll('.row')].map((li, i) => {
      const m = missed[i];
      const btn = li.querySelector('.row-main');
      btn.addEventListener('pointerenter', () => this.hooks.hover(m));
      btn.addEventListener('pointerleave', () => this.hooks.hover(null));
      btn.addEventListener('focus', () => this.hooks.hover(m));
      btn.addEventListener('blur', () => this.hooks.hover(null));
      btn.addEventListener('click', () => this.toggle(i));
      return { li, btn, m, a: li.querySelector('.st-a'), b: li.querySelector('.st-b'), r2: li.querySelector('.r2'), more: li.querySelector('.row-more'), state: '' };
    });
    this.paint(true);
  }

  setMode(mode) { this.mode = mode; this.paint(true); }

  setTime(t) {
    this.t = t;
    this.paint(false);
  }

  paint(force) {
    if (!this.rows) return;
    const t = this.t ?? this.t0, live = this.mode === 'live';
    let nowBefore = null;
    for (const r of this.rows) {
      const m = r.m;
      let state, a, b, r2;
      if (!live) {
        state = 'ok'; a = 'Makes it'; b = `${mss(m.spare)} spare`;
        r2 = `${mss(m.spare)} to spare after a ${mss(m.walk)} walk`;
      } else if (t < m.fireAt) {
        state = 'soon';
        const s = m.fireAt - t;
        a = s < 60 ? 'Now' : `in ${Math.ceil(s / 60)} min`; b = hm(m.fireAt);
        r2 = this.liveLine(m);
        nowBefore ??= r.li;
      } else {
        state = 'missed'; a = 'Missed'; b = hm(m.fireAt);
        r2 = this.liveLine(m);
      }
      const flip = !force && r.state === 'soon' && state === 'missed';
      if (force || state !== r.state) {
        r.li.dataset.state = state;
        if (flip) { r.li.classList.remove('flip'); void r.li.offsetWidth; r.li.classList.add('flip'); }
      }
      if (a !== r.aText) { r.a.textContent = a; r.aText = a; }
      if (b !== r.bText) { r.b.textContent = b; r.bText = b; }
      if (r2 !== r.r2Text) { r.r2.textContent = r2; r.r2Text = r2; }
      r.state = state;
    }
    // the "now" line sits before the first connection that has not been missed yet
    if (live && t > this.t0 + 1) {
      const label = `Now · ${hm(t)}`;
      if (this.now.textContent !== label) this.now.textContent = label;
      let anchor = nowBefore;                                   // a group heading belongs to the rows after it
      const prev = anchor?.previousElementSibling;
      if (prev && prev !== this.now && prev.classList.contains('divider')) anchor = prev;
      const placed = anchor ? this.now.nextElementSibling === anchor : this.now.parentNode === this.list && !this.now.nextElementSibling;
      if (!placed) {
        if (anchor) this.list.insertBefore(this.now, anchor); else this.list.appendChild(this.now);
        this.follow();
      }
    } else if (this.now.parentNode) this.now.remove();
  }

  liveLine(m) {
    if (m.late >= 90) return `${lineOf(m.feeder).short} ${mins(m.late)} late · misses ${lineOf(m.connect).short} by ${mss(m.short_by)}`;
    return `${lineOf(m.connect).short} leaves ${mss(Math.max(0, m.early))} early · missed by ${mss(m.short_by)}`;
  }

  // keep the "now" line in view while playing, unless the person is scrolling the list themselves
  follow() {
    if (!this.autoFollow || performance.now() - this.userScrolled < 4000 || !this.now.parentNode) return;
    const box = this.scroller.getBoundingClientRect(), r = this.now.getBoundingClientRect();
    if (r.top < box.top + 40 || r.bottom > box.bottom - 40) {
      this.scroller.scrollTo({ top: this.scroller.scrollTop + (r.top - box.top) - box.height * 0.35, behavior: 'smooth' });
    }
  }

  toggle(i, { scroll = false } = {}) {
    const r = this.rows[i];
    const open = r.more.hidden;
    for (const o of this.rows) if (o !== r && !o.more.hidden) { o.more.hidden = true; o.btn.setAttribute('aria-expanded', 'false'); o.li.classList.remove('open'); }
    r.more.hidden = !open;
    r.btn.setAttribute('aria-expanded', String(open));
    r.li.classList.toggle('open', open);
    if (open) {
      r.more.innerHTML = this.proof(r.m, r.more.clientWidth || r.li.clientWidth - 24);
      if (scroll) r.li.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    this.hooks.select(open ? r.m : null);
  }

  openFor(m) {
    const i = this.missed.indexOf(m);
    if (i >= 0 && this.rows[i].more.hidden) this.toggle(i, { scroll: true });
    else if (i >= 0) this.rows[i].li.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  proof(m, width) {
    // container width includes 20px of padding; the lane is 64 label + 2 x 8 gaps + ~76 result
    const W = Math.max(140, Math.floor(width - 20 - 64 - 16 - 76));
    const feeder = lineOf(m.feeder), connect = lineOf(m.connect);
    const sch = { a: m.schArr, dep: m.schDep }, live = { a: m.ra, dep: m.rd };
    const lo = Math.min(sch.a, live.a, sch.dep, live.dep) - 40;
    const hi = Math.max(sch.a + m.walk, live.a + m.walk, sch.dep, live.dep) + 40;
    const x = (t) => (((t - lo) / (hi - lo)) * (W - 12) + 6).toFixed(1);
    const lane = (p, ok) => `<svg class="lane-g" width="${W}" height="26" viewBox="0 0 ${W} 26" aria-hidden="true">
        <line class="base" x1="0" x2="${W}" y1="13" y2="13"/>
        ${ok ? `<rect class="gap ok" x="${x(p.a + m.walk)}" y="12" width="${Math.max(0, x(p.dep) - x(p.a + m.walk)).toFixed(1)}" height="2"/>`
             : `<rect class="gap bad" x="${x(p.dep)}" y="11.5" width="${Math.max(0, x(p.a + m.walk) - x(p.dep)).toFixed(1)}" height="3"/>`}
        <rect class="walkbar" x="${x(p.a)}" y="10" width="${Math.max(2, x(p.a + m.walk) - x(p.a)).toFixed(1)}" height="6" rx="3"/>
        <circle cx="${x(p.a)}" cy="13" r="4.6" fill="${feeder.color}" class="arr"/>
        <line class="dep" x1="${x(p.dep)}" x2="${x(p.dep)}" y1="3" y2="23" stroke="${connect.color}"/>
      </svg>`;
    const ticks = [];
    for (let t = Math.ceil(lo / 300) * 300; t <= hi; t += 300) ticks.push(t);
    const axis = ticks.map((t) => `<span style="left:${x(t)}px">${hm(t).replace(/ (AM|PM)$/, '')}</span>`).join('');
    const walkTo = m.dest !== m.at ? ` to ${esc(m.dest)}` : ' between platforms';
    const left = m.rd <= m.ra ? `That ${connect.short} train left at ${hms(m.rd)}, before you even arrived.`
                              : `That ${connect.short} train leaves at ${hms(m.rd)}, while you are still walking.`;
    return `
      <div class="proof" style="--plot:${W}px">
        <div class="lane"><span class="ln">Timetable</span>${lane(sch, true)}<span class="res ok">${mss(m.spare)} spare</span></div>
        <div class="lane"><span class="ln">Live feed</span>${lane(live, false)}<span class="res bad">${mss(m.short_by)} late</span></div>
        <div class="lane axis-row"><span class="ln"></span><div class="mini-axis" style="width:${W}px">${axis}</div><span class="res"></span></div>
        <p class="key"><i class="k-dot" style="background:${feeder.color}"></i>${esc(feeder.short)} arrives
          <i class="k-bar"></i>walk <i class="k-tick" style="background:${connect.color}"></i>${esc(connect.short)} departs</p>
      </div>
      <p class="story">The ${esc(feeder.short)} train reaches ${esc(m.at)} at ${hms(m.ra)}, ${mss(m.late)} behind the timetable.
        After the ${mss(m.walk)} walk${walkTo} you reach the ${esc(connect.short)} platform at ${hms(m.ra + m.walk)}. ${left}</p>
      <details class="cypher"><summary>The Cypher query that found it</summary><pre>${esc(CASCADE)}</pre></details>`;
  }
}
