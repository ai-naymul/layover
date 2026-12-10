// Patch a small template without replacing live buttons, focus, or expanded content.
export function fromHTML(html) {
  const host = document.createElement('div');
  host.innerHTML = html;
  return host.firstElementChild;
}
export function patch(node, next) {
  if (node.nodeType !== next.nodeType || node.nodeName !== next.nodeName) { node.replaceWith(next); return; }
  if (node.nodeType === 3) {
    if (node.nodeValue !== next.nodeValue) node.nodeValue = next.nodeValue;
    return;
  }
  for (const { name } of [...node.attributes]) if (!next.hasAttribute(name)) node.removeAttribute(name);
  for (const { name, value } of next.attributes) if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  // The proof owns its asynchronous graph, hold results, and open <details> state.
  if (node.classList.contains('row-more')) return;
  const old = [...node.childNodes], fresh = [...next.childNodes];
  for (let i = 0; i < Math.max(old.length, fresh.length); i++) {
    if (!fresh[i]) old[i].remove();
    else if (!old[i]) node.appendChild(fresh[i]);
    else patch(old[i], fresh[i]);
  }
}
export function reconcile(parent, nodes) {
  const wanted = new Set(nodes);
  for (const n of [...parent.childNodes]) if (!wanted.has(n)) n.remove();
  let at = parent.firstChild;
  for (const n of nodes) {
    if (n !== at) {
      if (parent.moveBefore && n.parentNode === parent) parent.moveBefore(n, at);
      else parent.insertBefore(n, at);
    }
    at = n.nextSibling;
  }
}
