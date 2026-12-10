// Preserve code while masking strings, quoted names and comments. Do not let
// comment markers inside strings hide clauses that follow them.
export function cypherCode(text) {
  let out = '', i = 0;
  while (i < text.length) {
    const c = text[i], next = text[i + 1];
    if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') { out += ' '; i++; }
    } else if (c === '/' && next === '*') {
      let depth = 1; i += 2; out += ' ';
      while (i < text.length && depth) {
        if (text[i] === '/' && text[i + 1] === '*') { depth++; i += 2; }
        else if (text[i] === '*' && text[i + 1] === '/') { depth--; i += 2; }
        else i++;
      }
      if (depth) throw new Error('Unclosed comment.');
      out += ' ';
    } else if (c === "'" || c === '"' || c === '`') {
      const quote = c; i++; out += ' ';
      let closed = false;
      while (i < text.length) {
        if (text[i] === '\\') { i += 2; continue; }
        if (text[i++] === quote) {
          if (text[i] === quote) { i++; continue; }
          closed = true; break;
        }
      }
      if (!closed) throw new Error('Unclosed quoted text.');
      out += ' ';
    } else { out += c; i++; }
  }
  return out;
}

const WRITES = /\b(CREATE|MERGE|SET|DELETE|DETACH|REMOVE|DROP|LOAD|FOREACH|INSERT|ALTER|RENAME|TRUNCATE|GRANT|DENY|REVOKE|BEGIN|COMMIT|ROLLBACK|USE|COPY|IMPORT|EXPORT|INSTALL|UNINSTALL|ENABLE|DISABLE|START|STOP|TERMINATE|REINDEX|VACUUM|CHECKPOINT|FLUSH)\b/i;
const READ_PROCEDURES = new Set(['dbms.components', 'db.labels', 'db.relationshiptypes', 'db.propertykeys', 'db.indexes', 'db.constraints']);

export function assertReadOnly(text) {
  const code = cypherCode(text).trim().replace(/;\s*$/, '');
  const reject = () => { throw new Error('This drawer is read-only: write clauses and write procedures are not allowed.'); };
  // Clauses and identifiers share spellings in Cypher. Recognize identifier
  // positions rather than banning every occurrence of a word such as Stop.
  const tokens = code.match(/[A-Za-z_]\w*|[^\s]/g) ?? [];
  const expressionStarts = new Set(['RETURN', 'WITH', 'WHERE', 'AND', 'OR', 'BY',
    'AS', 'IN', 'THEN', 'ELSE', 'WHEN', 'NOT', 'DISTINCT', 'CASE']);
  if (!code || code.includes(';')) reject();
  tokens.forEach((token, i) => {
    if (!WRITES.test(token)) return;
    const before = tokens[i - 1], after = tokens[i + 1];
    const identifier = ['.', ':', '|', '$', '(', '[', ',', '=', '<', '>', '+', '-', '*', '/'].includes(before)
      || after === ':' || expressionStarts.has(before?.toUpperCase());
    if (!identifier) reject();
  });
  for (const call of code.matchAll(/\bCALL\s*([^{}]*?)(?=\(|\{|$)/gi)) {
    const proc = call[1].replace(/\s/g, '').toLowerCase();
    if (proc && !READ_PROCEDURES.has(proc)) reject();
    if (!proc && code[call.index + call[0].length] !== '{') reject();
  }
}

export function assertReadPlan(plan) {
  if (!plan?.root) throw new Error('This drawer is read-only: no query plan was available.');
  const visit = (node) => {
    if (/^(Create|Merge|Set|Delete|Detach|Remove|Drop|Insert|Load|Foreach|Alter|Grant|Revoke|Commit|Rollback)/i.test(node.operator)) {
      throw new Error('This drawer is read-only: the plan writes to the graph.');
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(plan.root);
}
