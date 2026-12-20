export const initialState = {
  auth: 'unconfigured',
  origin: null,
  activity: { kind: 'idle' },
  workspaces: [],
  pages: new Map(),
  expanded: new Set(),
  recentDatabases: [],
  view: { kind: 'empty' },
  nav: { back: [], current: null, forward: [] }
};

export const replace = { kind: 'replace' };
export const appendOnly = reason => ({ kind: 'appendOnly', reason });

const isUnrepresentableMeta = key => key.length > 40 || /markdown/i.test(key);

export function capability(page, lossless) {
  if (!Number.isInteger(page.version)) return appendOnly('伺服器沒有提供版本號');
  if (Object.keys(page.meta ?? {}).some(isUnrepresentableMeta)) return appendOnly('頁面含有 Markdown 無法表達的內容');
  if (!lossless) return appendOnly('編輯器無法無損保留此頁格式');
  return replace;
}

const withView = (state, view) => ({ ...state, view });

// 導覽歷史的項目是 {kind:'page'|'database', id}；current 為 null 表示主區顯示的不是歷史項目（例如搜尋結果）。
const sameEntry = (a, b) => !!a && !!b && a.kind === b.kind && a.id === b.id;
const HISTORY_LIMIT = 100;

function move({ back, current, forward }, entry, via) {
  if (via === 'back' && sameEntry(back.at(-1), entry)) return { back: back.slice(0, -1), current: entry, forward: current ? [...forward, current] : forward };
  if (via === 'forward' && sameEntry(forward.at(-1), entry)) return { back: current ? [...back, current] : back, current: entry, forward: forward.slice(0, -1) };
  return { back: current ? [...back, current].slice(-HISTORY_LIMIT) : back, current: entry, forward: [] };
}

// 不變式：兩個堆疊的頂端都不等於 current，按「←」「→」一定換到另一個位置。
// 經過搜尋（current 為 null）再開回原頁時，頂端會是同一頁，在這裡收掉。
const dropTop = (stack, current) => {
  let end = stack.length;
  while (end > 0 && sameEntry(stack[end - 1], current)) end--;
  return end === stack.length ? stack : stack.slice(0, end);
};

function visit(nav, entry, via) {
  const next = move(nav, entry, via);
  return { back: dropTop(next.back, next.current), current: next.current, forward: dropTop(next.forward, next.current) };
}
const pageView = state => (state.view.kind === 'page' ? state.view : null);

export function reduce(state, action) {
  switch (action.type) {
    case 'status':
      return { ...state, auth: !action.configured ? 'unconfigured' : action.signedIn ? 'signedIn' : 'signedOut', origin: action.origin ?? null };
    case 'signedIn':
      return { ...state, auth: 'signedIn' };
    case 'signedOut':
      return { ...initialState, auth: 'signedOut', origin: state.origin, activity: state.activity, ...(action.keepView ? { view: state.view } : {}) };
    case 'start':
      return state.activity.kind === 'pending' ? state : { ...state, activity: { kind: 'pending', label: action.label, message: null, replacesPage: action.replacesPage === true } };
    case 'message':
      return state.activity.kind === 'pending'
        ? { ...state, activity: { ...state.activity, message: { text: action.text, tone: action.tone ?? '' } } }
        : { ...state, activity: { kind: 'info', text: action.text, tone: action.tone ?? '' } };
    case 'failed':
      return { ...state, activity: { kind: 'failed', label: state.activity.label ?? '', text: action.text } };
    case 'finish': {
      if (state.activity.kind !== 'pending') return state;
      const m = state.activity.message;
      return { ...state, activity: m ? { kind: 'info', text: m.text, tone: m.tone } : { kind: 'idle' } };
    }
    case 'loadFailed':
      return withView(state, { kind: 'failed', label: action.label, text: action.text });
    case 'workspaces':
      return { ...state, workspaces: action.workspaces };
    case 'pageCached': {
      const pages = new Map(state.pages);
      pages.set(action.page.id, action.page);
      return { ...state, pages };
    }
    case 'toggle': {
      const expanded = new Set(state.expanded);
      if (expanded.has(action.id)) expanded.delete(action.id); else expanded.add(action.id);
      return { ...state, expanded };
    }
    case 'openPage':
      return withView(state, { kind: 'page', page: action.page, capability: action.capability, edit: 'clean', draft: false });
    case 'appendDraft': {
      const view = pageView(state);
      return view && view.draft !== action.has ? withView(state, { ...view, draft: action.has }) : state;
    }
    case 'edited': {
      const view = pageView(state);
      if (!view || view.edit !== 'clean' || view.capability.kind !== 'replace') return state;
      return withView(state, { ...view, edit: 'dirty' });
    }
    case 'saving': {
      const view = pageView(state);
      return view && view.edit === 'dirty' ? withView(state, { ...view, edit: 'saving' }) : state;
    }
    case 'saveFailed': {
      const view = pageView(state);
      return view && view.edit === 'saving' ? withView(state, { ...view, edit: 'dirty' }) : state;
    }
    // 已寫入但沒拿到新版本：手上的 version 已過期，必須重新載入才能再編輯。
    case 'savedStale': {
      const view = pageView(state);
      return view && view.edit === 'saving' ? withView(state, { ...view, edit: 'stale' }) : state;
    }
    // 伺服器上的此頁已變更，但畫面上有未存的修改：不覆蓋，也不能用舊 version 存回，只能重新載入。
    case 'pageOutdated': {
      const view = pageView(state);
      return view && view.edit === 'dirty' ? withView(state, { ...view, edit: 'outdated' }) : state;
    }
    case 'expand':
      return state.expanded.has(action.id) ? state : { ...state, expanded: new Set(state.expanded).add(action.id) };
    case 'openDatabase': {
      const recentDatabases = [{ id: action.id, title: action.title }, ...state.recentDatabases.filter(d => d.id !== action.id)].slice(0, 10);
      return { ...withView(state, { kind: 'database', id: action.id, table: action.table, raw: action.raw }), recentDatabases };
    }
    case 'visit':
      return sameEntry(state.nav.current, action.entry) ? state : { ...state, nav: visit(state.nav, action.entry, action.via) };
    case 'search':
      return withView(state, { kind: 'search', query: action.query, results: action.results });
    case 'empty':
      return withView(state, { kind: 'empty' });
    default:
      throw new Error('未知的動作：' + action.type);
  }
}

export const canGoBack = state => state.nav.back.length > 0;
export const canGoForward = state => state.nav.forward.length > 0;

export const isBusy = state => state.activity.kind === 'pending';

export const hasUnsavedChanges = state => state.view.kind === 'page' && (state.view.edit === 'dirty' || state.view.edit === 'saving' || state.view.edit === 'outdated' || state.view.draft === true);

// 進行中的動作完成時會換掉頁面內容（含附加區）：這段時間打的字會被丟掉，畫面要把編輯器設成唯讀。
export const replacesPage = state => state.activity.kind === 'pending' && state.activity.replacesPage;

// 看不見的字元：空白、控制與格式字元（零寬、連字符提示、方向標記、word joiner）、預設忽略的碼點，另加兩個填充字元。
const INVISIBLE = /[\p{White_Space}\p{Z}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u3164\u2800]/u;
const hasVisibleText = text => [...text].some(ch => !INVISIBLE.test(ch));

// 文件沒有任何可見文字，也沒有圖片或密碼這類有意義的節點，就算空（空待辦、空程式碼區塊、只有分隔線都是）。
export function isEmptyDoc(node) {
  if (!node) return true;
  if (node.type === 'secret' || node.type === 'image') return false;
  if (typeof node.text === 'string') return !hasVisibleText(node.text);
  return (node.content ?? []).every(isEmptyDoc);
}

export function pageIdFromHref(href, origin) {
  if (!origin || typeof href !== 'string') return null;
  let url;
  try { url = new URL(href); } catch { return null; }
  if (url.origin !== origin) return null;
  const m = /^\/p\/([^/?#]+)\/?$/.exec(url.pathname);
  return m ? decodeURIComponent(m[1]) : null;
}

export const pageHref = (origin, id) => origin + '/p/' + encodeURIComponent(id);

// createNote 的回應格式未知：先找回應裡唯一一個新的頁面 id，再退回比對重新載入前後的子頁清單；認不出就回 null。
export function createdPageId(response, { origin, exclude, before, after, title }) {
  const usable = id => typeof id === 'string' && id !== '' && !exclude.has(id) && !before?.has(id);
  const found = new Set();
  const add = id => { if (usable(id)) found.add(id); };
  const data = response?.data;
  if (data && typeof data === 'object') {
    add(data.id);
    if (Array.isArray(data.pages)) for (const p of data.pages) add(p?.id);
  }
  const text = typeof response?.text === 'string' ? response.text : '';
  for (const href of text.match(/https?:\/\/[^\s)\]>"'<]+/g) ?? []) add(pageIdFromHref(href.replace(/[.,:;!?]+$/, ''), origin));
  for (const m of text.matchAll(/\(id: ([^,()\s]+)/g)) add(m[1]);
  if (found.size === 1) return [...found][0];
  if (!before || !after) return null;
  const fresh = after.filter(p => usable(p.id));
  const pick = fresh.length > 1 ? fresh.filter(p => p.title === title) : fresh;
  return pick.length === 1 ? pick[0].id : null;
}

const text = v => (v === null || v === undefined ? '' : typeof v === 'string' ? v : Array.isArray(v) ? v.map(text).join(', ') : typeof v === 'object' ? text(v.name ?? v.title ?? v.value ?? JSON.stringify(v)) : String(v));
const CHOICE = new Set(['select', 'status', 'multi_select']);

function parseProperty(name, p) {
  if (!p || typeof p !== 'object' || typeof (p.name ?? name) !== 'string') return null;
  const type = typeof p.type === 'string' ? p.type : 'text';
  const raw = p.options ?? p[type]?.options ?? [];
  const options = Array.isArray(raw) ? raw.map(o => text(o)).filter(Boolean) : [];
  return { name: p.name ?? name, type, options: CHOICE.has(type) ? options : [] };
}

export function parseTable(data) {
  const root = data && typeof data === 'object' ? data : null;
  if (!root) return null;
  const props = root.properties ?? root.schema;
  const list = Array.isArray(props) ? props.map(p => parseProperty(undefined, p)) : props && typeof props === 'object' ? Object.entries(props).map(([k, p]) => parseProperty(k, p)) : null;
  const rowsRaw = root.rows ?? root.results ?? root.records;
  if (!list || list.some(p => !p) || !Array.isArray(rowsRaw)) return null;
  const rows = [];
  for (const r of rowsRaw) {
    if (!r || typeof r !== 'object' || typeof r.id !== 'string') return null;
    const values = r.values && typeof r.values === 'object' ? r.values : {};
    rows.push({ id: r.id, title: text(r.title), url: typeof r.url === 'string' ? r.url : null, values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, text(v)])) });
  }
  return { properties: list.filter(p => p.type !== 'title'), rows };
}

export function toValue(type, input) {
  const s = String(input).trim();
  switch (type) {
    case 'number': {
      if (s === '') return null;
      const n = Number(s);
      if (!Number.isFinite(n)) throw new Error('請輸入數字');
      return n;
    }
    case 'checkbox':
      return s === 'true' || s === '是' || s === '✓';
    case 'multi_select':
      return s ? s.split(/\s*[,，]\s*/).filter(Boolean) : [];
    case 'date':
      if (s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error('日期格式為 YYYY-MM-DD');
      return s || null;
    default:
      return s;
  }
}

export function idFromInput(input) {
  const s = String(input).trim();
  try {
    const url = new URL(s);
    const last = url.pathname.split('/').filter(Boolean).pop();
    return last ? decodeURIComponent(last) : s;
  } catch {
    return s;
  }
}
