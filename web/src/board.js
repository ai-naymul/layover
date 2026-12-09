// The board: what the recorded feed predicts riders will miss, the next chance on each, and, once the moment has
// passed, what actually happened. Each row opens to the proof (timetable, prediction, outcome) and, for a
// dispatcher, a what-if: hold the connecting train and let Relate recount.
import { hm, hms, mss } from './fmt.js';
import { lineOf, pillHTML as pill } from './map.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ARROW = '<svg class="arrow" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6h7M6.5 3l3 3-3 3"/></svg>';
export const BENCH = 1200;                       // the benchmark's headline horizon, by connecting-train departure
export const key = (m) => `${m.ta}|${m.tb}`;
// what the accuracy test found for warnings this far ahead (eval/RESULTS.md, Saturday test half): precision in plain words
const ACCURACY = { soon: 'in the accuracy test, about 4 in 5 warnings this close came true', later: 'less reliable this far ahead: about 3 in 4 came true at 20 to 30 minutes, just over half at 45 to 60' };
const extra = (m) => (m.next ? m.next.dep - m.rd : null);
// 'Red to Ashmont', but just 'New Bedford' when the line is named for where it goes
const nextName = (m) => { const l = lineOf(m.connect).short, to = m.next?.to; return to && to !== l ? `${l} to ${to}` : l; };

export class Board {
  constructor(list, hooks) {
    this.list = list;
    this.scroller = list.closest('.pane') ?? list;
    this.hooks = hooks;
    this.open = null;
    this.sig = '';
    this.userScrolled = 0;
    this.scroller.addEventListener('wheel', () => { this.userScrolled = performance.now(); }, { passive: true });
    this.scroller.addEventListener('touchmove', () => { this.userScrolled = performance.now(); }, { passive: true });
    list.addEventListener('click', (e) => {
      const hold = e.target.closest('[data-hold]');
      if (hold) { this.runHold(hold); return; }
      const b = e.target.closest('.row-main');
      if (b) this.toggle(b.closest('.row').dataset.key);
    });
    list.addEventListener('pointerover', (e) => { const r = e.target.closest('.row'); this.hooks.hover(r ? this.byKey.get(r.dataset.key) : null); });
    list.addEventListener('pointerleave', () => this.hooks.hover(null));
  }

  // state: {t, mode: 'live'|'sched', upcoming: rows, happened: rows (with .outcome)}
  render(state) {
    this.state = state;
    const { t, mode, upcoming, happened } = state;
    const now = mode === 'now';
    const soon = upcoming.filter((m) => m.rd - t <= BENCH), later = upcoming.filter((m) => m.rd - t > BENCH);
    this.byKey = new Map([...upcoming, ...happened].map((m) => [key(m), m]));
    const sig = `${mode}|${upcoming.map((m) => `${key(m)}:${m.ra}:${m.rd}:${m.next?.dep}`)}|${happened.map(key)}|${soon.map(key)}|${later.map(key)}|${Math.floor(t / 30)}`;
    if (sig === this.sig) return;
    this.sig = sig;
    const section = (title, note, rows, kind) => rows.length
      ? `<li class="divider">${title}${note ? ` <span>${note}</span>` : ''}</li>${rows.map((m) => this.row(m, kind)).join('')}` : '';
    const right = happened.filter((m) => m.outcome === 'came true').length, wrong = happened.filter((m) => m.outcome === 'false alarm').length;
    const pending = happened.filter((m) => m.outcome === 'pending').length, unknown = happened.length - right - wrong - pending;
    this.list.innerHTML =
      (mode === 'sched'
        ? `<li class="divider">On the timetable <span>Every one of these connections works on paper, by definition: the query only keeps transfers the timetable allows.</span></li>${upcoming.map((m) => this.row(m, 'sched')).join('')}`
        : section('Next 20 minutes', now ? 'Current predictions; outcomes not known yet' : ACCURACY.soon, soon, 'soon')
          + section(now ? 'Later' : 'Later in the recording', now ? '' : ACCURACY.later, later, 'later')
          + section(now ? 'Passed while you watched' : `Already happened <b>${happened.length}</b>`, now ? 'Outcomes are not known yet' : happened.length ? `${right} came true, ${wrong} false alarm${wrong === 1 ? '' : 's'}${pending ? `, ${pending} still to be decided` : ''}${unknown ? `, ${unknown} unknown` : ''}` : '', [...happened].reverse(), 'past'))
      || `<li class="empty">${state.noTrains ? 'No trains are running in the current MBTA predictions. Checking again every 30 seconds.' : 'No missed connections predicted right now.'}</li>`;
    if (this.open && this.byKey.has(this.open)) this.expand(this.open, performance.now() - (this.pinned ?? 0) < 2500);
  }

  row(m, kind) {
    const t = this.state.t;
    let a, b, cls = kind;
    if (kind === 'sched') { a = 'Makes it'; b = `${mss(m.sd - m.sa - m.walk)} spare`; cls = 'ok'; }
    else if (kind === 'past') {
      a = { 'came true': 'Came true', 'false alarm': 'False alarm', pending: 'Pending', 'not known yet': 'Not known yet' }[m.outcome] ?? 'Unknown';
      cls = { 'came true': 'missed', 'false alarm': 'falsealarm', pending: 'pending' }[m.outcome] ?? 'unknown';
      b = hm(m.ra);
    } else {
      const s = m.ra - t;
      a = s < 60 ? 'Now' : `in ${Math.ceil(s / 60)} min`; b = hm(m.ra);
    }
    const x = extra(m);
    const short = (ts) => hm(ts).replace(/ (AM|PM)$/, '');
    const detail = kind === 'sched' ? `the ${short(m.sd)} to ${esc(m.connect_to)} · ${mss(m.walk)} walk` : `the ${short(m.sd)} to ${esc(m.connect_to)} · ${mss(m.short_by)} short`;
    const next = kind === 'sched' ? '' : m.next
      ? `<span class="r3"><span class="cost${x >= 900 ? ' big' : ''}">+${Math.round(x / 60)} min</span> next ${esc(nextName(m))} ${short(m.next.dep)}${m.next.at && m.next.at !== m.dest ? ` at ${esc(m.next.at)}` : ''}</span>`
      : `<span class="r3 dim">${this.state.mode === 'now' ? 'no later train to that destination in the current predictions' : 'no later train to that destination in this recording'}</span>`;
    return `<li class="row" data-key="${key(m)}" data-state="${cls}">
      <button class="row-main" type="button" aria-expanded="${this.open === key(m)}">
        <span class="r1">${pill(m.feeder)}${ARROW}${pill(m.connect)}<span class="stn">${esc(m.at)}</span></span>
        <span class="st-a">${a}</span>
        <span class="r2">${detail}</span>
        <span class="st-b">${b}</span>
        ${next}
      </button>
      <div class="row-more" ${this.open === key(m) ? '' : 'hidden'}></div>
    </li>`;
  }

  toggle(k) {
    const open = this.open !== k;
    this.open = open ? k : null;
    this.sig = '';
    this.pinned = open ? performance.now() : 0;      // keep it in view while the clock jumps to its moment
    this.render(this.state);
    if (open) this.expand(k, true);
    this.hooks.select(open ? this.byKey.get(k) : null);
  }

  openFor(m) { if (this.open !== key(m)) this.toggle(key(m)); }

  expand(k, scroll) {
    const li = this.list.querySelector(`.row[data-key="${CSS.escape(k)}"]`);
    if (!li) return;
    const more = li.querySelector('.row-more');
    more.hidden = false;
    li.classList.add('open');
    more.innerHTML = this.proof(this.byKey.get(k), more.clientWidth || li.clientWidth - 24);
    if (scroll) li.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  proof(m, width) {
    const W = Math.max(140, Math.floor(width - 20 - 64 - 16 - 76));
    const feeder = lineOf(m.feeder), connect = lineOf(m.connect);
    const lanes = [['Timetable', { a: m.sa, dep: m.sd, w: m.walk }, 'ok'], ['Predicted', { a: m.ra, dep: m.rd, w: m.walk }, 'bad']];
    const resolved = m.final && m.outcome !== 'pending';
    if (resolved) lanes.push(['Outcome', { a: m.final.a, dep: m.final.d, w: m.final.walk }, m.final.margin >= 0 ? 'ok' : 'bad']);
    const times = lanes.flatMap(([, p]) => [p.a, p.dep, p.a + p.w]);
    const lo = Math.min(...times) - 40, hi = Math.max(...times) + 40;
    const x = (t) => (((t - lo) / (hi - lo)) * (W - 12) + 6).toFixed(1);
    const lane = (p, ok) => `<svg class="lane-g" width="${W}" height="26" viewBox="0 0 ${W} 26" aria-hidden="true">
        <line class="base" x1="0" x2="${W}" y1="13" y2="13"/>
        ${ok === 'ok' ? `<rect class="gap ok" x="${x(p.a + p.w)}" y="12" width="${Math.max(0, x(p.dep) - x(p.a + p.w)).toFixed(1)}" height="2"/>`
             : `<rect class="gap bad" x="${x(p.dep)}" y="11.5" width="${Math.max(0, x(p.a + p.w) - x(p.dep)).toFixed(1)}" height="3"/>`}
        <rect class="walkbar" x="${x(p.a)}" y="10" width="${Math.max(2, x(p.a + p.w) - x(p.a)).toFixed(1)}" height="6" rx="3"/>
        <circle cx="${x(p.a)}" cy="13" r="4.6" fill="${feeder.color}" class="arr"/>
        <line class="dep" x1="${x(p.dep)}" x2="${x(p.dep)}" y1="3" y2="23" stroke="${connect.color}"/>
      </svg>`;
    const res = (p, ok) => { const s = p.dep - (p.a + p.w); return `<span class="res ${s >= 0 ? 'ok' : 'bad'}">${mss(Math.abs(s))} ${s >= 0 ? 'spare' : 'short'}</span>`; };
    const ticks = [];
    for (let t = Math.ceil(lo / 300) * 300; t <= hi; t += 300) {
      const half = hm(t).replace(/ (AM|PM)$/, '').length * 3.5;
      if (+x(t) >= half && +x(t) + half <= W) ticks.push(t);
    }
    const holdable = m.seq_b != null && this.state.mode !== 'sched' && (this.state.mode !== 'now' || m.ra > this.state.t);
    const walkTo = m.dest !== m.at ? ` to ${esc(m.dest)}` : ' between platforms';
    return `
      <div class="proof" style="--plot:${W}px">
        ${lanes.map(([name, p, ok]) => `<div class="lane"><span class="ln">${name}</span>${lane(p, ok)}${res(p, ok)}</div>`).join('')}
        <div class="lane axis-row"><span class="ln"></span><div class="mini-axis" style="width:${W}px">${ticks.map((t) => `<span style="left:${x(t)}px">${hm(t).replace(/ (AM|PM)$/, '')}</span>`).join('')}</div><span class="res"></span></div>
        <p class="key"><i class="k-dot" style="background:${feeder.color}"></i>${esc(feeder.short)} arrives
          <i class="k-bar"></i>walk <i class="k-tick" style="background:${connect.color}"></i>${esc(connect.short)} leaves</p>
      </div>
      <p class="story">The feed predicted the ${esc(feeder.short)} train (to ${esc(m.feeder_to)}) reaching ${esc(m.at)} at ${hms(m.ra)},
        ${mss(Math.abs(m.ra - m.sa))} ${m.ra >= m.sa ? 'behind' : 'ahead of'} the timetable. After the ${mss(m.walk)} walk${walkTo}, the
        ${esc(m.connect_to && m.connect_to !== connect.short ? `${connect.short} to ${m.connect_to}` : connect.short)} train has left ${mss(m.short_by)} earlier.
        ${m.next ? `Next chance: the ${esc(nextName(m))} at ${hm(m.next.dep)}${m.next.at && m.next.at !== m.dest ? ` from ${esc(m.next.at)} (${mss(m.next.walk)} walk)` : ''} (${m.next.live ? 'predicted' : 'timetable'}), <b>${Math.round(extra(m) / 60)} more minutes</b>.` : this.state.mode === 'now' ? 'No later train to that destination in the current predictions.' : 'No later train to that destination in this recording.'}
        ${m.predicted === false ? 'Connecting train on time: no prediction yet.' : ''}
        ${this.state.mode === 'now' ? 'The outcome is not known yet.' : ''}
        ${m.outcome === 'pending' ? `The outcome is known at ${hm(m.resolveAt)}, once both trains have run.`
          : m.outcome === 'came true' ? `<b>It came true</b> (${m.truthSource}).`
          : m.outcome === 'false alarm' ? `<b>It did not happen: a false alarm</b>; riders made it with ${mss(m.final.margin)} to spare${m.final.at === m.at && m.final.dest === m.dest ? '' : m.final.at === m.final.dest ? ` by changing at ${esc(m.final.at)} instead` : ` by walking from ${esc(m.final.at)} to ${esc(m.final.dest)}`} (${m.truthSource}).` : ''}</p>
      ${holdable ? `<div class="hold"><p>For a dispatcher: what if the ${esc(connect.short)} train waits at ${esc(m.dest)}?</p>
        <div class="hold-btns">${[30, 60, 120].map((s) => `<button type="button" data-hold="${s}">Hold ${s < 60 ? `${s} s` : `${s / 60} min`}</button>`).join('')}</div>
        <p class="hold-out" aria-live="polite"></p></div>` : ''}
      <details class="cypher"><summary>The Cypher query that found it</summary><pre>${esc(this.hooks.query?.() ?? '')}</pre></details>`;
  }

  async runHold(btn) {
    const li = btn.closest('.row'), m = this.byKey.get(li.dataset.key), out = li.querySelector('.hold-out');
    out.textContent = 'Relate is recounting…';
    const secs = +btn.dataset.hold;
    let r;
    try { r = await this.hooks.hold(m, secs); }
    catch { out.textContent = 'This forecast is no longer available. Open a current row and try again.'; return; }
    const saved = r.saved.length, broken = r.broken.length;
    const where = [...new Set(r.broken.map((x) => x.at))].join(', ');
    out.innerHTML = `In the ${hm(r.at)} forecast, holding it ${secs < 60 ? `${secs} s` : `${secs / 60} min`} saves <b>${saved}</b> connection${saved === 1 ? '' : 's'}`
      + (broken ? ` and breaks <b>${broken}</b> further along its route (${where}).` : ' and breaks none further along its route.')
      + ` <span class="dim">Over the next hour: ${r.before} to ${r.after} train-to-train connections missed, ${r.ms} ms in Relate.</span>`
      + (m.outcome === 'false alarm' ? ' <span class="dim">(In the end this connection was made anyway: the warning was a false alarm.)</span>' : '');
  }

  follow(t) {
    if (performance.now() - this.userScrolled < 4000) return;
    const first = this.list.querySelector('.row[data-state="soon"], .row[data-state="later"]');
    if (first) first.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}
