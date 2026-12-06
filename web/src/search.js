// Search alerts by meaning. Relate's vector SEARCH ranks the alerts; the graph then follows each
// one through TRANSFER edges to the other lines it spills onto. Both halves are one Cypher query.
import { lineOf, pillHTML } from './map.js';
import { HYBRID } from './engine.js';
import { listJoin } from './fmt.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pill = (fam) => pillHTML(fam);

export class Search {
  constructor(root, chips, hooks) {
    this.root = root;
    this.hooks = hooks;
    root.innerHTML = `
      <p class="lede">Pick a question. Relate ranks the MBTA's service alerts by what they mean, not the words they use, then follows the graph from each alert to the other lines it spills onto.</p>
      <div class="chips" role="group" aria-label="Example questions">${chips.map((c, i) => `<button type="button" class="chip" data-i="${i}">${esc(c.label)}</button>`).join('')}</div>
      <div class="results" aria-live="polite"></div>
      <details class="cypher"><summary>The Cypher query (vector + graph in one statement)</summary><pre>${esc(HYBRID)}</pre></details>`;
    this.chips = chips;
    this.results = root.querySelector('.results');
    root.querySelector('.chips').addEventListener('click', (e) => {
      const b = e.target.closest('.chip');
      if (b) this.ask(+b.dataset.i, b);
    });
  }

  async ask(i, btn) {
    const chipEls = [...this.root.querySelectorAll('.chip')];
    if (btn.classList.contains('on')) { this.clear(); return; }
    chipEls.forEach((c) => c.classList.toggle('on', c === btn));
    btn.classList.add('busy');
    const t0 = performance.now();
    const res = await this.hooks.run(this.chips[i].emb);
    const ms = Math.round(performance.now() - t0);
    btn.classList.remove('busy');
    this.res = res;
    this.results.innerHTML = `
      <p class="meta">${res.length} closest alerts in ${ms} ms, ranked by similarity of meaning. The ranking does not read dates, so check when each one applies.</p>
      <ol class="matches">${res.map((r, j) => this.item(r, j)).join('')}</ol>`;
    this.results.querySelectorAll('.match').forEach((li, j) => {
      li.querySelector('button').addEventListener('click', () => this.select(j));
      li.style.setProperty('--i', j);
    });
    // open on the strongest match that reaches the map with something to show
    const best = res.findIndex((r) => r.links.length) >= 0 ? res.findIndex((r) => r.links.length) : 0;
    this.select(best);
  }

  item(r, j) {
    const fams = new Map();
    for (const [, rid] of r.links) { const l = lineOf(rid); fams.set(l.family, l.color); }
    const v = Math.max(0.04, Math.min(1, (r.score - 0.78) / 0.16));
    return `<li class="match"><button type="button" aria-pressed="false">
        <span class="sim"><span class="meter"><i style="--v:${v.toFixed(3)}"></i></span><span class="num">${r.score.toFixed(3)}</span></span>
        <span class="txt">${esc(r.header)}</span>
        <span class="reach">${r.stations.length} station${r.stations.length === 1 ? '' : 's'}${fams.size ? ` · spills onto ${[...fams].map(([f, c]) => pill(f, c)).join(' ')}` : ' · no other line reached'}</span>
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
    for (const [station, rid] of r.links) {
      const l = lineOf(rid);
      if (!byLine.has(l.family)) byLine.set(l.family, { color: l.color, at: new Set() });
      byLine.get(l.family).at.add(station);
    }
    const spill = [...byLine].map(([f, v]) => `${pill(f, v.color)} at ${esc(listJoin([...v.at]))}`);
    li.querySelector('.why').innerHTML = byLine.size
      ? `<p>Through transfers, the graph reaches ${spill.join('; ')}: <b>${r.trains}</b> trains connect there in this window.</p>
         ${detail?.overlap ? `<p class="overlap"><b>${detail.overlap}</b> of the ${detail.total} missed connections are at these transfer points.</p>` : ''}`
      : `<p>None of its stations is a transfer point to another line, so the graph stops here.</p>`;
  }

  clear() {
    this.root.querySelectorAll('.chip').forEach((c) => c.classList.remove('on'));
    this.results.innerHTML = '';
    this.res = null;
    this.hooks.select(null);
  }
}
