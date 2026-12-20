const REF = /^(\s*)- (.*) \(id: ([^,()\s]+)(?:, [^()]*)?\)\s*$/;

function parseWorkspaces(text) {
  const workspaces = [];
  for (const line of text.split('\n')) {
    const m = REF.exec(line);
    if (!m) continue;
    const ref = { id: m[3], title: m[2] };
    if (!m[1]) workspaces.push({ type: 'workspace', ...ref, pages: [] });
    else if (workspaces.length) workspaces.at(-1).pages.push(ref);
  }
  return workspaces.length ? { workspaces } : null;
}

function parseSearch(text) {
  const pages = [];
  for (const line of text.split('\n')) {
    const head = /^- (.+)$/.exec(line);
    if (head) { pages.push({ title: head[1].trim() }); continue; }
    const field = /^\s+([A-Za-z_ ]+): ?(.*)$/.exec(line);
    if (field && pages.length) pages.at(-1)[field[1].trim()] ??= field[2];
  }
  const valid = pages.filter(p => typeof p.id === 'string' && p.id);
  return valid.length ? { pages: valid } : null;
}

function parsePage(text) {
  const open = text.indexOf('<content>'), close = text.lastIndexOf('</content>');
  const title = /^# (.*)$/m.exec(text);
  if (open < 0 || close < open || !title) return null;
  const meta = {}, children = [];
  let inChildren = false;
  for (const line of text.slice(0, open).split('\n').slice(1)) {
    const child = REF.exec(line);
    if (inChildren && child) { children.push({ id: child[3], title: child[2] }); continue; }
    const kv = /^([^:]+?):\s?(.*)$/.exec(line);
    if (!kv) continue;
    inChildren = kv[1] === 'child pages';
    if (!inChildren) meta[kv[1]] = kv[2];
  }
  if (!meta.id) return null;
  const version = /^\d+$/.test(meta.version ?? '') ? Number(meta.version) : null;
  return {
    id: meta.id, title: title[1], icon: meta.icon ?? null, url: meta.url ?? null,
    workspaceId: meta.workspace_id ?? null, parentId: meta.parent_id ?? null,
    version, children, meta,
    markdown: text.slice(open + '<content>'.length, close).replace(/^\n/, '').replace(/\n$/, '')
  };
}

const parsers = { spaces: parseWorkspaces, findNotes: parseSearch, readNote: parsePage };

function parseText(action, text) {
  const parse = parsers[action];
  if (!parse || typeof text !== 'string') return null;
  try { return parse(text); } catch { return null; }
}

module.exports = { parseText, parseWorkspaces, parseSearch, parsePage };
