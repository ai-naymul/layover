// The board: what the recorded feed predicts riders will miss, the next chance on each, and, once the moment has
// passed, what actually happened. Each row opens to the proof (timetable, prediction, outcome) and, for a
// dispatcher, a what-if: hold the connecting train and let Relate recount.
import { fromHTML, patch, reconcile } from './dom.js';
import { hm, hms, mss } from './fmt.js';
import { lineOf, pillHTML as pill } from './map.js';
import { nextTwenty, closeCall, CLOSE_CALL, timeBasis, outcomeSummary, waitMin } from './presentation.js';
import { decisionGroups, decisionKey } from './decisions.js';
import { compactMatchedPathHTML } from './matched-path.js';
import { risk } from './risk.js';
import CALIBRATION from './calibration.js';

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
const forecastSig = (m) => `${m.snap ?? m.liveAt}|${m.ra}|${m.rd}|${m.short_by}`;
// Retrospective board policy precision: eval/POLICY.md, 0.755 overall.
const ACCURACY = { soon: 'On the recorded weekday about 8 in 10 warnings like these came true; close calls, under a minute short, about half.', later: 'Outside the evaluated 20-minute window' };
// 'Green C to Government Center', but just 'Greenbush' when the line is named for where it goes
const nextLabel = (n) => { const l = lineOf(n.line).short, to = n.to; return to && to !== l ? `${l} to ${to}` : l; };
const secs_ = (s) => (s < 60 ? `${s} s` : mss(s));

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
    this.nodes = new Map();
    this.heights = new Map();
    this.entries = [];
    this.rowResize = new ResizeObserver((entries) => {
      let changed = false;
      for (const e of entries) {
        const id = e.target.dataset.entry;
        const height = e.borderBoxSize?.[0]?.blockSize ?? e.contentRect.height;
        if (height > 0 && Math.abs((this.heights.get(id) ?? 0) - height) > 0.5) {
          this.heights.set(id, height); changed = true;
        }
      }
      if (changed) this.scheduleWindow();
    });
    this.scroller.addEventListener('scroll', () => this.scheduleWindow(), { passive: true });
    this.resize = new ResizeObserver(([entry]) => {
      const width = Math.floor(entry.contentRect.width);
      if (width === this.width) return;
      this.width = width;
      this.heights.clear();
      if (this.open && this.byKey?.has(this.open)) this.expand(this.open, false);
      this.scheduleWindow();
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
    const entries = [], occurrences = new Map();
    const add = (id, html, estimate = 60) => entries.push({ id, html, estimate });
    const rows = (items, kind) => items.forEach((m) => {
      const k = key(m), occurrence = occurrences.get(k) ?? 0;
      occurrences.set(k, occurrence + 1);
      entries.push({ id: occurrence ? `copy:${k}:${occurrence}` : `row:${k}`, m, kind,
        estimate: 100 + (m.predicted === false ? 26 : 0) + (closeCall(m) && kind !== 'sched' ? 26 : 0) });
    });
    const section = (id, title, note, items, kind) => {
      if (!items.length) return;
      add(id, `<li class="divider">${title}${note ? ` <span>${note}</span>` : ''}</li>`, note ? 80 : 42);
      rows(items, kind);
    };
    if (mode !== 'sched') add('controls', `<li class="queue-tools" aria-label="Missed view">
      <button type="button" data-view="warnings" aria-pressed="${!this.queueView}">Warnings</button>
      <button type="button" data-view="queue" aria-pressed="${!!this.queueView}">Holds to decide</button></li>`, 46);
    if (this.queueView && mode !== 'sched') {
      const groups = decisionGroups(upcoming, t, this.queueLine);
      // Queue work is created only while this view is open.
      add('queue', `<li class="queue-content"><ul class="rows">${this.queueHTML(groups, upcoming)}</ul></li>`);
      this.setEntries(entries);
      this.loadDecisions(groups);
      return;
    }
    if (state.noTrains) add('no-service', '<li class="empty">No trains running in Boston right now. No trains are predicted in the next hour. Checking again every 30 seconds.</li>');
    if (mode === 'sched') {
      add('timetable', '<li class="divider">On the timetable <span>Every one of these connections works on paper, by definition: the query only keeps transfers the timetable allows.</span></li>', 100);
      rows(upcoming, 'sched');
    } else {
      section('soon', 'Next 20 minutes', now ? 'Current predictions; outcomes not known yet' : ACCURACY.soon, soon, 'soon');
      section('later', now ? 'Later' : 'Later in this forecast', now ? '' : ACCURACY.later, later, 'later');
      section('selected', 'Selected forecast', 'The forecast you opened', selected, 'past');
      section('lost', 'Already lost', 'The connecting train has already left.', state.lost ?? [], 'lost');
      section('late', 'Trains over 15 minutes late', 'The least reliable predictions; not counted in the headline.', state.late ?? [], 'soon');
      section('past', now ? 'Passed while you watched' : `Already happened <b>${happened.length}</b>`, now ? 'Outcomes are not known yet' : happened.length ? outcomeSummary(happened) : '', [...happened].reverse(), 'past');
    }
    if (!entries.some((e) => e.m) && !state.noTrains && mode !== 'sched') add('empty', '<li class="empty">No missed connections predicted right now.</li>');
    this.setEntries(entries);
    if (this.open && !this.byKey.has(this.open)) { this.open = null; this.hooks.select(null); }
  }

  scheduleWindow() {
    if (this.windowFrame) return;
    this.windowFrame = requestAnimationFrame(() => { this.windowFrame = 0; this.renderWindow(); });
  }

  setEntries(entries) {
    this.entries = entries;
    const keep = new Set(entries.map((e) => e.id));
    for (const [id, item] of this.nodes) if (!keep.has(id)) {
      this.rowResize.unobserve(item.node); this.nodes.delete(id); this.heights.delete(id);
    }
    this.renderWindow();
  }

  renderWindow() {
    if (!this.state || this.scroller.hidden) return;
    // Read the viewport before any writes. Measured border boxes arrive in ResizeObserver,
    // never from a per-row layout read in this loop.
    const scroll = this.scroller.scrollTop;
    const viewport = this.scroller.clientHeight || 700;
    const origin = this.scroller === this.list ? 0 : this.list.offsetTop;
    const top = Math.max(0, scroll - origin), bottom = top + viewport;
    const virtual = this.entries.filter((e) => e.m).length > 60;
    let y = 0;
    const layout = this.entries.map((e) => {
      const height = this.heights.get(e.id) ?? e.estimate;
      const item = { ...e, y, height }; y += height; return item;
    });
    // Follow the first visible keyed row across section changes and height corrections.
    const anchor = this.anchor;
    let adjustment = 0;
    if (anchor && Math.abs(scroll - anchor.scroll) < 1) {
      const at = layout.find((e) => e.id === anchor.id);
      if (at) adjustment = at.y - anchor.y;
    }
    const lo = top + adjustment - 500, hi = bottom + adjustment + 500;
    const nodes = [];
    let gap = 0, gapIndex = 0;
    const spacer = () => {
      if (!gap) return;
      const id = `gap:${gapIndex++}`;
      let item = this.nodes.get(id);
      if (!item) {
        const node = fromHTML('<li class="board-space" aria-hidden="true"></li>');
        this.nodes.set(id, item = { node });
      }
      item.node.style.height = `${gap}px`; nodes.push(item.node); gap = 0;
    };
    for (const e of layout) {
      // All section headers stay in the document. The opened row stays mounted even
      // outside the viewport so async path and hold requests retain their host.
      if (virtual && e.m && (e.y + e.height < lo || e.y > hi) && key(e.m) !== this.open && !this.nodes.get(e.id)?.node.contains(document.activeElement)) { gap += e.height; continue; }
      spacer();
      let item = this.nodes.get(e.id);
      const html = e.m ? this.row(e.m, e.kind) : e.html;
      if (!item) {
        const node = fromHTML(html);
        node.dataset.entry = e.id;
        this.nodes.set(e.id, item = { node, html });
        this.rowResize.observe(node);
      } else if (item.html !== html) {
        const next = fromHTML(html); next.dataset.entry = e.id;
        patch(item.node, next); item.html = html;
      }
      nodes.push(item.node);
    }
    spacer();
    reconcile(this.list, nodes);
    if (adjustment) this.scroller.scrollTop = scroll + adjustment;
    const first = layout.find((e) => e.id === `row:${this.open}` && e.y >= top + adjustment && e.y < bottom + adjustment)
      ?? layout.find((e) => e.m && e.y + e.height > top + adjustment);
    this.anchor = first ? { id: first.id, y: first.y, scroll: this.scroller.scrollTop } : null;
    if (this.open && this.byKey.has(this.open)) this.expand(this.open, false);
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
          ${Array.isArray(result) ? `<table><caption>Connections checked in the hour after ${hm(result[0].at)}</caption><thead><tr><th>Hold</th><th>Become possible</th><th>Break</th></tr></thead><tbody>${result.map((r, i) => `<tr><th>${['30 s', '1 min', '2 min'][i]}</th><td>${r.saved.length} of ${r.cohort}</td><td>${r.broken.length} of ${r.cohort}</td></tr>`).join('')}</tbody></table>` : `<p role="status">${result === 'unavailable' ? 'This forecast is no longer available. Open a current warning.' : 'Calculating holds in the background...'}</p>`}</li>`;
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
        for (const seconds of [30, 60, 120]) {
          if (!this.queueView) { this.decisions.delete(id); return; }
          results.push(await this.hooks.hold(m, seconds, true));
        }
        this.decisions.set(id, results);
      } catch { this.decisions.set(id, 'unavailable'); }
      if (this.queueView) { this.sig = ''; this.render(this.state); }
    } } finally {
      this.deciding = false;
      if (!this.queueView) return;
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
    } else if (kind === 'lost') { a = 'Already left'; b = `left ${hm(m.rd).replace(/ (AM|PM)$/, '')}`;
    } else {
      const s = m.rd - t;
      a = s < 60 ? 'Now' : `in ${Math.ceil(s / 60)} min`; b = `leaves ${hm(m.rd).replace(/ (AM|PM)$/, '')}`;
    }
    const wait = waitMin(m);
    const short = (ts) => hm(ts).replace(/ (AM|PM)$/, '');
    const name = `the ${short(m.sd)} to ${esc(m.connect_to)}`;
    const detail = kind === 'sched' ? `${name} · ${mss(m.walk)} walk` : `misses ${name} by ${mss(m.short_by)}`;
    const next = kind === 'sched' ? '' : m.next
      ? `<span class="r3"><span class="cost${wait >= 15 ? ' big' : ''}">+${wait} min</span> next: ${esc(nextLabel(m.next))} ${short(m.next.dep)}${m.next.at && m.next.at !== m.dest ? ` at ${esc(m.next.at)}` : ''}${m.next.live ? '' : ' (timetable)'}</span>`
      : `<span class="r3 dim">no later train to ${esc(m.connect_to)} in ${this.state.mode === 'now' ? 'the current predictions' : 'this recording'}</span>`;
    return `<li class="row" data-key="${key(m)}" data-state="${cls}">
      <button class="row-main" type="button" aria-expanded="${this.open === key(m)}">
        <span class="r1">${pill(m.feeder)}${ARROW}${pill(m.connect)}<span class="stn">${esc(m.at)}</span></span>
        <span class="st-a">${a}</span>
        <span class="r2">${detail}</span>
        <span class="st-b">${b}</span>
        ${next}
        ${m.predicted === false ? '<span class="row-note">departure from the timetable, no prediction yet</span>' : ''}
        ${closeCall(m) && kind !== 'sched' ? '<span class="row-note close">close call</span>' : ''}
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
    if (open) this.scrollTo(k);
    this.hooks.select(open ? this.byKey.get(k) : null);
    if (open) this.showPath(this.byKey.get(k), this.nodes.get(`row:${k}`).node.querySelector('.matched-body'));
  }

  openFor(m) { if (this.open !== key(m)) this.toggle(key(m)); }

  expand(k, scroll) {
    const item = this.nodes.get(`row:${k}`), li = item?.node;
    if (!li) return;
    const more = li.querySelector('.row-more');
    more.hidden = false;
    li.classList.add('open');
    const m = this.byKey.get(k);
    const width = this.width || this.list.clientWidth;
    const html = this.proof(m, width - 24);
    if (item.proof !== html) {
      // Keep user-owned hold output and <details> state when a forecast changes.
      const out = more.querySelector('.hold-out');
      // a hold result belongs to the forecast it was computed on: keep it only if that forecast still stands
      const result = out?.dataset.forecast === forecastSig(m) ? out.innerHTML : null;
      const details = [...more.querySelectorAll('details')].map((d) => d.open);
      more.innerHTML = html; item.proof = html;
      if (result && more.querySelector('.hold-out')) {
        more.querySelector('.hold-out').innerHTML = result;
        more.querySelector('.hold-out').dataset.forecast = forecastSig(m);
      }
      more.querySelectorAll('details').forEach((d, i) => { d.open = details[i] ?? false; });
      this.showPath(m, more.querySelector('.matched-body'));
      this.showAlerts(m, more.querySelector('.transfer-alerts'));
    }
    if (scroll) this.scrollTo(k);
  }

  scrollTo(k) {
    let y = this.scroller === this.list ? 0 : this.list.offsetTop;
    for (const e of this.entries) {
      if (e.id === `row:${k}`) break;
      y += this.heights.get(e.id) ?? e.estimate;
    }
    this.scroller.scrollTop = Math.max(0, y - 12);
    this.anchor = null;
    this.renderWindow();
  }

  async showAlerts(m, host) {
    if (!host || !this.hooks.transferAlerts) return;
    try {
      const alerts = await this.hooks.transferAlerts(m);
      if (!host.isConnected || !alerts?.length) return;
      host.innerHTML = alerts.map((a) => `<b>Alert at ${esc(a.at)}:</b> ${esc(a.header)}`).join('<br>') + ' Check the walk before holding.';
      host.hidden = false;
    } catch { /* alerts are context; the warning stands without them */ }
  }

  async showPath(m, host) {
    const id = JSON.stringify([m.ta, m.tb, m.stop_a, m.stop_b, m.seq_a, m.seq_b,
      m.sa, m.sd, m.ra, m.rd, m.snap, m.liveAt]);
    host.dataset.path = id;
    if (!this.paths.has(id)) this.paths.set(id, Promise.resolve().then(() => this.hooks.path(m)));
    try {
      const graph = await this.paths.get(id);
      if (!host.isConnected || this.open !== key(m) || host.dataset.path !== id) return;
      const html = graph ? compactMatchedPathHTML(graph, host.clientWidth) : '<p>This path is no longer in the forecast. Open a current warning.</p>';
      if (host.innerHTML !== html) host.innerHTML = html;
      if (graph) this.hooks.matched?.(graph);
    } catch {
      if (host.isConnected && host.dataset.path === id) host.innerHTML = '<p>This forecast is no longer available. Open a current warning to see its graph.</p>';
    }
  }

  proof(m, width) {
    // Never reveal what happened before the replay clock reaches the moment it became known.
    const outcome = m.resolveAt != null && this.state.t < m.resolveAt && m.outcome !== 'not known yet' ? 'pending' : m.outcome;
    const W = Math.max(140, Math.floor(width - 20 - 64 - 16 - 76));
    const feeder = lineOf(m.feeder), connect = lineOf(m.connect);
    const lanes = [['Timetable', { a: m.sa, dep: m.sd, w: m.walk }, 'ok'], ['Predicted', { a: m.ra, dep: m.rd, w: m.walk }, 'bad']];
    const resolved = m.final && outcome !== 'pending' && outcome !== 'not known yet';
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
    const wait = waitMin(m);
    const conn = m.connect_to && m.connect_to !== connect.short ? `${connect.short} train to ${m.connect_to}` : `${connect.short} train`;
    const none = `No later train to ${esc(m.connect_to)} in ${this.state.mode === 'now' ? 'the current predictions' : 'this recording'}.`;
    return `
      <p class="story">The ${esc(feeder.short)} train to ${esc(m.feeder_to)} is predicted at ${esc(m.at)} at <b>${hms(m.ra)}</b>,
        ${mss(Math.abs(m.ra - m.sa))} ${m.ra >= m.sa ? 'late' : 'early'}. After the ${mss(m.walk)} walk${walkTo}, the rider reaches the
        ${esc(conn)} <b>${mss(m.short_by)} after it leaves</b> (${m.predicted === false ? 'timetable' : 'predicted'} ${hms(m.rd)}).
        ${m.next ? `Next train to ${esc(m.connect_to)}: ${m.next.line === m.connect && m.next.to === m.connect_to ? 'the' : `${esc(nextLabel(m.next))} at`} ${hm(m.next.dep)}${m.next.at && m.next.at !== m.dest ? ` from ${esc(m.next.at)} (${mss(m.next.walk)} walk)` : ''} (${timeBasis(m.next.live)}), <b>${wait} minutes later</b>.` : none}
        ${this.state.mode === 'now' ? 'The outcome is not known yet.' : ''}
        ${outcome === 'disputed' ? disputeHTML(m.dispute) : ''}
        ${outcome === 'pending' ? `What really happened shows at ${hm(m.resolveAt)}, once both trains have run.`
          : outcome === 'came true' ? `<b>It came true</b>${m.final && m.final.margin < 0 ? `: in the recording the rider was ${mss(-m.final.margin)} short` : ''} (${m.truthSource}).`
          : outcome === 'false alarm' ? `<b>It did not happen: a false alarm</b>; riders made it with ${mss(m.final.margin)} to spare${m.final.at === m.at && m.final.dest === m.dest ? '' : m.final.at === m.final.dest ? ` by changing at ${esc(m.final.at)} instead` : ` by walking from ${esc(m.final.at)} to ${esc(m.final.dest)}`} (${m.truthSource}).`
          : outcome === 'unknown' ? 'What really happened is unknown: the recording does not cover every walking route.' : ''}</p>
      ${holdable ? `<div class="hold"><p class="decide"><b>For a dispatcher:</b> hold the ${esc(conn)} at ${esc(m.dest)}? Decide by ${hm(m.rd).replace(/ (AM|PM)$/, '')}.</p>
        ${closeCall(m) ? `<p class="dim">${CLOSE_CALL}</p>` : ''}
        <p class="transfer-alerts" hidden></p>
        <div class="hold-btns">${[30, 60, 120].map((s) => `<button type="button" data-hold="${s}">Hold ${s < 60 ? `${s} s` : `${s / 60} min`}</button>`).join('')}</div>
        <div class="hold-out" aria-live="polite"></div></div>` : ''}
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
    const asked = forecastSig(m);
    if (out.dataset) out.dataset.forecast = '';
    let r;
    try { r = await this.hooks.hold(m, secs); }
    catch { out.textContent = 'This forecast is no longer available. Open a current row and try again.'; return; }
    const now = this.byKey?.get(li.dataset.key);
    if (now && forecastSig(now) !== asked) { out.textContent = 'The forecast changed while Relate was recounting. Press the hold again.'; return; }
    if (out.dataset) out.dataset.forecast = asked;
    const saved = r.saved.length, broken = r.broken.length;
    const label = secs < 60 ? `${secs} s` : `${secs / 60} min`;
    // the margin Relate found after the hold, on the best walking route between these two trains
    const mine = r.afterRows?.find((x) => x.ta === m.ta && x.tb === m.tb);
    const margin = mine ? -mine.short_by : secs - m.short_by;
    const feeder = lineOf(m.feeder).short;
    const pair = (x) => `${esc(lineOf(x.feeder).short)} to ${esc(lineOf(x.connect).short)} at ${esc(x.at)}`;
    const wait = waitMin(m);
    out.innerHTML = (margin >= 0
      ? `<p class="hold-sum"><b>Works</b> with ${mss(margin)} to spare · <b>${broken ? `breaks ${broken}` : 'breaks none'}</b> of ${r.cohort} checked${wait != null && wait > 0 ? ` · saves a ${wait}-minute wait` : ''}</p>`
      : `<p class="hold-sum"><b>Not enough:</b> still ${mss(-margin)} short · ${broken ? `breaks ${broken}` : 'breaks none'} of ${r.cohort} checked</p>`)
      + (margin >= 0 ? `<p class="hold-trust">${this.trust(m, r.at, margin).trim()}</p>` : '')
      + `<p class="hold-hind">${this.hindsight(m, secs).trim()}</p>`
      + `<p class="hold-detail">Holding it ${label}${margin >= 0 ? `, the connection still works if the ${esc(feeder)} train is up to ${secs_(margin)} later than predicted` : ''}. `
      + `Relate checked the ${r.cohort} connection${r.cohort === 1 ? '' : 's'} to and from this train in the hour after ${hm(r.at)}: `
      + `${saved} become${saved === 1 ? 's' : ''} possible${saved ? ` (${r.saved.map(pair).join('; ')})` : ''}, `
      + (broken ? `<b>${broken} break${broken === 1 ? 's' : ''}</b> (${r.broken.map((x) => `${pair(x)}, ${mss(x.short_by)} short`).join('; ')}).` : 'none breaks.')
      + ` <span class="dim">Timing only: ridership and other trains are not modelled. ${r.ms} ms in Relate.</span></p>`;
  }

  // How far to trust a forecast margin: how often arrivals forecast this far ahead came later than that.
  trust(m, at, margin) {
    const lead = m.ra - at, share = risk(CALIBRATION, lead, margin), tens = Math.max(1, Math.round(share * 10));
    const ahead = Math.max(1, Math.round(lead / 60));
    if (share > 0.2) {
      const recheck = m.ra - 300 > at ? ` The forecast is within 5 minutes of the arrival at ${hm(m.ra - 300).replace(/ (AM|PM)$/, '')}.` : '';
      return ` <b>Re-check before holding:</b> on the recorded weekday about ${tens} in 10 arrivals forecast ${ahead} minute${ahead === 1 ? '' : 's'} ahead came later than that margin.${recheck}`;
    }
    return ` About ${tens} in 10 arrivals forecast ${ahead} minute${ahead === 1 ? '' : 's'} ahead came later than that margin on the recorded weekday.`;
  }

  // Once the moment has passed in the replay: would the hold have worked against the recorded times?
  hindsight(m, secs) {
    if (m.resolveAt == null || !this.state || this.state.t < m.resolveAt || !m.final) return '';
    if (m.outcome === 'false alarm') return ' <b>In the recording</b> riders made it anyway: the hold was not needed.';
    if (m.outcome !== 'came true') return '';
    const short = -m.final.margin;
    return short <= secs
      ? ` <b>In the recording</b> the connection was ${mss(short)} short: this hold would have saved it.`
      : ` <b>In the recording</b> the connection was ${mss(short)} short: this hold would not have been enough.`;
  }

  follow(t) {
    if (performance.now() - this.userScrolled < 4000) return;
    const first = this.entries.find((e) => e.kind === 'soon' || e.kind === 'later');
    if (first) this.scrollTo(key(first.m));
  }
}
