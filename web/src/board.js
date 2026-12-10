// The board: what the recorded feed predicts riders will miss, the next chance on each, and, once the moment has
// passed, what actually happened. Each row opens to the proof (timetable, prediction, outcome) and, for a
// dispatcher, a what-if: hold the connecting train and let Relate recount.
import { hm, hms, mss } from './fmt.js';
import { lineOf, pillHTML as pill } from './map.js';
import { nextTwenty, closeCall, CLOSE_CALL, timeBasis, outcomeSummary } from './presentation.js';
import { decisionGroups, decisionKey } from './decisions.js';
import { compactMatchedPathHTML } from './matched-path.js';

const esc = (s) => String(s ?? '').replace(/[\u2013\u2014]/g, ', ').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const disputeHTML = (d) => `<b>Disputed.</b> ${[
  d?.oa != null && d?.fa != null && Math.abs(d.oa - d.fa) > 120
    ? `Deciding arrival: observed ${hms(d.oa)}, feed final ${hms(d.fa)}.` : '',
  d?.od != null && d?.fd != null && Math.abs(d.od - d.fd) > 120
    ? `Deciding departure: observed ${hms(d.od)}, feed final ${hms(d.fd)}.` : '',
  d?.origin ? "Observed departures at a train's first stop are especially unreliable." : '',
].filter(Boolean).join(' ')}`;
const ARROW = '<svg class="arrow" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6h7M6.5 3l3 3-3 3"/></svg>';
export const BENCH = 1200;                       // the benchmark's headline horizon, by connecting-train departure
export const key = (m) => `${m.ta}|${m.tb}`;
// Retrospective board policy precision: eval/POLICY.md, 0.755 overall.
const ACCURACY = { soon: "on the recorded weekday, the board's own rule: about 8 in 10 warnings this close came true", later: 'Outside the evaluated 20-minute window' };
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
    this.paths = new Map();
    this.decisions = new Map();
    this.resize = new ResizeObserver(([entry]) => {
      const width = Math.floor(entry.contentRect.width);
      if (width === this.width) return;
      this.width = width;
      if (this.open && this.byKey?.has(this.open)) this.expand(this.open, false);
    });
    this.resize.observe(list);
    this.scroller.addEventListener('wheel', () => { this.userScrolled = performance.now(); }, { passive: true });
    this.scroller.addEventListener('touchmove', () => { this.userScrolled = performance.now(); }, { passive: true });
    list.addEventListener('click', (e) => {
      const view = e.target.closest('[data-view]');
      if (view) { this.queueView = view.dataset.view === 'queue'; this.sig = ''; this.render(this.state); return; }
      const entry = e.target.closest('[data-open]');
      if (entry) {
        const m = this.byKey.get(entry.dataset.open);
        this.queueView = false; this.open = null; this.openFor(m); return;
      }
      const hold = e.target.closest('[data-hold]');
      if (hold) { this.runHold(hold); return; }
      const b = e.target.closest('.row-main');
      if (b) this.toggle(b.closest('.row').dataset.key);
    });
    list.addEventListener('change', (e) => {
      if (!e.target.matches('[data-line]')) return;
      this.queueLine = e.target.value; this.sig = ''; this.render(this.state);
    });
    list.addEventListener('pointerover' , (e) => { const r = e.target.closest('.row'); this.hooks.hover(r ? this.byKey.get(r.dataset.key) : null); });
    list.addEventListener('pointerleave', () => this.hooks.hover(null));
  }

  // state: {t, mode: 'live'|'sched', upcoming: rows, happened: rows (with .outcome)}
  render(state) {
    this.state = state;
    const { t, mode, upcoming, happened } = state;
    const now = mode === 'now';
    const soon = nextTwenty(upcoming, t), later = upcoming.filter((m) => m.rd > t + BENCH);
    this.byKey = new Map([...upcoming, ...(state.lost ?? []), ...happened].map((m) => [key(m), m]));
    // Seeking to a warning can cross a snapshot that has not loaded yet.
    // Keep the selected forecast available while the worker catches up.
    const selected = this.open && !this.byKey.has(this.open) && this.selected ? [this.selected] : [];
    for (const m of selected) this.byKey.set(key(m), m);
    const sig = `${mode}|${state.noTrains}|${upcoming.map((m) => `${key(m)}:${m.ra}:${m.rd}:${m.next?.dep}:${m.snap}:${m.liveAt}`)}|${(state.lost ?? []).map(key)}|${happened.map((m) => `${key(m)}:${m.outcome}`)}|${soon.map(key)}|${later.map(key)}|${Math.floor(t / 30)}`;
    if (sig === this.sig) return;
    this.sig = sig;
    const section = (title, note, rows, kind) => rows.length
      ? `<li class="divider">${title}${note ? ` <span>${note}</span>` : ''}</li>${rows.map((m) => this.row(m, kind)).join('')}` : '';
    const noService = state.noTrains ? '<li class="empty">No trains running in Boston right now. No trains are predicted in the next hour. Checking again every 30 seconds.</li>' : '';
    const contents = (mode === 'sched'
        ? `<li class="divider">On the timetable <span>Every one of these connections works on paper, by definition: the query only keeps transfers the timetable allows.</span></li>${upcoming.map((m) => this.row(m, 'sched')).join('')}`
        : section('Next 20 minutes', now ? 'Current predictions; outcomes not known yet' : ACCURACY.soon, soon, 'soon')
          + section(now ? 'Later' : 'Later in this forecast', now ? '' : ACCURACY.later, later, 'later')
          + section('Selected forecast', 'The forecast you opened', selected, 'past')
          + section('Already lost', 'The connecting train has already left.', state.lost ?? [], 'lost')
          + section(now ? 'Passed while you watched' : `Already happened <b>${happened.length}</b>`, now ? 'Outcomes are not known yet' : happened.length ? outcomeSummary(happened) : '', [...happened].reverse(), 'past'));
    const controls = mode === 'sched' ? '' : `<li class="queue-tools" aria-label="Missed view">
      <button type="button" data-view="warnings" aria-pressed="${!this.queueView}">Warnings</button>
      <button type="button" data-view="queue" aria-pressed="${!!this.queueView}">Holds to decide</button></li>`;
    if (this.queueView && mode !== 'sched') {
      const groups = decisionGroups(upcoming, t, this.queueLine);
      this.list.innerHTML = controls + this.queueHTML(groups, upcoming);
      this.loadDecisions(groups);
      return;
    }
    this.list.innerHTML = controls + noService + (contents || (state.noTrains ? '' : '<li class="empty">No missed connections predicted right now.</li>'));
    if (this.open && this.byKey.has(this.open)) this.expand(this.open, performance.now() - (this.pinned ?? 0) < 2500);
    else if (this.open) { this.open = null; this.hooks.select(null); }
  }

  queueHTML(groups, rows) {
    const lines = [...new Set(nextTwenty(rows, this.state.t).flatMap((m) => [m.feeder, m.connect]))].sort();
    return `<li class="queue-filter"><label>Filter by line <select data-line><option value="">All lines</option>${lines.map((l) => `<option value="${esc(l)}" ${this.queueLine === l ? 'selected' : ''}>${esc(lineOf(l).short)}</option>`).join('')}</select></label>
      <p>Next 20 minutes. Modelled connections only. Open a warning to test the hold.</p></li>`
      + (groups.length ? groups.map((g) => {
        const m = g.warning, result = this.decisions.get(decisionKey(m));
        return `<li class="decision"><button type="button" class="decision-title" data-open="${key(m)}">${pill(m.connect)} to ${esc(m.connect_to)} at ${esc(m.dest)}<br>Decide by ${hms(g.deadline)}</button>
          <p>Short for ${g.warnings.length} connection${g.warnings.length === 1 ? '' : 's'}:</p>
          <ul>${g.warnings.map((w) => `<li><button type="button" data-open="${key(w)}">${esc(lineOf(w.feeder).short)} from ${esc(w.at)}, ${mss(w.short_by)} short</button></li>`).join('')}</ul>
          ${Array.isArray(result) ? `<table><caption>Fixed cohort, feeder arrivals in the hour after ${hm(result[0].at)}</caption><thead><tr><th>Hold</th><th>Saves</th><th>Breaks</th></tr></thead><tbody>${result.map((r, i) => `<tr><th>${['30 s', '1 min', '2 min'][i]}</th><td>${r.saved.length} of ${r.cohort}</td><td>${r.broken.length} of ${r.cohort}</td></tr>`).join('')}</tbody></table>` : `<p role="status">${result === 'unavailable' ? 'This forecast is no longer available. Open a current warning.' : 'Calculating holds in the background...'}</p>`}</li>`;
      }).join('') : '<li class="empty">No holds to decide for this line in the next 20 minutes.</li>');
  }

  async loadDecisions(groups) {
    if (this.deciding) return;
    this.deciding = true;
    try { for (const { warning: m } of groups) {
      if (!this.queueView) return;
      if (!decisionGroups(this.state.upcoming, this.state.t, this.queueLine)
        .some((g) => decisionKey(g.warning) === decisionKey(m))) continue;
      const id = decisionKey(m);
      if (this.decisions.has(id)) continue;
      this.decisions.set(id, 'pending');
      try {
        const results = [];
        for (const seconds of [30, 60, 120]) results.push(await this.hooks.hold(m, seconds, true));
        this.decisions.set(id, results);
      } catch { this.decisions.set(id, 'unavailable'); }
      if (this.queueView) { this.sig = ''; this.render(this.state); }
    } } finally {
      this.deciding = false;
      const current = decisionGroups(this.state.upcoming, this.state.t, this.queueLine);
      if (this.queueView && current.some((g) => !this.decisions.has(decisionKey(g.warning)))) {
        queueMicrotask(() => this.loadDecisions(current));
      }
    }
  }

  row(m, kind) {
    const t = this.state.t;
    let a, b, cls = kind;
    if (kind === 'sched') { a = 'Makes it'; b = `${mss(m.sd - m.sa - m.walk)} spare`; cls = 'ok'; }
    else if (kind === 'past') {
      a = { 'came true': 'Came true', 'false alarm': 'False alarm', disputed: 'Disputed', pending: 'Pending', 'not known yet': 'Not known yet' }[m.outcome] ?? 'Unknown';
      cls = { 'came true': 'missed', 'false alarm': 'falsealarm', disputed: 'disputed', pending: 'pending' }[m.outcome] ?? 'unknown';
      b = hm(m.ra);
    } else if (kind === 'lost') { a = 'Already left'; b = hm(m.rd);
    } else {
      const s = m.rd - t;
      a = s < 60 ? 'Now' : `in ${Math.ceil(s / 60)} min`; b = hm(m.rd);
    }
    const x = extra(m);
    const short = (ts) => hm(ts).replace(/ (AM|PM)$/, '');
    const detail = kind === 'sched' ? `the ${short(m.sd)} to ${esc(m.connect_to)} · ${mss(m.walk)} walk` : `the ${short(m.sd)} to ${esc(m.connect_to)} · ${mss(m.short_by)} short`;
    const next = kind === 'sched' ? '' : m.next
      ? `<span class="r3"><span class="cost${x >= 900 ? ' big' : ''}">+${Math.round(x / 60)} min</span> next on this line to the same destination: ${esc(nextName(m))} ${short(m.next.dep)}${m.next.at && m.next.at !== m.dest ? ` at ${esc(m.next.at)}` : ''}</span>`
      : `<span class="r3 dim">${this.state.mode === 'now' ? 'no later train on this line to the same destination in the current predictions' : 'no later train on this line to the same destination in this recording'}</span>`;
    return `<li class="row" data-key="${key(m)}" data-state="${cls}">
      <button class="row-main" type="button" aria-expanded="${this.open === key(m)}">
        <span class="r1">${pill(m.feeder)}${ARROW}${pill(m.connect)}<span class="stn">${esc(m.at)}</span></span>
        <span class="st-a">${a}</span>
        <span class="r2">${detail}</span>
        <span class="st-b">${b}</span>
        ${next}
        ${m.predicted === false ? '<span class="row-note">Connecting departure: timetable, no prediction yet</span>' : ''}
        ${m.next && !m.next.live ? '<span class="row-note">Next chance: timetable, no prediction yet</span>' : ''}
        ${closeCall(m) && kind !== 'sched' ? `<span class="row-note">${CLOSE_CALL}</span>` : ''}
      </button>
      <div class="row-more" ${this.open === key(m) ? '' : 'hidden'}></div>
    </li>`;
  }

  toggle(k) {
    const open = this.open !== k;
    this.selected = open ? this.byKey.get(k) : null;
    this.open = open ? k : null;
    this.sig = '';
    this.pinned = open ? performance.now() : 0;      // keep it in view while the clock jumps to its moment
    this.render(this.state);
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
    this.showPath(this.byKey.get(k), more.querySelector('.matched-body'));
    if (scroll) this.scroller.scrollBy({ top: li.getBoundingClientRect().top - this.scroller.getBoundingClientRect().top - 12,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }

  async showPath(m, host) {
    const id = JSON.stringify([m.ta, m.tb, m.stop_a, m.stop_b, m.seq_a, m.seq_b,
      m.sa, m.sd, m.ra, m.rd, m.snap, m.liveAt]);
    if (!this.paths.has(id)) this.paths.set(id, Promise.resolve().then(() => this.hooks.path(m)));
    try {
      const graph = await this.paths.get(id);
      if (!host.isConnected || this.open !== key(m)) return;
      host.innerHTML = graph ? compactMatchedPathHTML(graph, host.clientWidth) : '<p>This path is no longer in the forecast. Open a current warning.</p>';
      if (graph) this.hooks.matched?.(graph);
    } catch {
      if (host.isConnected) host.innerHTML = '<p>This forecast is no longer available. Open a current warning to see its graph.</p>';
    }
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
    const holdable = m.seq_b != null && this.state.mode !== 'sched' && (this.state.mode !== 'now' || m.rd > this.state.t);
    const walkTo = m.dest !== m.at ? ` to ${esc(m.dest)}` : ' between platforms';
    return `
      <p class="story">The feed predicted the ${esc(feeder.short)} train (to ${esc(m.feeder_to)}) reaching ${esc(m.at)} at ${hms(m.ra)},
        ${mss(Math.abs(m.ra - m.sa))} ${m.ra >= m.sa ? 'behind' : 'ahead of'} the timetable. After the ${mss(m.walk)} walk${walkTo}, the
        ${esc(m.connect_to && m.connect_to !== connect.short ? `${connect.short} to ${m.connect_to}` : connect.short)} train has left ${mss(m.short_by)} earlier.
        ${m.next ? `Next on this line to the same destination: the ${esc(nextName(m))} at ${hm(m.next.dep)}${m.next.at && m.next.at !== m.dest ? ` from ${esc(m.next.at)} (${mss(m.next.walk)} walk)` : ''} (${timeBasis(m.next.live)}), <b>${Math.round(extra(m) / 60)} more minutes</b>.` : this.state.mode === 'now' ? 'No later train on this line to the same destination in the current predictions.' : 'No later train on this line to the same destination in this recording.'}
        ${m.predicted === false ? 'Connecting departure: timetable, no prediction yet.' : ''}
        ${this.state.mode === 'now' ? 'The outcome is not known yet.' : ''}
        ${m.outcome === 'disputed' ? disputeHTML(m.dispute) : ''}
        ${m.outcome === 'pending' ? `The outcome is known at ${hm(m.resolveAt)}, once both trains have run.`
          : m.outcome === 'came true' ? `<b>It came true</b> (${m.truthSource}).`
          : m.outcome === 'false alarm' ? `<b>It did not happen: a false alarm</b>; riders made it with ${mss(m.final.margin)} to spare${m.final.at === m.at && m.final.dest === m.dest ? '' : m.final.at === m.final.dest ? ` by changing at ${esc(m.final.at)} instead` : ` by walking from ${esc(m.final.at)} to ${esc(m.final.dest)}`} (${m.truthSource}).` : ''}</p>
      ${holdable ? `<div class="hold"><p>For a dispatcher: what if the ${esc(connect.short)} train waits at ${esc(m.dest)}? Decide by ${hm(m.rd).replace(/ (AM|PM)$/, '')}.</p>
        ${closeCall(m) ? `<p>${CLOSE_CALL}</p>` : ''}
        <div class="hold-btns">${[30, 60, 120].map((s) => `<button type="button" data-hold="${s}">Hold ${s < 60 ? `${s} s` : `${s / 60} min`}</button>`).join('')}</div>
        <p class="hold-out" aria-live="polite"></p></div>` : ''}
      <section class="matched"><h3>What Relate matched</h3>
        <div class="matched-body" aria-live="polite"><p>Reading the matched path from Relate...</p></div>
      </section>
      <div class="proof" style="--plot:${W}px">
        ${lanes.map(([name, p, ok]) => `<div class="lane"><span class="ln">${name}</span>${lane(p, ok)}${res(p, ok)}</div>`).join('')}
        <div class="lane axis-row"><span class="ln"></span><div class="mini-axis" style="width:${W}px">${ticks.map((t) => `<span style="left:${x(t)}px">${hm(t).replace(/ (AM|PM)$/, '')}</span>`).join('')}</div><span class="res"></span></div>
        <p class="key"><i class="k-dot" style="background:${feeder.color}"></i>${esc(feeder.short)} arrives
          <i class="k-bar"></i>walk <i class="k-tick" style="background:${connect.color}"></i>${esc(connect.short)} leaves</p>
      </div>
      <details class="cypher"><summary>The query for this graph</summary><pre>${esc(this.hooks.pathQuery?.() ?? '')}</pre></details>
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
    out.innerHTML = `In the ${hm(r.at)} forecast, holding it ${secs < 60 ? `${secs} s` : `${secs / 60} min`} saves <b>${saved} of ${r.cohort}</b> modelled connections; `
      + (broken ? `<b>${broken} of those ${r.cohort}</b> becomes infeasible (${esc(where)}).` : `none of those ${r.cohort} becomes infeasible.`)
      + ` <span class="dim">Fixed cohort: feeder arrivals from ${hm(r.at)} to ${hm(r.at + 3600)}. ${r.before} to ${r.after} infeasible, ${r.ms} ms in Relate.</span>`
      + ` <span class="dim">Connection-timing scenario: only this train's times change; ridership and other operations are not modelled.</span>`
      + (m.outcome === 'false alarm' ? ' <span class="dim">(In the end this connection was made anyway: the warning was a false alarm.)</span>' : '');
  }

  follow(t) {
    if (performance.now() - this.userScrolled < 4000) return;
    const first = this.list.querySelector('.row[data-state="soon"], .row[data-state="later"]');
    if (first) first.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}
