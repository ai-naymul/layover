// Minimal DOM for the board's Node tests. Nodes move, rather than clone, on insertion.
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
export class Node {
  constructor(tag = '', text = '') {
    this.nodeType = tag ? 1 : 3; this.nodeName = tag.toUpperCase(); this.nodeValue = text;
    this.childNodes = []; this.attrs = {}; this.style = {}; this.listeners = {};
    this.clientWidth = 364; this.clientHeight = 700; this.scrollTop = 0; this.offsetTop = 0;
    this.dataset = new Proxy({}, { get: (_, k) => this.getAttribute('data-' + k), set: (_, k, v) => { this.setAttribute('data-' + k, v); return true; } });
    this.classList = { add: (...xs) => xs.forEach((x) => this.classList.toggle(x, true)),
      remove: (...xs) => xs.forEach((x) => this.classList.toggle(x, false)),
      contains: (x) => this.className.split(' ').includes(x),
      toggle: (x, on) => { const set = new Set(this.className.split(' ').filter(Boolean)); const yes = on ?? !set.has(x); yes ? set.add(x) : set.delete(x); this.className = [...set].join(' '); return yes; } };
  }
  get className() { return this.attrs.class ?? ''; } set className(v) { this.attrs.class = v; }
  get attributes() { return Object.entries(this.attrs).map(([name, value]) => ({ name, value })); }
  setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; } hasAttribute(k) { return k in this.attrs; }
  get hidden() { return this.hasAttribute('hidden'); } set hidden(on) { on ? this.setAttribute('hidden', '') : this.removeAttribute('hidden'); }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get firstChild() { return this.childNodes[0] ?? null; } get firstElementChild() { return this.children[0] ?? null; }
  get nextSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
  contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
  get isConnected() { return !!this.parentNode; }
  appendChild(n) { return this.insertBefore(n, null); }
  append(...ns) { ns.forEach((n) => this.appendChild(n)); }
  insertBefore(n, before) { if (n === before) return n; n.remove(); const i = before ? this.childNodes.indexOf(before) : this.childNodes.length; this.childNodes.splice(i, 0, n); n.parentNode = this; return n; }
  replaceChildren(...ns) { this.childNodes.forEach((n) => { n.parentNode = null; }); this.childNodes = []; this.append(...ns); }
  replaceWith(n) { this.parentNode.insertBefore(n, this); this.remove(); }
  remove() { if (this.parentNode) { const p = this.parentNode; p.childNodes.splice(p.childNodes.indexOf(this), 1); this.parentNode = null; } }
  addEventListener(k, fn) { this.listeners[k] = fn; }
  matches(s) {
    if (s.startsWith('.')) return this.classList.contains(s.slice(1));
    if (s.startsWith('[')) { const [, k, v] = s.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/) ?? []; return k && (v === undefined ? this.hasAttribute(k) : this.getAttribute(k) === v); }
    return this.nodeName === s.toUpperCase();
  }
  closest(s) { for (let n = this; n; n = n.parentNode) if (n.matches(s)) return n; return null; }
  querySelectorAll(s) {
    const out = [], test = (n) => s.split(',').some((sel) => {
      const bits = sel.trim().match(/\.[\w-]+|\[[^\]]+\]|^[\w-]+/g) ?? [];
      return bits.length && bits.every((b) => n.matches(b));
    });
    const walk = (p) => { for (const n of p.children) { if (test(n)) out.push(n); walk(n); } }; walk(this); return out;
  }
  querySelector(s) { return this.querySelectorAll(s)[0] ?? null; }
  get textContent() { return this.nodeType === 3 ? this.nodeValue : this.childNodes.map((n) => n.textContent).join(''); }
  set textContent(t) { this.replaceChildren(new Node('', String(t))); }
  get innerHTML() { return this.childNodes.map((n) => n.nodeType === 3 ? n.nodeValue : `<${n.nodeName.toLowerCase()}${Object.entries(n.attrs).map(([k,v]) => ` ${k}="${v}"`).join('')}>${n.innerHTML}</${n.nodeName.toLowerCase()}>`).join(''); }
  set innerHTML(html) {
    this.replaceChildren(); const stack = [this];
    for (const token of html.match(/<[^>]+>|[^<]+/g) ?? []) {
      if (token.startsWith('</')) { stack.pop(); continue; }
      if (token.startsWith('<')) {
        const tag = token.match(/^<([\w-]+)/)?.[1]; if (!tag) continue;
        const n = new Node(tag);
        for (const [, k, v, single, bare] of token.slice(tag.length + 1, -1).matchAll(/([^\s=/>]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) n.setAttribute(k, decode(v ?? single ?? bare ?? ''));
        stack.at(-1).appendChild(n);
        if (!/\/$/.test(token.slice(0, -1)) && !['br', 'input', 'hr'].includes(tag)) stack.push(n);
      } else stack.at(-1).appendChild(new Node('', decode(token)));
    }
  }
  getBoundingClientRect() { return { top: 0, left: 0, width: this.clientWidth, height: this.clientHeight }; }
  scrollBy({ top }) { this.scrollTop += top; } scrollIntoView() {}
}
export function installDOM() {
  globalThis.document = { hidden: false, createElement: (tag) => tag === 'canvas'
    ? { getContext: () => ({ measureText: (s) => ({ width: s.length * 7 }) }) }
    : new Node(tag), createElementNS: (_, tag) => new Node(tag) };
  globalThis.ResizeObserver = class { observe() {} unobserve() {} };
  globalThis.CSS = { escape: (s) => s };
  globalThis.matchMedia = () => ({ matches: true });
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
}
export function boardDOM() {
  const list = new Node('ul'); list.html = undefined;
  Object.defineProperty(list, 'html', { get: () => list.innerHTML });
  // the opened connection renders into the detail panel beside the list
  const detail = new Node('aside'); detail.hidden = true;
  const rows = { get: (key) => {
    const n = list.querySelector(`[data-key="${key}"]`);
    if (n) { n.more = detail; n.host = detail.querySelector('.matched-body'); n.open = n.classList.contains('open'); }
    return n;
  } };
  return { list, rows, detail, listeners: list.listeners };
}
