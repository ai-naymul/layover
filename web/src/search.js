// Search alerts by meaning. Relate's vector SEARCH ranks the alerts in force at the replay time; the graph then
// follows each one to the stops it names, and through TRANSFER edges to other lines' trains leaving there in the
// next hour. Both halves are one Cypher statement (web/src/cypher/hybrid.cypher).
import { lineOf, pillHTML } from './map.js';
import { hm, listJoin } from './fmt.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const EFFECT = { ACCESSIBILITY_ISSUE: 'Accessibility', STOP_CLOSURE: 'Stop closed', STATION_CLOSURE: 'Station closed', DETOUR: 'Detour',
  REDUCED_SERVICE: 'Reduced service', SIGNIFICANT_DELAYS: 'Delays', NO_SERVICE: 'No service', MODIFIED_SERVICE: 'Service change',
  ADDITIONAL_SERVICE: 'Extra service', STOP_MOVED: 'Stop moved', OTHER_EFFECT: 'Notice', UNKNOWN_EFFECT: 'Notice' };

export class Search {
  constructor(root, chips, hooks) {
    this.root = root;
    this.hooks = hooks;
    this.chips = chips;
    root.innerHTML = `
      <p class="lede">Pick a question. Relate ranks the MBTA alerts in force at the replay time by what they mean, not the words
        they use, then follows the graph from each alert to the other lines it touches. The questions are presets with their
        embeddings worked out in advance, so nothing is downloaded; two of them are off-topic on purpose.</p>
      <div class="chips" role="group" aria-label="Example questions">${chips.map((c, i) => `<button type="button" class="chip" data-i="${i}">${esc(c.label)}</button>`).join('')}</div>
      <div class="results" aria-live="polite"></div>
      <details class="cypher"><summary>The Cypher query (vector search and graph in one statement)</summary><pre class="hybrid-q"></pre></details>`;
    this.results = root.querySelector('.results');
    root.querySelector('.chips').addEventListener('click', (e) => {
      const b = e.target.closest('.chip');
      if (b) this.ask(+b.dataset.i, b);
    });
  }

  setQuery(text) { this.root.querySelector('.hybrid-q').textContent = text; }

  async ask(i, btn) {
    if (btn.classList.contains('on')) { this.clear(); return; }
    this.root.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === btn));
    btn.classList.add('busy');
    const { result: res, ms, t } = await this.hooks.run(this.chips[i].emb);
    btn.classList.remove('busy');
    this.res = res;
    this.results.innerHTML = res.length
      ? `<p class="meta">${res.length} closest alerts in force at ${hm(t)}, ranked by similarity of meaning, ${ms} ms in Relate.</p>
         <ol class="matches">${res.map((r, j) => this.item(r, j)).join('')}</ol>`
      : `<p class="meta">No alert in force at ${hm(t)} matches this question.</p>`;
    this.results.querySelectorAll('.match').forEach((li, j) => {
      li.querySelector('button').addEventListener('click', () => this.select(j));
      li.style.setProperty('--i', j);
    });
    this.hooks.select(null);
  }

  item(r, j) {
    const fams = new Map();
    for (const [, rid] of r.links) { const l = lineOf(rid); fams.set(l.family, rid); }
    const v = Math.max(0.04, Math.min(1, (r.score - 0.78) / 0.16));
    return `<li class="match"><button type="button" aria-pressed="false">
        <span class="sim"><span class="meter"><i style="--v:${v.toFixed(3)}"></i></span><span class="num">${r.score.toFixed(3)}</span>
          <span class="effect">${esc(EFFECT[r.effect] ?? 'Notice')}</span></span>
        <span class="txt">${esc(r.header)}</span>
        <span class="reach">${r.stops.length} stop${r.stops.length === 1 ? '' : 's'}${fams.size
          ? ` · other lines leaving there this hour: ${[...fams.values()].map((rid) => pillHTML(rid, lineOf(rid).family)).join(' ')}` : ' · no other line reached'}</span>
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
      (byLine.size ? `<p>Through transfers, the graph reaches ${spill.join('; ')}: <b>${r.trains}</b> trains of those lines leave there in the next hour.</p>`
        : '<p>None of its stops is a transfer to another line, so the graph stops here.</p>')
      + (detail?.onLines ? `<p class="overlap"><b>${detail.onLines}</b> of the ${detail.total} predicted missed connections start on a line this alert names.</p>` : '');
  }

  clear() {
    this.root.querySelectorAll('.chip').forEach((c) => c.classList.remove('on'));
    this.results.innerHTML = '';
    this.res = null;
    this.hooks.select(null);
  }
}
