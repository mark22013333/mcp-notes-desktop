import 'prosemirror-view/style/prosemirror.css';
import 'prosemirror-tables/style/tables.css';
import 'prosemirror-gapcursor/style/gapcursor.css';
import './style.css';
import { createStore, createActions } from './renderer/actions.js';
import { createCodec, pageExtensions } from './renderer/markdown.js';
import { createPageEditor, createAppendEditor, loadDocument } from './renderer/editor.js';
import { SIDEBAR, clampWidth, storedWidth, keyWidth } from './renderer/sidebar.js';
import { pageHref, hasUnsavedChanges, isBusy, replacesPage, canGoBack, canGoForward } from './renderer/model.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

let editor = null, appendEditor = null, shownPage = null, shownTable = null;
const store = createStore(state => render(state));
const codec = createCodec(pageExtensions());
const actions = createActions({ notes: window.notes, store, codec, confirm: text => window.confirm(text) });

function renderTree(state) {
  const tree = $('tree');
  if (state.auth !== 'signedIn') { tree.replaceChildren(el('p', { className: 'muted', textContent: '登入後載入工作區。' })); return; }
  if (!state.workspaces.length) { tree.replaceChildren(el('p', { className: 'muted', textContent: '尚未載入工作區。' })); return; }
  const current = state.view.kind === 'page' ? state.view.page.id : null;
  const node = (ref, depth, seen) => {
    if (ref.locked) {
      const row = el('div', { className: 'row locked', title: '沒有權限：' + ref.locked }, el('span', { className: 'twisty', textContent: '·' }), el('span', { className: 'node', textContent: (ref.title || ref.id) + '（無權限）', title: (ref.title || ref.id) + '（無權限）' }));
      row.style.paddingLeft = (depth * 14) + 'px';
      return [row];
    }
    const open = state.expanded.has(ref.id);
    const cached = state.pages.get(ref.id);
    const toggle = el('button', { type: 'button', className: 'twisty', textContent: open ? '▾' : '▸', title: open ? '收合' : '展開' });
    toggle.addEventListener('click', () => actions.toggle(ref.id));
    const label = el('button', { type: 'button', className: 'node' + (ref.id === current ? ' selected' : ''), textContent: ref.title || ref.id, title: ref.title || ref.id });
    label.addEventListener('click', () => actions.openPage(ref.id));
    const row = el('div', { className: 'row' }, toggle, label);
    row.style.paddingLeft = (depth * 14) + 'px';
    const out = [row];
    if (open && cached && !seen.has(ref.id)) {
      const next = new Set(seen).add(ref.id);
      if (!cached.children.length) {
        const empty = el('div', { className: 'row muted', textContent: '沒有子頁' });
        empty.style.paddingLeft = ((depth + 1) * 14 + 22) + 'px';
        out.push(empty);
      }
      for (const child of cached.children) out.push(...node(child, depth + 1, next));
    }
    return out;
  };
  tree.replaceChildren(...state.workspaces.map(ws => el('div', { className: 'workspace' },
    workspaceTitle(ws),
    ...ws.pages.flatMap(p => node(p, 0, new Set())))));
}

function workspaceTitle(ws) {
  const add = el('button', { type: 'button', className: 'icon', textContent: '＋', title: '新增頁面' });
  add.setAttribute('aria-label', '在「' + (ws.title || ws.id) + '」新增頁面');
  add.addEventListener('click', () => openCreate({ spaceId: ws.id }, '新增頁面到工作區「' + (ws.title || ws.id) + '」'));
  return el('div', { className: 'ws-title' }, el('span', { textContent: ws.title || ws.id, title: ws.title || ws.id }), add);
}

function renderRecent(state) {
  $('recent-dbs').replaceChildren(...state.recentDatabases.map(db => {
    const b = el('button', { type: 'button', className: 'node' + (state.view.kind === 'database' && state.view.id === db.id ? ' selected' : ''), textContent: db.title, title: db.title });
    b.addEventListener('click', () => actions.openDatabase(db.id));
    return el('div', { className: 'row' }, b);
  }));
}

const STATE_TEXT = { clean: '已同步', dirty: '有未儲存的變更', saving: '儲存中…', stale: '已儲存，但重新載入失敗；請按「重新載入」後再編輯', outdated: '此頁已在伺服器變更，未存的修改無法存回；請先保留需要的內容，再按「重新載入」' };

function renderPage(view, state) {
  if (shownPage !== view.page) {
    shownPage = view.page;
    $('page-icon').textContent = view.page.icon || '';
    $('page-title').value = view.page.title;
    loadDocument(editor, view.page.doc);
    loadDocument(appendEditor, null);
  }
  const locked = replacesPage(state);
  const editable = view.capability.kind === 'replace' && (view.edit === 'clean' || view.edit === 'dirty') && !locked;
  editor.setEditable(editable, false);
  appendEditor.setEditable(!locked, false);
  $('page-title').readOnly = !editable;
  $('append-panel').hidden = view.capability.kind !== 'appendOnly';
  const mustReload = view.edit === 'stale' || view.edit === 'outdated';
  $('save').hidden = view.capability.kind !== 'replace' || mustReload;
  $('reload-page').hidden = !mustReload;
  $('reload-page').disabled = isBusy(state);
  $('new-child').disabled = isBusy(state);
  $('save').disabled = view.edit !== 'dirty' || isBusy(state);
  $('append').disabled = isBusy(state);
  $('page-state').textContent = view.capability.kind === 'replace' ? STATE_TEXT[view.edit] + '　版本 ' + view.page.version : '唯讀：' + view.capability.reason + '，只能在末端附加內容';
}

function renderSearch(view) {
  $('search-heading').textContent = '「' + view.query + '」的搜尋結果';
  $('search-results').replaceChildren(...(view.results.length ? view.results.map(p => {
    const b = el('button', { type: 'button', className: 'result' }, el('strong', { textContent: p.title || p.id }), el('small', { textContent: p.path || '' }), el('span', { textContent: (p.text || '').slice(0, 200) }));
    b.addEventListener('click', () => actions.openPage(p.id));
    return b;
  }) : [el('p', { className: 'muted', textContent: '沒有找到頁面。' })]));
}

function cellEditor(row, p) {
  const value = row.values[p.name] ?? '';
  let input;
  if (p.type === 'select' || p.type === 'status') {
    input = el('select', {}, el('option', { value: '', textContent: '' }), ...p.options.map(o => el('option', { value: o, textContent: o })));
    input.value = p.options.includes(value) ? value : '';
  } else {
    input = el('input', { value, placeholder: p.type === 'date' ? 'YYYY-MM-DD' : '' });
  }
  const shown = input.value;
  input.addEventListener('change', () => editCell(input, shown, { rowId: row.id, property: p.name }));
  input.setAttribute('aria-label', p.name);
  return el('td', {}, input);
}

// 寫入失敗時把儲存格還原成伺服器的值，畫面才不會顯示沒存進去的內容。
async function editCell(input, serverValue, target) {
  if (!(await actions.editCell({ ...target, input: input.value })) && input.isConnected) input.value = serverValue;
}

function renderDatabase(view) {
  $('db-title').textContent = '資料庫 ' + view.id;
  $('db-raw').hidden = !!view.table;
  $('db-raw').textContent = view.table ? '' : '無法辨識資料庫格式，以下是原始回應：\n\n' + view.raw;
  if (shownTable === view.table) return;
  shownTable = view.table;
  if (!view.table) { $('db-table').replaceChildren(); $('row-form').replaceChildren(); return; }
  const { properties, rows } = view.table;
  $('db-table').replaceChildren(
    el('thead', {}, el('tr', {}, el('th', { textContent: '標題' }), ...properties.map(p => el('th', { textContent: p.name, title: p.type })))),
    el('tbody', {}, ...rows.map(row => {
      const title = el('input', { value: row.title, className: 'row-title' });
      title.setAttribute('aria-label', '標題');
      title.addEventListener('change', () => editCell(title, row.title, { rowId: row.id, property: null }));
      const open = el('button', { type: 'button', className: 'icon', textContent: '↗', title: '開啟此列頁面' });
      open.addEventListener('click', () => actions.openPage(row.id));
      return el('tr', {}, el('td', { className: 'title-cell' }, open, title), ...properties.map(p => cellEditor(row, p)));
    })));
  const fields = properties.map(p => {
    const input = p.type === 'select' || p.type === 'status'
      ? el('select', { name: p.name }, el('option', { value: '', textContent: '' }), ...p.options.map(o => el('option', { value: o, textContent: o })))
      : el('input', { name: p.name, placeholder: p.type === 'multi_select' ? '以逗號分隔' : p.type === 'date' ? 'YYYY-MM-DD' : '' });
    return el('label', {}, el('span', { textContent: p.name }), input);
  });
  const title = el('input', { name: '__title', required: true });
  $('row-form').replaceChildren(el('strong', { textContent: '新增一列' }), el('label', {}, el('span', { textContent: '標題' }), title), ...fields, el('button', { type: 'submit', textContent: '新增' }));
}

function render(state) {
  $('connection').textContent = { unconfigured: '未設定', signedOut: '未登入', signedIn: '已授權' }[state.auth];
  $('connection').classList.toggle('online', state.auth === 'signedIn');
  $('login').hidden = state.auth === 'signedIn';
  $('logout').hidden = state.auth !== 'signedIn';
  $('login').disabled = state.auth === 'unconfigured' || isBusy(state);
  $('nav-back').disabled = !canGoBack(state) || isBusy(state);
  $('nav-forward').disabled = !canGoForward(state) || isBusy(state);
  const a = state.activity;
  $('busy').textContent = a.kind === 'pending' ? a.label + '…' : '';
  $('notice').textContent = a.kind === 'failed' ? a.label + '失敗：' + a.text : a.kind === 'info' ? a.text : '';
  $('notice').className = a.kind === 'failed' ? 'error' : a.kind === 'info' ? a.tone : '';
  for (const kind of ['empty', 'page', 'search', 'database', 'failed']) $(kind + '-view').hidden = state.view.kind !== kind;
  if (state.view.kind === 'failed') $('failed-text').textContent = state.view.label + '失敗：' + state.view.text;
  renderTree(state);
  renderRecent(state);
  if (state.view.kind === 'page' && editor) renderPage(state.view, state);
  if (state.view.kind !== 'page') shownPage = null;
  if (state.view.kind === 'search') renderSearch(state.view);
  if (state.view.kind === 'database') renderDatabase(state.view);
  else shownTable = null;
}

function pickPageLink(target, pos) {
  const dialog = $('link-picker');
  const results = $('link-results');
  results.replaceChildren();
  $('link-query').value = '';
  const search = async () => {
    const query = $('link-query').value.trim();
    if (!query) return;
    let pages;
    try { pages = await actions.findPages(query); } catch (e) { results.replaceChildren(el('p', { className: 'error', textContent: String(e.message || e) })); return; }
    results.replaceChildren(...(pages.length ? pages.map(p => {
      const b = el('button', { type: 'button', className: 'result' }, el('strong', { textContent: p.title || p.id }), el('small', { textContent: p.path || '' }));
      b.addEventListener('click', () => {
        dialog.close();
        if (!target.isEditable) { store.dispatch({ type: 'message', text: '編輯器目前無法編輯，頁面連結沒有插入。', tone: 'error' }); return; }
        target.chain().focus().insertContentAt(pos, [{ type: 'text', text: p.title || p.id, marks: [{ type: 'link', attrs: { href: pageHref(store.get().origin, p.id) } }] }, { type: 'text', text: ' ' }]).run();
      });
      return b;
    }) : [el('p', { className: 'muted', textContent: '沒有找到頁面。' })]));
  };
  $('link-form').onsubmit = e => { e.preventDefault(); search(); };
  $('link-cancel').onclick = () => { dialog.close(); target.commands.focus(); };
  dialog.showModal();
  $('link-query').focus();
}

const loadImage = src => window.notes.image(src);

function setupEditors(origin) {
  editor = createPageEditor({
    element: $('editor'), menu: $('slash-menu'), origin, loadImage,
    onUpdate: () => actions.edited(),
    onPageLink: (target, pos) => { if (origin) pickPageLink(target, pos); },
    onNavigate: id => actions.openPage(id)
  });
  appendEditor = createAppendEditor({ element: $('append-editor'), origin, loadImage, onDraft: has => actions.appendDraft(has) });
}

function openCreate(target, label) {
  const dialog = $('create-dialog');
  dialog.target = target;
  $('create-label').textContent = label;
  $('create-title').value = '';
  $('create-error').textContent = '';
  if (!dialog.open) dialog.showModal();
  $('create-title').focus();
}

// ⌥⇧N：目前有開頁就新增到它底下，否則新增到第一個工作區（對話框標出目標）。
function quickCreate() {
  const s = store.get();
  if (s.auth !== 'signedIn') { store.dispatch({ type: 'message', text: '請先登入。', tone: 'error' }); return; }
  if (s.view.kind === 'page') { openCreate({ parentId: s.view.page.id }, '新增子頁面到「' + (s.view.page.title || s.view.page.id) + '」'); return; }
  const ws = s.workspaces[0];
  if (!ws) { store.dispatch({ type: 'message', text: '尚未載入工作區，無法快速新增。', tone: 'error' }); return; }
  openCreate({ spaceId: ws.id }, '新增頁面到工作區「' + (ws.title || ws.id) + '」');
}

const save = () => actions.save({ doc: editor.getJSON(), title: $('page-title').value.trim() });

$('login').addEventListener('click', async () => { await actions.login(); if (store.get().auth === 'signedIn') actions.loadWorkspaces(); });
$('logout').addEventListener('click', () => { if (window.confirm('登出並嘗試撤銷此 App 的授權？')) actions.logout(); });
$('reload-tree').addEventListener('click', () => actions.loadWorkspaces());
$('search-form').addEventListener('submit', e => { e.preventDefault(); actions.search($('search').value); });
$('db-form').addEventListener('submit', e => { e.preventDefault(); actions.openDatabase($('db-input').value); });
$('row-form').addEventListener('submit', e => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  const { __title: title, ...inputs } = data;
  actions.addRow({ title: String(title), inputs }).then(ok => { if (ok) e.target.reset(); });
});
$('page-title').addEventListener('input', () => actions.edited());
$('save').addEventListener('click', save);
$('append').addEventListener('click', async () => { if (await actions.append(appendEditor.getJSON())) { loadDocument(appendEditor, null); actions.appendDraft(false); } });
window.addEventListener('keydown', e => {
  if (!(e.metaKey || e.ctrlKey)) return;
  if (e.key.toLowerCase() === 's') { e.preventDefault(); if (!$('save').hidden && !$('save').disabled) save(); }
  else if (e.shiftKey || e.altKey) return;
  else if (e.code === 'BracketLeft' || e.key === '[') { e.preventDefault(); actions.back(); }
  else if (e.code === 'BracketRight' || e.key === ']') { e.preventDefault(); actions.forward(); }
});
// 滑鼠側鍵：button 3 是上一頁、4 是下一頁。
window.addEventListener('mouseup', e => {
  if (e.button === 3) { e.preventDefault(); actions.back(); }
  else if (e.button === 4) { e.preventDefault(); actions.forward(); }
});
$('nav-back').addEventListener('click', () => actions.back());
$('nav-forward').addEventListener('click', () => actions.forward());
window.addEventListener('beforeunload', e => { if (hasUnsavedChanges(store.get())) e.preventDefault(); });
$('reload-page').addEventListener('click', () => actions.reloadPage());
$('new-child').addEventListener('click', () => { const v = store.get().view; if (v.kind === 'page') openCreate({ parentId: v.page.id }, '新增子頁面到「' + (v.page.title || v.page.id) + '」'); });
$('create-form').addEventListener('submit', async e => {
  e.preventDefault();
  const dialog = $('create-dialog');
  if (!dialog.target) return;
  $('create-error').textContent = '';
  if (await actions.createPage({ target: dialog.target, title: $('create-title').value })) { dialog.close(); return; }
  const a = store.get().activity;
  $('create-error').textContent = a.kind === 'failed' ? a.text : '目前有其他動作進行中，請稍後再試';
});
$('create-cancel').addEventListener('click', () => $('create-dialog').close());
window.notes.onQuick(quickCreate);

// 側欄寬度存在 localStorage，下次啟動沿用；拖曳把手、方向鍵（Shift 加大步距、Home／End）調整，雙擊恢復預設。
// width 是使用者選的寬度，shown 是依視窗寬度夾過的實際寬度：視窗縮小時側欄跟著收窄，放大後回到原本選的寬度。
function setupSidebar() {
  const KEY = 'sidebarWidth';
  const layout = document.querySelector('.layout'), handle = $('side-handle');
  let width = storedWidth(localStorage.getItem(KEY)), shown = width;
  const apply = (w, persist) => {
    width = w;
    shown = clampWidth(w, window.innerWidth);
    layout.style.setProperty('--side-width', shown + 'px');
    handle.setAttribute('aria-valuenow', String(shown));
    handle.setAttribute('aria-valuemax', String(clampWidth(SIDEBAR.max, window.innerWidth)));
    if (persist) localStorage.setItem(KEY, String(w));
  };
  handle.setAttribute('aria-valuemin', String(SIDEBAR.min));
  apply(width, false);
  window.addEventListener('resize', () => apply(width, false));
  handle.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX, start = shown;
    const move = ev => apply(clampWidth(start + ev.clientX - startX, window.innerWidth), false);
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      handle.classList.remove('dragging');
      document.body.classList.remove('resizing');
      apply(width, true);
    };
    handle.classList.add('dragging');
    document.body.classList.add('resizing');
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  });
  handle.addEventListener('keydown', e => {
    const w = keyWidth(shown, e.key, e.shiftKey, window.innerWidth);
    if (w === null) return;
    e.preventDefault();
    apply(w, true);
  });
  handle.addEventListener('dblclick', () => apply(SIDEBAR.initial, true));
}
setupSidebar();

actions.status().then(s => {
  setupEditors(s.origin ?? null);
  if (!s.configured) store.dispatch({ type: 'message', text: '尚未設定本機連線設定，請依 README 操作。', tone: 'error' });
  else if (s.signedIn) actions.loadWorkspaces();
  else store.dispatch({ type: 'message', text: '請先登入。' + (s.persistent ? '' : ' 本機無安全憑證儲存；登入只保留在記憶體。') });
}).catch(e => store.dispatch({ type: 'message', text: String(e.message || e), tone: 'error' }));
render(store.get());
