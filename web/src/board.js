// The board: what the recorded feed predicts riders will miss, the next chance on each, and, once the moment has
// passed, what actually happened. A row is a short summary; opening it shows the connection in the detail panel
// (the facts, the timetable against the prediction, a dispatcher's what-if, and how Relate found it).
import { fromHTML, patch, reconcile } from './dom.js';
import { hm, hms, mss, dur } from './fmt.js';
import { lineOf, pillHTML as pill } from './map.js';
import { nextTwenty, closeCall, timeBasis, outcomeCounts, waitMin } from './presentation.js';
import { decisionGroups, decisionKey } from './decisions.js';
import { compactMatchedPathHTML } from './matched-path.js';
import { risk } from './risk.js';
import { ICON } from './icons.js';
import CALIBRATION from './calibration.js';

const esc = (s) => String(s ?? '').replace(/[–—]/g, ', ').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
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
const clock = (ts) => hm(ts).replace(/ (AM|PM)$/, '');
// Retrospective board policy: eval/POLICY.md. The badge says it in a few words; the popover says the rest.
const ACCURACY = 'On the recorded weekday about 8 in 10 warnings like these came true, close calls (under a minute short) about half. The board caught about half of the real misses: it favours fewer, surer warnings.';
// 'Green C to Government Center', but just 'Greenbush' when the line is named for where it goes
const nextLabel = (n) => { const l = lineOf(n.line).short, to = n.to; return to && to !== l ? `${l} to ${to}` : l; };
const infoPop = (id, label, text) => `<button type="button" class="info-badge" popovertarget="${id}" aria-label="${esc(label)}">${esc(label)}${ICON.info}</button><div popover id="${id}" class="pop">${text}</div>`;

export class Board {
  constructor(list, hooks, detail = null) {
    this.list = list;
    this.scroller = list.closest('.pane') ?? list;
    this.hooks = hooks;
    this.detail = detail;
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
      this.scheduleWindow();
    });
    this.resize.observe(list);
    this.scroller.addEventListener('wheel', () => { this.userScrolled = performance.now(); }, { passive: true });
    this.scroller.addEventListener('touchmove', () => { this.userScrolled = performance.now(); }, { passive: true });
    list.addEventListener('click', (e) => {
      const view = e.target.closest('[data-view]');
      if (view) { this.queueView = view.dataset.view === 'queue'; this.sig = ''; this.render(this.state); return; }
      const line = e.target.closest('[data-line]');
      if (line) { this.queueLine = line.dataset.line || ''; this.sig = ''; this.render(this.state); return; }
      const entry = e.target.closest('[data-open]');
      if (entry) {
        const m = this.byKey.get(entry.dataset.open);
        this.queueView = false; this.open = null; this.openFor(m); return;
      }
      const b = e.target.closest('.row-main');
      if (b) this.toggle(b.closest('.row').dataset.key);
    });
    list.addEventListener('pointerover', (e) => { const r = e.target.closest('.row'); this.hooks.hover(r ? this.byKey.get(r.dataset.key) : null); });
    list.addEventListener('pointerleave', () => this.hooks.hover(null));
    detail?.addEventListener('click', (e) => this.detailClick(e));
  }

  // state: {t, mode: 'live'|'sched'|'now', upcoming, happened (with .outcome), lost, late, omitted}
  render(state) {
    this.state = state;
    const { t, mode, upcoming, happened } = state;
    const now = mode === 'now';
    const soon = nextTwenty(upcoming, t), later = upcoming.filter((m) => m.rd > t + BENCH);
    // One forecast per connection: the current one wins over an older forecast of the same pair that has already
    // happened, so a row and its detail always describe the same forecast.
    this.byKey = new Map();
    for (const m of [...upcoming, ...(state.lost ?? []), ...happened]) if (!this.byKey.has(key(m))) this.byKey.set(key(m), m);
    // Seeking to a warning can cross a snapshot that has not loaded yet.
    // Keep the selected forecast available while the worker catches up.
    const selected = this.open && !this.byKey.has(this.open) && this.selected ? [this.selected] : [];
    for (const m of selected) this.byKey.set(key(m), m);
    const entries = [], occurrences = new Map();
    const add = (id, html, estimate = 60) => entries.push({ id, html, estimate });
    const rows = (items, kind) => items.forEach((m) => {
      const k = key(m), occurrence = occurrences.get(k) ?? 0;
      occurrences.set(k, occurrence + 1);
      entries.push({ id: occurrence ? `copy:${k}:${occurrence}` : `row:${k}`, m, kind, estimate: 92 });
    });
    const section = (id, title, aside, items, kind) => {
      if (!items.length) return;
      add(id, `<li class="divider"><span class="d-title">${title}</span>${aside ? `<span class="d-aside">${aside}</span>` : ''}</li>`, 40);
      rows(items, kind);
    };
    if (mode !== 'sched') add('controls', `<li class="queue-tools" aria-label="Board view"><div class="seg seg-2" role="group">
      <button type="button" data-view="warnings" aria-pressed="${!this.queueView}">Warnings</button>
      <button type="button" data-view="queue" aria-pressed="${!!this.queueView}">Holds to decide</button></div></li>`, 50);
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
      add('timetable', `<li class="divider"><span class="d-title">On the timetable</span><span class="d-aside">every transfer works</span></li>`, 40);
      rows(upcoming, 'sched');
    } else {
      section('soon', 'Next 20 minutes', now ? 'outcomes not known yet' : infoPop('accPop', 'about 8 in 10 came true', esc(ACCURACY)), soon, 'soon');
      if (!now && state.omitted) add('late-toggle', `<li class="late-toggle"><button type="button" class="chip" data-show-late aria-pressed="${!!state.late?.length}">${state.late?.length ? 'Hide' : 'Show'} ${state.omitted} on trains 15+ min late</button></li>`, 48);
      section('late', 'Trains over 15 minutes late', 'least reliable, not counted', state.late ?? [], 'soon');
      section('later', now ? 'Later' : 'Later in this forecast', '', later, 'later');
      section('selected', 'Selected forecast', 'the forecast you opened', selected, 'past');
      section('lost', 'Already lost', 'the connecting train has left', state.lost ?? [], 'lost');
      const c = outcomeCounts(happened);
      section('past', now ? 'Passed while you watched' : `Already happened · ${happened.length}`,
        now ? 'outcomes not known yet' : happened.length ? `${c['came true']} came true · ${c['false alarm']} false alarms` : '', [...happened].reverse(), 'past');
    }
    if (!entries.some((e) => e.m) && !state.noTrains && mode !== 'sched') add('empty', '<li class="empty">No missed connections predicted right now.</li>');
    this.setEntries(entries);
    if (this.open && !this.byKey.has(this.open)) { this.close(); }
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
      // All section headers stay in the document; so does the selected row, and a row holding focus.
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
    const chip = (value, label) => `<button type="button" class="chip${(this.queueLine ?? '') === value ? ' on' : ''}" data-line="${esc(value)}" aria-pressed="${(this.queueLine ?? '') === value}">${label}</button>`;
    return `<li class="queue-filter"><div class="chip-row" role="group" aria-label="Filter by line">${chip('', 'All lines')}${lines.map((l) => chip(l, esc(lineOf(l).short))).join('')}</div>
      <p class="queue-note">Connecting trains you could hold in the next 20 minutes. Open a warning to test a hold.</p></li>`
      + (groups.length ? groups.map((g) => {
        const m = g.warning, result = this.decisions.get(decisionKey(m));
        return `<li class="decision card">
          <button type="button" class="decision-title" data-open="${key(m)}"><span class="dt-route">${pill(m.connect)}<span>to ${esc(m.connect_to)}</span></span>
            <span class="dt-stn">${esc(m.dest)}</span><span class="dt-by">Decide by ${clock(g.deadline)}</span></button>
          <p class="dt-sub">Short for ${g.warnings.length} connection${g.warnings.length === 1 ? '' : 's'}</p>
          <div class="dt-warn">${g.warnings.map((w) => `<button type="button" class="chip" data-open="${key(w)}">${esc(lineOf(w.feeder).short)} from ${esc(w.at)} · ${dur(w.short_by)} short</button>`).join('')}</div>
          ${Array.isArray(result) ? `<table class="dt-table"><caption>Connections checked in the hour after ${hm(result[0].at)}</caption><thead><tr><th>Hold</th><th>Become possible</th><th>Break</th></tr></thead><tbody>${result.map((r, i) => `<tr><th>${['30 s', '1 min', '2 min'][i]}</th><td>${r.saved.length} of ${r.cohort}</td><td>${r.broken.length} of ${r.cohort}</td></tr>`).join('')}</tbody></table>` : `<p class="dt-sub" role="status">${result === 'unavailable' ? 'This forecast is no longer available. Open a current warning.' : 'Comparing holds in the background…'}</p>`}</li>`;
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
    let a, cls = kind;
    if (kind === 'sched') { a = 'Makes it'; cls = 'ok'; }
    else if (kind === 'past') {
      a = { 'came true': 'Came true', 'false alarm': 'False alarm', disputed: 'Disputed', pending: 'Pending', 'not known yet': 'Not known yet' }[m.outcome] ?? 'Unknown';
      cls = { 'came true': 'missed', 'false alarm': 'falsealarm', disputed: 'disputed', pending: 'pending' }[m.outcome] ?? 'unknown';
    } else if (kind === 'lost') { a = 'Already left';
    } else {
      const s = m.rd - t;
      a = s < 60 ? 'Now' : `in ${Math.ceil(s / 60)} min`;
    }
    const wait = waitMin(m), open = this.open === key(m);
    const facts = kind === 'sched'
      ? `<span class="ok-text">${dur(m.sd - m.sa - m.walk)} spare</span><span class="dim">${dur(m.walk)} walk</span>`
      : `<span class="short">${dur(m.short_by)} short</span>${m.next ? `<span class="cost${wait >= 15 ? ' big' : ''}">+${wait} min</span>` : `<span class="dim">no later train</span>`}`
        + `${closeCall(m) ? '<span class="flag close">close call</span>' : ''}${m.predicted === false ? '<span class="flag">timetable time</span>' : ''}`;
    return `<li class="row${open ? ' open' : ''}" data-key="${key(m)}" data-state="${cls}">
      <button class="row-main" type="button" aria-pressed="${open}" aria-label="${esc(`${lineOf(m.feeder).short} to ${lineOf(m.connect).short} at ${m.at}`)}">
        <span class="r1">${pill(m.feeder)}${ARROW}${pill(m.connect)}<span class="st-a">${a}</span></span>
        <span class="stn">${esc(m.at)}</span>
        <span class="r3">${facts}</span>
      </button>
    </li>`;
  }

  toggle(k) {
    const open = this.open !== k;
    this.selected = open ? this.byKey.get(k) : null;
    this.open = open ? k : null;
    this.sig = '';
    this.pinned = open ? performance.now() : 0;      // keep it in view while the clock jumps to its moment
    this.render(this.state);
    if (open) this.scrollTo(k, true);
    else this.hideDetail();
    this.hooks.select(open ? this.byKey.get(k) : null);
  }

  close() {
    if (!this.open) return;
    const k = this.open;
    this.open = null; this.selected = null; this.sig = '';
    this.hideDetail();
    this.nodes.get(`row:${k}`)?.node.classList.remove('open');
    if (this.state) this.render(this.state);
    this.hooks.select(null);
  }

  openFor(m) { if (m && this.open !== key(m)) this.toggle(key(m)); }

  hideDetail() {
    if (!this.detail) return;
    this.detail.hidden = true;
    this.detail.innerHTML = ''; this.detailHTML = ''; this.detail.dataset.key = '';
    this.hooks.detail?.(false);
  }

  // The selected connection in the detail panel. A hold result belongs to the forecast it was computed on: it is
  // kept across refreshes only while that forecast still stands.
  expand(k) {
    const host = this.detail;
    if (!host) return;
    const m = this.byKey.get(k);
    const html = this.proof(m, (host.clientWidth || 340) - 72);   // inside the panel and the bars card padding
    if (host.dataset.key === k && this.detailHTML === html) return;
    const same = host.dataset.key === k;
    const out = host.querySelector('.hold-out');
    const result = same && out?.dataset.forecast === forecastSig(m) ? out.innerHTML : null;
    const tab = same ? host.querySelector('[data-ptab][aria-selected="true"]')?.dataset.ptab : null;
    const opened = same ? [...host.querySelectorAll('details')].map((d) => d.open) : [];
    host.innerHTML = html; this.detailHTML = html;
    host.dataset.key = k;
    if (result) { const o = host.querySelector('.hold-out'); o.innerHTML = result; o.dataset.forecast = forecastSig(m); }
    if (tab) this.showProofTab(tab);
    host.querySelectorAll('details').forEach((d, i) => { d.open = opened[i] ?? false; });
    if (host.hidden) { host.hidden = false; this.hooks.detail?.(true); }
    if (!same) host.scrollTop = 0;
    this.showPath(m, host.querySelector('.matched-body'));
    this.showAlerts(m, host.querySelector('.transfer-alerts'));
  }

  detailClick(e) {
    const t = e.target;
    if (t.closest('[data-close]')) { this.close(); return; }
    const hold = t.closest('[data-hold]');
    if (hold) { this.runHold(hold); return; }
    const tab = t.closest('[data-ptab]');
    if (tab) { this.showProofTab(tab.dataset.ptab); return; }
    const copy = t.closest('[data-copy]');
    if (copy) {
      const text = copy.closest('.code').querySelector('pre').textContent;
      navigator.clipboard?.writeText(text).then(() => { copy.dataset.done = '1'; copy.lastChild.textContent = 'Copied'; setTimeout(() => { copy.lastChild.textContent = 'Copy'; delete copy.dataset.done; }, 1400); }, () => {});
      return;
    }
    const q = t.closest('[data-query]');
    if (q) this.hooks.openQuery?.(q.closest('.code').querySelector('pre').textContent);
  }

  showProofTab(which) {
    const host = this.detail;
    host.querySelectorAll('[data-ptab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.ptab === which)));
    host.querySelectorAll('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== which; });
    const strip = host.querySelector('.mini-tabs');
    if (strip) strip.dataset.at = which;
  }

  scrollTo(k, gently = false) {
    let y = this.scroller === this.list ? 0 : this.list.offsetTop;
    let h = 92;
    for (const e of this.entries) {
      if (e.id === `row:${k}`) { h = this.heights.get(e.id) ?? e.estimate; break; }
      y += this.heights.get(e.id) ?? e.estimate;
    }
    const view = this.scroller.clientHeight || 700, top = this.scroller.scrollTop;
    // a click on a visible row leaves the list where it is
    if (gently && y >= top && y + h <= top + view) return;
    this.scroller.scrollTop = Math.max(0, y - 12);
    this.anchor = null;
    this.renderWindow();
  }

  async showAlerts(m, host) {
    if (!host || !this.hooks.transferAlerts) return;
    try {
      const alerts = await this.hooks.transferAlerts(m);
      if (!host.isConnected || !alerts?.length) return;
      host.innerHTML = `${ICON.caution}<span>${alerts.map((a) => `<b>Alert at ${esc(a.at)}:</b> ${esc(a.header)}`).join('<br>')} Check the walk before holding.</span>`;
      host.hidden = false;
    } catch { /* alerts are context; the warning stands without them */ }
  }

  async showPath(m, host) {
    if (!host) return;
    const id = JSON.stringify([m.ta, m.tb, m.stop_a, m.stop_b, m.seq_a, m.seq_b,
      m.sa, m.sd, m.ra, m.rd, m.snap, m.liveAt]);
    if (host.dataset.path === id && host.querySelector('svg')) return;
    host.dataset.path = id;
    if (!this.paths.has(id)) this.paths.set(id, Promise.resolve().then(() => this.hooks.path(m)));
    try {
      const graph = await this.paths.get(id);
      if (!host.isConnected || this.open !== key(m) || host.dataset.path !== id) return;
      const html = graph ? compactMatchedPathHTML(graph, host.clientWidth || 320) : '<p>This path is no longer in the forecast. Open a current warning.</p>';
      if (host.innerHTML !== html) host.innerHTML = html;
      if (graph) this.hooks.matched?.(graph);
    } catch {
      if (host.isConnected && host.dataset.path === id) host.innerHTML = '<p>This forecast is no longer available. Open a current warning to see its graph.</p>';
    }
  }

  // The timetable against the prediction (and, once known, the recording): one bar each, full width.
  bars(m, outcome, W) {
    const feeder = lineOf(m.feeder), connect = lineOf(m.connect);
    const lanes = [['Timetable', { a: m.sa, dep: m.sd, w: m.walk }], ['Predicted', { a: m.ra, dep: m.rd, w: m.walk }]];
    const resolved = m.final && outcome !== 'pending' && outcome !== 'not known yet';
    if (resolved) lanes.push(['What happened', { a: m.final.a, dep: m.final.d, w: m.final.walk }]);
    const times = lanes.flatMap(([, p]) => [p.a, p.dep, p.a + p.w]);
    const lo = Math.min(...times) - 40, hi = Math.max(...times) + 40;
    const x = (t) => (((t - lo) / (hi - lo)) * (W - 12) + 6).toFixed(1);
    const lane = (p) => {
      const ok = p.dep - (p.a + p.w) >= 0;
      return `<svg class="lane-g" width="${W}" height="22" viewBox="0 0 ${W} 22" aria-hidden="true">
        <line class="base" x1="0" x2="${W}" y1="11" y2="11"/>
        ${ok ? `<rect class="gap ok" x="${x(p.a + p.w)}" y="10" width="${Math.max(0, x(p.dep) - x(p.a + p.w)).toFixed(1)}" height="2"/>`
             : `<rect class="gap bad" x="${x(p.dep)}" y="9.5" width="${Math.max(0, x(p.a + p.w) - x(p.dep)).toFixed(1)}" height="3"/>`}
        <rect class="walkbar" x="${x(p.a)}" y="8" width="${Math.max(2, x(p.a + p.w) - x(p.a)).toFixed(1)}" height="6" rx="3"/>
        <circle cx="${x(p.a)}" cy="11" r="4.8" fill="${feeder.color}" class="arr"/>
        <line class="dep" x1="${x(p.dep)}" x2="${x(p.dep)}" y1="2" y2="20" stroke="${connect.color}"/>
      </svg>`;
    };
    const res = (p) => { const s = p.dep - (p.a + p.w); return `<span class="res ${s >= 0 ? 'ok' : 'bad'}">${dur(Math.abs(s))} ${s >= 0 ? 'spare' : 'short'}</span>`; };
    const ticks = [];
    for (let t = Math.ceil(lo / 300) * 300; t <= hi; t += 300) {
      const half = clock(t).length * 3.6;
      if (+x(t) >= half && +x(t) + half <= W) ticks.push(t);
    }
    return `<div class="bars" style="--plot:${W}px">
      ${lanes.map(([name, p]) => `<div class="lane"><div class="lane-top"><span class="ln">${name}</span>${res(p)}</div>${lane(p)}</div>`).join('')}
      <div class="mini-axis" style="width:${W}px">${ticks.map((t) => `<span style="left:${x(t)}px">${clock(t)}</span>`).join('')}</div>
      <p class="bars-key"><i class="k-dot" style="background:${feeder.color}"></i>${esc(feeder.short)} arrives<i class="k-bar"></i>walk<i class="k-tick" style="background:${connect.color}"></i>${esc(connect.short)} leaves</p>
    </div>`;
  }

  proof(m, width) {
    // Never reveal what happened before the replay clock reaches the moment it became known.
    const outcome = m.resolveAt != null && this.state.t < m.resolveAt && m.outcome !== 'not known yet' ? 'pending' : m.outcome;
    const W = Math.max(220, Math.floor(width));
    const feeder = lineOf(m.feeder), connect = lineOf(m.connect);
    const t = this.state.t, now = this.state.mode === 'now';
    const holdable = m.seq_b != null && this.state.mode !== 'sched' && (!now || m.rd > t);
    const wait = waitMin(m);
    const conn = m.connect_to && m.connect_to !== connect.short ? `${connect.short} train to ${m.connect_to}` : `${connect.short} train`;
    const s = m.rd - t, when = s <= 0 ? `left ${clock(m.rd)}` : s < 60 ? 'leaving now' : `leaves in ${Math.ceil(s / 60)} min`;
    const late = m.ra - m.sa;
    const nextAt = m.next?.at && m.next.at !== m.dest ? ` from ${esc(m.next.at)}` : '';
    const outcomeLine = now ? 'The outcome is not known yet.'
      : outcome === 'disputed' ? disputeHTML(m.dispute)
      : outcome === 'pending' ? `What really happened shows at ${clock(m.resolveAt)}, once both trains have run.`
      : outcome === 'came true' ? `<b>It came true</b>${m.final && m.final.margin < 0 ? `: in the recording the rider was ${dur(-m.final.margin)} short` : ''} (${m.truthSource}).`
      : outcome === 'false alarm' ? `<b>A false alarm:</b> riders made it with ${dur(m.final.margin)} to spare${m.final.at === m.at && m.final.dest === m.dest ? '' : m.final.at === m.final.dest ? ` by changing at ${esc(m.final.at)} instead` : ` by walking from ${esc(m.final.at)} to ${esc(m.final.dest)}`} (${m.truthSource}).`
      : outcome === 'unknown' ? 'What really happened is unknown: the recording does not cover every walking route.' : '';
    const code = (title, text) => `<div class="code"><div class="code-bar"><span>${title}</span>
      <button type="button" class="ghost" data-copy>${ICON.copy}<span>Copy</span></button>
      <button type="button" class="ghost" data-query>${ICON.open}<span>Open in Query</span></button></div><pre>${esc(text ?? '')}</pre></div>`;
    return `
      <header class="d-head">
        <button type="button" class="icon-btn" data-close aria-label="Close this connection">${ICON.back}</button>
        <div class="d-title">
          <span class="d-route">${pill(m.feeder)}${ARROW}${pill(m.connect)}</span>
          <h2 class="d-stn">${esc(m.at)}</h2>
        </div>
        <span class="d-when">${when}</span>
      </header>
      <section class="verdict" data-state="${outcome === 'came true' ? 'true' : outcome === 'false alarm' ? 'false' : 'open'}">
        <p class="v-main"><span class="v-num">${dur(m.short_by)}</span> short</p>
        <p class="v-sub">Misses the ${clock(m.sd)} ${esc(conn)}${m.next ? `. Next: ${clock(m.next.dep)}, <b>+${wait} min</b>` : '. No later train in this recording'}</p>
        ${closeCall(m) ? '<span class="flag close">Close call · about half came true</span>' : ''}
        ${outcomeLine ? `<p class="v-outcome">${outcomeLine}</p>` : ''}
      </section>
      ${this.bars(m, outcome, W)}
      ${holdable ? `<section class="decide-card">
        <div class="dc-head"><h3>Hold the ${esc(conn)}?</h3><span class="dc-by">Decide by ${clock(m.rd)}</span></div>
        <p class="transfer-alerts" hidden></p>
        <div class="seg hold-seg" role="group" aria-label="Hold the connecting train">${[30, 60, 120].map((sec) => `<button type="button" data-hold="${sec}">${sec < 60 ? `${sec} s` : `${sec / 60} min`}</button>`).join('')}</div>
        <div class="hold-out" aria-live="polite"><p class="hold-hint">Relate recounts every connection to and from this train in the next hour.</p></div>
      </section>` : ''}
      <dl class="facts">
        <div><dt>${esc(feeder.short)} arrives</dt><dd>${hms(m.ra)}<small>${late >= 60 ? `${dur(late)} late` : late <= -60 ? `${dur(-late)} early` : 'on time'}</small></dd></div>
        <div><dt>Walk</dt><dd>${dur(m.walk)}<small>${m.dest !== m.at ? `to ${esc(m.dest)}` : 'between platforms'}</small></dd></div>
        <div><dt>${esc(connect.short)} leaves</dt><dd>${hms(m.rd)}<small>${m.predicted === false ? 'timetable' : 'predicted'}</small></dd></div>
        <div><dt>Next train</dt><dd>${m.next ? `${clock(m.next.dep)}<small>${esc(nextLabel(m.next))}${nextAt} · ${m.next.live ? 'predicted' : 'timetable'}</small>` : '<small>none in this recording</small>'}</dd></div>
      </dl>
      <section class="howfound">
        <div class="hf-head"><h3>How Relate found it</h3>
          <div class="mini-tabs" role="tablist" data-at="graph">
            <button type="button" role="tab" data-ptab="graph" aria-selected="true">Graph</button>
            <button type="button" role="tab" data-ptab="found" aria-selected="false">Query</button>
            <button type="button" role="tab" data-ptab="path" aria-selected="false">Path</button></div></div>
        <div data-pane="graph"><div class="matched-body" aria-live="polite"><p class="dim">Reading the matched path from Relate…</p></div></div>
        <div data-pane="found" hidden>${code('missed.cypher', this.hooks.query?.())}</div>
        <div data-pane="path" hidden>${code('path.cypher', this.hooks.pathQuery?.())}</div>
      </section>`;
  }

  async runHold(btn) {
    const host = btn.closest('[data-key]') ?? this.detail;
    const k = host?.dataset.key;
    const m = this.byKey.get(k);
    if (!m) return;
    let out = host.querySelector('.hold-out');
    host.querySelectorAll?.('[data-hold]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    out.innerHTML = '<p class="hold-hint busy">Relate is recounting…</p>';
    const secs = +btn.dataset.hold;
    const asked = forecastSig(m);
    if (out.dataset) out.dataset.forecast = '';
    let r;
    try { r = await this.hooks.hold(m, secs); }
    catch { out.textContent = 'This forecast is no longer available. Open a current row and try again.'; return; }
    // the panel may have been redrawn while Relate recounted (the map moves to show where a hold breaks connections)
    out = host.querySelector('.hold-out') ?? out;
    const now = this.byKey?.get(k);
    if (now && forecastSig(now) !== asked) { out.textContent = 'The forecast changed while Relate was recounting. Press the hold again.'; return; }
    if (out.dataset) out.dataset.forecast = asked;
    out.innerHTML = this.holdHTML(m, secs, r);
  }

  holdHTML(m, secs, r) {
    const saved = r.saved.length, broken = r.broken.length;
    const label = secs < 60 ? `${secs} s` : `${secs / 60} min`;
    // the margin Relate found after the hold, on the best walking route between these two trains
    const mine = r.afterRows?.find((x) => x.ta === m.ta && x.tb === m.tb);
    const margin = mine ? -mine.short_by : secs - m.short_by;
    const ok = margin >= 0;
    const feeder = lineOf(m.feeder).short;
    const pair = (x) => `${esc(lineOf(x.feeder).short)} to ${esc(lineOf(x.connect).short)} at ${esc(x.at)}`;
    const wait = waitMin(m);
    const hind = this.hindsight(m, secs).trim();
    const trust = ok && !hind ? this.trust(m, r.at, margin).trim() : '';
    return `<div class="result" data-ok="${ok}">
      <p class="r-head">${ok ? ICON.check : ICON.cross}<b>${ok ? 'Works' : 'Not enough'}</b><span>${ok ? `${dur(margin)} to spare` : `still ${dur(-margin)} short`}</span></p>
      <p class="r-stats"><span class="${broken ? 'bad' : ''}">${broken ? `Breaks <b>${broken}</b> of ${r.cohort} checked` : `Breaks none of ${r.cohort} checked`}</span>${ok && wait > 0 ? `<span>Saves a ${wait}-min wait</span>` : ''}</p>
      ${trust ? `<p class="r-trust">${ICON.caution}<span>${trust}</span></p>` : ''}
      ${hind ? `<p class="r-hind">${hind}</p>` : ''}
      <details class="r-more"><summary>${ICON.chevron}Details</summary>
        <p class="hold-detail">In the ${clock(r.at)} forecast, holding it ${label}${ok ? `, the connection still works if the ${esc(feeder)} train is up to ${dur(margin)} later than predicted` : ''}. `
        + `Relate checked the ${r.cohort} connection${r.cohort === 1 ? '' : 's'} to and from this train in the hour after ${hm(r.at)}: `
        + `${saved} become${saved === 1 ? 's' : ''} possible${saved ? ` (${r.saved.map(pair).join('; ')})` : ''}, `
        + (broken ? `<b>${broken} break${broken === 1 ? 's' : ''}</b> (${r.broken.map((x) => `${pair(x)}, ${dur(x.short_by)} short`).join('; ')}).` : 'none breaks.')
        + ` <span class="dim">Timing only: ridership and other trains are not modelled. ${r.ms} ms in Relate.</span></p></details>
    </div>`;
  }

  // How far to trust a forecast margin: how often arrivals forecast this far ahead came later than that.
  trust(m, at, margin) {
    const lead = m.ra - at, share = risk(CALIBRATION, lead, margin);
    if (share == null) return ' <b>Re-check closer to the time.</b> This arrival is forecast more than 20 minutes ahead, beyond what the recorded morning measured.';
    const tens = Math.max(1, Math.round(share * 10));
    const ahead = lead < 60 ? 'due within a minute' : `forecast ${Math.round(lead / 60)} min ahead`;
    if (share > 0.2) {
      const recheck = m.ra - 300 > at ? ` Re-check at ${clock(m.ra - 300)}.` : '';
      return ` <b>Re-check before holding.</b> Later that morning about ${tens} in 10 arrivals ${ahead} came more than ${dur(margin)} late.${recheck}`;
    }
    return ` Later that morning about ${tens} in 10 arrivals ${ahead} came more than ${dur(margin)} late.`;
  }

  // Once the moment has passed in the replay: would the hold have worked against the recorded times?
  hindsight(m, secs) {
    if (m.resolveAt == null || !this.state || this.state.t < m.resolveAt || !m.final) return '';
    if (m.outcome === 'false alarm') return ' <b>In the recording</b> riders made it anyway: the hold was not needed.';
    if (m.outcome !== 'came true') return '';
    // the hold moves departures from the hold station on; a best recorded route at another station is not covered
    if (m.final.dest !== m.dest) return ' <b>In the recording</b> the connection was missed on a route at another station, which this hold does not change.';
    const short = -m.final.margin;
    return short <= secs
      ? ` <b>In the recording</b> the rider was ${dur(short)} short: this hold would have saved it.`
      : ` <b>In the recording</b> the rider was ${dur(short)} short: this hold would not have been enough.`;
  }

  follow() {
    if (performance.now() - this.userScrolled < 4000) return;
    const first = this.entries.find((e) => e.kind === 'soon' || e.kind === 'later');
    if (first) this.scrollTo(key(first.m));
  }
}
