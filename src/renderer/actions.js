import { reduce, initialState, capability, parseTable, toValue, idFromInput, hasUnsavedChanges } from './model.js';
import { load } from './markdown.js';

const message = e => String(e?.message || e).replace(/^Error invoking remote method '[^']+': Error: /, '');

export function createStore(onChange = () => {}) {
  let state = initialState;
  return {
    get: () => state,
    dispatch(action) { state = reduce(state, action); onChange(state, action); }
  };
}

export function createActions({ notes, store, codec, confirm = () => true }) {
  const { dispatch, get } = store;

  async function task(label, fn) {
    if (get().pending) return undefined;
    dispatch({ type: 'pending', label });
    try { return await fn(); }
    catch (e) { dispatch({ type: 'notice', text: message(e), kind: 'error' }); return undefined; }
    finally { dispatch({ type: 'pending', label: null }); }
  }

  const call = (name, args) => notes.call(name, args);
  const leaveOk = () => !hasUnsavedChanges(get()) || confirm('這一頁有尚未儲存的變更，確定離開？');

  async function readPage(id) {
    const r = await call('readNote', { id });
    const page = r.data;
    if (!page || typeof page.markdown !== 'string' || typeof page.id !== 'string') throw new Error('無法辨識頁面格式');
    dispatch({ type: 'pageCached', page });
    return page;
  }

  function show(page) {
    const loaded = load(codec, page.markdown);
    dispatch({ type: 'openPage', page: { ...page, doc: loaded.doc }, capability: capability(page, loaded.lossless && loaded.doc !== null) });
  }

  return {
    async status() {
      const s = await notes.status();
      dispatch({ type: 'status', ...s });
      return s;
    },
    login: () => task('登入中', async () => {
      const r = await notes.login();
      dispatch({ type: 'signedIn' });
      dispatch({ type: 'notice', text: '已連線，共 ' + r.tools.length + ' 項工具。', kind: 'ok' });
    }),
    logout: () => task('登出中', async () => {
      if (!leaveOk()) return;
      const r = await notes.logout();
      dispatch({ type: 'notice', text: r.warning || '已登出。', kind: r.warning ? 'error' : 'ok' });
      dispatch({ type: 'signedOut' });
    }),
    loadWorkspaces: () => task('載入工作區', async () => {
      const r = await call('spaces', {});
      if (!Array.isArray(r.data?.workspaces)) throw new Error('無法辨識工作區清單格式');
      dispatch({ type: 'workspaces', workspaces: r.data.workspaces });
    }),
    toggle: id => task('載入子頁', async () => {
      const opening = !get().expanded.has(id);
      if (opening && !get().pages.has(id)) await readPage(id);
      dispatch({ type: 'toggle', id });
    }),
    openPage: id => {
      if (!leaveOk()) return Promise.resolve();
      return task('讀取頁面', async () => show(await readPage(id)));
    },
    search: query => task('搜尋中', async () => {
      if (!query.trim()) throw new Error('請輸入搜尋文字');
      const r = await call('findNotes', { query });
      dispatch({ type: 'search', query, results: Array.isArray(r.data?.pages) ? r.data.pages : [] });
    }),
    findPages: async query => {
      const r = await call('findNotes', { query });
      return Array.isArray(r.data?.pages) ? r.data.pages : [];
    },
    edited: () => dispatch({ type: 'edited' }),
    save: ({ doc, title }) => {
      const view = get().view;
      if (view.kind !== 'page' || view.capability.kind !== 'replace' || view.edit !== 'dirty') return Promise.resolve();
      return task('儲存中', async () => {
        const content = codec.toMarkdownChecked(doc);
        dispatch({ type: 'saving' });
        const args = { noteId: view.page.id, mode: 'replace', version: view.page.version, content };
        if (title && title !== view.page.title) args.title = title;
        try { await call('editNote', args); }
        catch (e) { dispatch({ type: 'saveFailed' }); throw e; }
        show(await readPage(view.page.id));
        dispatch({ type: 'notice', text: '已儲存。', kind: 'ok' });
      });
    },
    append: doc => {
      const view = get().view;
      if (view.kind !== 'page') return Promise.resolve(false);
      return task('附加中', async () => {
        const content = codec.toMarkdownChecked(doc);
        if (!content.trim()) throw new Error('請先輸入要附加的內容');
        await call('editNote', { noteId: view.page.id, mode: 'append', content });
        show(await readPage(view.page.id));
        dispatch({ type: 'notice', text: '已附加到頁面末端。', kind: 'ok' });
        return true;
      }).then(Boolean);
    },
    openDatabase: input => {
      if (!leaveOk()) return Promise.resolve();
      return task('讀取資料庫', async () => {
        const id = idFromInput(input);
        if (!id) throw new Error('請輸入資料庫 ID 或網址');
        const r = await call('tableRead', { tableId: id, limit: 100 });
        const table = parseTable(r.data);
        dispatch({ type: 'openDatabase', id, title: r.data?.title || id, table, raw: table ? null : (r.text || JSON.stringify(r.data, null, 2) || '') });
      });
    },
    addRow: ({ title, inputs }) => {
      const view = get().view;
      if (view.kind !== 'database' || !view.table) return Promise.resolve();
      return task('新增資料列', async () => {
        if (!title.trim()) throw new Error('請輸入標題');
        const values = {};
        for (const p of view.table.properties) {
          const input = inputs[p.name];
          if (input === undefined || String(input).trim() === '') continue;
          values[p.name] = toValue(p.type, input);
        }
        const args = { tableId: view.id, title: title.trim() };
        if (Object.keys(values).length) args.values = values;
        await call('addRecord', args);
        await reloadTable(view.id);
      });
    },
    editCell: ({ rowId, property, input }) => {
      const view = get().view;
      if (view.kind !== 'database' || !view.table) return Promise.resolve();
      return task('更新儲存格', async () => {
        const args = { recordId: rowId };
        if (property === null) {
          if (!String(input).trim()) throw new Error('標題不可空白');
          args.title = String(input).trim();
        } else {
          const p = view.table.properties.find(x => x.name === property);
          if (!p) throw new Error('找不到欄位');
          args.values = { [p.name]: toValue(p.type, input) };
        }
        await call('editRecord', args);
        await reloadTable(view.id);
      });
    }
  };

  async function reloadTable(id) {
    const r = await call('tableRead', { tableId: id, limit: 100 });
    const table = parseTable(r.data);
    dispatch({ type: 'openDatabase', id, title: r.data?.title || id, table, raw: table ? null : (r.text || '') });
    dispatch({ type: 'notice', text: '已寫入。', kind: 'ok' });
  }
}
