const REF = /^(\s*)- (.*) \(id: ([^,()\s]+)(?:, ([^()]*))?\)\s*$/;

// 參照行括號裡 id 之後的欄位，例如 `locked: no access`；沒有權限的頁面 readNote 會回 Not found。
function ref(m) {
  const locked = /(?:^|, )locked: ([^,]+)/.exec(m[4] ?? '');
  return locked ? { id: m[3], title: m[2], locked: locked[1].trim() } : { id: m[3], title: m[2] };
}

function parseWorkspaces(text) {
  const workspaces = [];
  for (const line of text.split('\n')) {
    const m = REF.exec(line);
    if (!m) continue;
    const page = ref(m);
    if (!m[1]) workspaces.push({ type: 'workspace', id: page.id, title: page.title, pages: [] });
    else if (workspaces.length) workspaces.at(-1).pages.push(page);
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
    if (inChildren && child) { children.push(ref(child)); continue; }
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

// 附件資訊每行 `key: value`（name、content_type、size、download_url…），同一個 key 以第一次出現為準。
function parseAttachment(text) {
  const info = {};
  for (const line of text.split('\n')) {
    const kv = /^([A-Za-z_][\w-]*):\s?(.*)$/.exec(line.trim());
    if (kv && !Object.hasOwn(info, kv[1])) info[kv[1]] = kv[2].trim();
  }
  return Object.keys(info).length ? info : null;
}

const parsers = { spaces: parseWorkspaces, findNotes: parseSearch, readNote: parsePage, downloadAttachment: parseAttachment };

function parseText(action, text) {
  const parse = parsers[action];
  if (!parse || typeof text !== 'string') return null;
  try { return parse(text); } catch { return null; }
}

module.exports = { parseText, parseWorkspaces, parseSearch, parsePage, parseAttachment };
