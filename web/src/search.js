// Search the alerts in force at the replay time. An example question runs Relate's hybrid SEARCH: its vector (worked
// out in advance) and its words, ranked by the vector and the full-text index and fused in one statement
// (web/src/cypher/hybrid.cypher). A question typed here has no vector, since no model is downloaded, so it runs on the
// full-text index alone (web/src/cypher/words.cypher). Either way the graph then follows each alert to the stops it
// names, and through TRANSFER edges to other lines' trains leaving there in the next hour.
import { lineOf, pillHTML } from './map.js';
import { hm, listJoin } from './fmt.js';
import { ICON } from './icons.js';

const esc = (s) => String(s ?? '').replace(/[\u2013\u2014]/g, ', ').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const orderedChips = (chips) => [...chips].sort((a, b) =>
  Number(/transfer station/i.test(b.label)) - Number(/transfer station/i.test(a.label)));
const EFFECT = { ACCESSIBILITY_ISSUE: 'Accessibility', STOP_CLOSURE: 'Stop closed', STATION_CLOSURE: 'Station closed', DETOUR: 'Detour',
  REDUCED_SERVICE: 'Reduced service', SIGNIFICANT_DELAYS: 'Delays', NO_SERVICE: 'No service', MODIFIED_SERVICE: 'Service change',
  ADDITIONAL_SERVICE: 'Extra service', STOP_MOVED: 'Stop moved', OTHER_EFFECT: 'Notice', UNKNOWN_EFFECT: 'Notice' };

// the example questions keep their full wording for the search; the chips show a short name
const SHORT = [[/elevator/i, 'Elevator out'], [/no trains/i, 'No service today'], [/shuttle/i, 'Shuttle buses'],
  [/stairs/i, 'Stairs closed'], [/disabled train/i, 'Disabled train']];
const shortLabel = (label) => SHORT.find(([re]) => re.test(label))?.[1] ?? label;

export class Search {
  constructor(root, chips, hooks) {
    this.root = root;
    this.hooks = hooks;
    // on-topic examples only: no off-topic probes, and nothing that promises step-free routing
    chips = orderedChips(chips).filter((c) => !/bike|ferry|step-free/i.test(c.label)).slice(0, 5);
    this.chips = chips;
    root.innerHTML = `
      <form class="ask" role="search">
        <input type="search" name="q" placeholder="Search alerts, e.g. elevator at Back Bay…" aria-label="Search the MBTA's service alerts in your own words" autocomplete="off" spellcheck="false" />
        <button type="submit">Search</button>
      </form>
      <div class="chips chip-row" role="group" aria-label="Example questions">${chips.map((c, i) => `<button type="button" class="chip" data-i="${i}" title="${esc(c.label)}">${esc(shortLabel(c.label))}</button>`).join('')}</div>
      <div class="results" aria-live="polite"></div>
      <p class="lede">Relate ranks the alerts in force by meaning and words, then follows each alert's stops to the lines riders could walk to.</p>
      <details class="how-more"><summary>${ICON.chevron}How the search works</summary><p class="how">Examples use their meaning (a vector worked out in
        advance; no model is downloaded) fused with Relate's full-text ranking in one <code>SEARCH</code>. Your own words use the
        full-text index; a station name you type limits results to alerts linked to that station. Results are network context,
        not step-free route guidance.</p></details>
      <details class="cypher"><summary>${ICON.chevron}<span>The Cypher: hybrid search and graph in one statement</span></summary><pre class="hybrid-q"></pre></details>`;
    this.results = root.querySelector('.results');
    root.querySelector('.chips').addEventListener('click', (e) => {
      const b = e.target.closest('.chip');
      if (b) this.ask(+b.dataset.i, b);
    });
    root.querySelector('.ask').addEventListener('submit', (e) => {
      e.preventDefault();
      const text = e.target.elements.namedItem('q').value.trim();
      if (text) this.typed(text);
    });
  }

  setLiveMode(on, query) {
    this.live = on;
    this.clear();
    this.root.querySelector('.lede').textContent = on
      ? 'Search current MBTA alerts by their words, then follow their stops to other lines riders can walk to.'
      : 'Ask about a disruption in the recorded feed at the replay time, then follow its stops to other lines riders can walk to.';
    this.recordedHow ??= this.root.querySelector('.how').innerHTML;
    this.root.querySelector('.how').innerHTML = on
      ? 'Typed words use the full-text index. The example questions need the recorded vectors and are available in Recorded mode.' : this.recordedHow;
    this.root.querySelector('.chips').hidden = on;
    this.root.querySelectorAll('.chip').forEach((b) => { b.disabled = on; });
    this.root.querySelector('.cypher summary span').textContent = on ? 'The Cypher: words search and graph' : 'The Cypher: hybrid search and graph in one statement';
    this.setQuery(query);
  }

  setQuery(text) { this.root.querySelector('.hybrid-q').textContent = text; }

  async ask(i, btn) {
    if (this.live) return;
    if (btn.classList.contains('on')) { this.clear(); return; }
    this.root.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === btn));
    btn.classList.add('busy');
    const live = this.live;
    const out = await this.hooks.run({ qvec: this.chips[i].emb, text: this.chips[i].label });
    btn.classList.remove('busy');
    if (live !== this.live) return;
    this.show(out, 'by meaning and words');
  }

  async typed(text) {
    this.root.querySelectorAll('.chip').forEach((c) => c.classList.remove('on'));
    const live = this.live;
    let out;
    try { out = await this.hooks.run({ text }); }
    catch { this.results.textContent = 'Alert search could not run. Try again after the next update.'; return; }
    if (live !== this.live) return;
    this.show(out, `by the words "${esc(text)}"`);
  }

  show({ result: res, ms, t, stations = [] }, how) {
    this.res = res;
    const stationNote = stations.length ? ` Station names resolved in the graph: ${stations.map((s) => esc(s.name)).join(', ')}. Only alerts linked there are shown.` : '';
    this.results.innerHTML = (stationNote ? `<p class="meta">${stationNote}</p>` : '') + (res.length
      ? `<p class="meta"><span><b>${res.length}</b> alert${res.length === 1 ? '' : 's'} in force at ${hm(t)} · ranked ${how} · ${ms} ms</span>${!this.live && this.hooks.capturedAt ? `<span class="meta-sub">Alerts as captured at ${hm(this.hooks.capturedAt)}${res.some((r) => r.connected) ? '; alerts with transfer links first' : ''}</span>` : ''}</p>
         <ol class="matches">${res.map((r, j) => this.item(r, j)).join('')}</ol>`
      : `<p class="meta">${stations.length ? 'No alert matches these words at that station' : `No alert in force at ${hm(t)} matches ${how}`}.</p>`);
    this.results.querySelectorAll('.match').forEach((li, j) => {
      li.querySelector('button').addEventListener('click', () => this.select(j));
      li.style.setProperty('--i', j);
    });
    this.hooks.select(null);
  }

  item(r, j) {
    const fams = new Map();
    for (const [, rid] of r.links) { const l = lineOf(rid); fams.set(l.family, rid); }
    const named = [...new Set(r.lines.map((l) => lineOf(l).family))].map((f) => pillHTML(r.lines.find((l) => lineOf(l).family === f), f)).join('');
    const reach = r.stops.length
      ? `${r.stops.length} stop${r.stops.length === 1 ? '' : 's'}${fams.size ? ` · walk to ${[...fams.values()].map((rid) => pillHTML(rid, lineOf(rid).family)).join(' ')}` : ' · no transfer to another line'}`
      : 'names no stop';
    return `<li class="match"><button type="button" aria-pressed="false">
        <span class="m-top"><span class="effect">${esc(EFFECT[r.effect] ?? 'Notice')}</span>${named ? `<span class="m-lines">${named}</span>` : ''}<span class="rank">${j + 1}</span></span>
        <span class="txt">${esc(r.header)}</span>
        <span class="reach">${reach}</span>
      </button><div class="why"></div></li>`;
  }

  select(j) {
    const r = this.res[j];
    this.results.querySelectorAll('.match').forEach((li, k) => {
      li.classList.toggle('on', k === j);
      li.querySelector('button').setAttribute('aria-pressed', String(k === j));
      li.querySelector('.why').innerHTML = '';
    });
    const detail = this.hooks.select(r);
    const li = this.results.querySelectorAll('.match')[j];
    const byLine = new Map();
    for (const [, rid] of r.links) {
      const l = lineOf(rid);
      if (!byLine.has(l.family)) byLine.set(l.family, { rid, at: new Set() });
    }
    for (const [stop, rid] of r.links) byLine.get(lineOf(rid).family).at.add(detail?.stationName(stop) ?? stop);
    const spill = [...byLine].map(([, v]) => `${pillHTML(v.rid, lineOf(v.rid).family)} at ${esc(listJoin([...v.at]))}`);
    li.querySelector('.why').innerHTML =
      (byLine.size
        ? `<p>Affected network: from the stops it names, the graph reaches ${spill.join('; ')}. ${r.trains
          ? `<b>${r.trains}</b> train${r.trains === 1 ? '' : 's'} of those lines leave${r.trains === 1 ? 's' : ''} there in the next hour (predicted, or on the timetable where there is no prediction).`
          : this.live ? 'None of their trains leaves there in the next hour of current predictions.' : 'None of their trains leaves there in the next hour of this recording.'}</p>`
        : r.stops.length ? '<p>None of the stops it names has a transfer to another line.</p>'
        : `<p>It names no stop, only ${r.lines.length ? 'whole lines' : 'nothing the graph holds'}, so there is no transfer to follow.</p>`);
  }

  clear() {
    this.root.querySelectorAll('.chip').forEach((c) => c.classList.remove('on'));
    this.results.innerHTML = '';
    this.res = null;
    this.hooks.select(null);
  }
}
