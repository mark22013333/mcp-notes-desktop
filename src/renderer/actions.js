import { reduce, initialState, capability, parseTable, toValue, idFromInput, hasUnsavedChanges, isBusy, isEmptyDoc, createdPageId } from './model.js';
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

  async function task(label, fn, { replacesPage = false } = {}) {
    if (isBusy(get())) return undefined;
    dispatch({ type: 'start', label, replacesPage });
    try { const result = await fn(); dispatch({ type: 'finish' }); return result; }
    catch (e) { dispatch({ type: 'failed', text: message(e) }); return undefined; }
  }

  const call = (name, args) => notes.call(name, args);
  const leaveOk = () => !hasUnsavedChanges(get()) || confirm('這一頁有尚未儲存的變更，確定離開？');

  // 會在完成時換掉主區內容的動作，發起時要是已經問過離開（或本來就沒有未存變更），等待期間才冒出的未存變更也得問過。
  // 編輯器在等待期間是唯讀的，這是第二道防線：不能讓任何一個漏掉唯讀的入口無聲丟字。
  function commitGuard() {
    const askedAtStart = hasUnsavedChanges(get());
    return () => {
      if (askedAtStart || leaveOk()) return true;
      dispatch({ type: 'message', text: '已取消，保留目前頁面的未存變更。', tone: 'ok' });
      return false;
    };
  }

  // 開啟失敗時主區換成錯誤檢視，不留著上一頁的「已同步」狀態；歷史仍移到使用者選的目標，按後退能回去。
  // fn 拿到的 commit() 通過守門才移動歷史，拒絕離開時頁面與歷史都不變。
  const opening = (label, entry, via, fn) => task(label, async () => {
    const guard = commitGuard();
    const arrive = () => dispatch({ type: 'visit', entry, via });
    try { await fn(() => guard() && (arrive(), true)); } catch (e) { arrive(); dispatch({ type: 'loadFailed', label, text: message(e) }); }
  }, { replacesPage: true });

  // 讀取中 task 什麼都不會做；先擋下，才不會先問「確定離開？」再沒有動作（與停用的按鈕一致）。
  function go(entry, via) {
    if (isBusy(get()) || !leaveOk()) return Promise.resolve();
    if (entry.kind === 'page') {
      return opening('讀取頁面', entry, via, async commit => {
        const read = await readPage(entry.id);
        if (commit()) show(read);
      });
    }
    return opening('讀取資料庫', entry, via, async commit => {
      const r = await call('tableRead', { tableId: entry.id, limit: 100 });
      const table = parseTable(r.data);
      if (!commit()) return;
      dispatch({ type: 'openDatabase', id: entry.id, title: r.data?.title || entry.id, table, raw: table ? null : (r.text || JSON.stringify(r.data, null, 2) || '') });
    });
  }

  const step = (stack, via) => {
    const target = get().nav[stack].at(-1);
    return target ? go(target, via) : Promise.resolve();
  };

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

  const actions = {
    async status() {
      const s = await notes.status();
      dispatch({ type: 'status', ...s });
      return s;
    },
    login: () => task('登入', async () => {
      const r = await notes.login();
      dispatch({ type: 'signedIn' });
      dispatch({ type: 'message', text: '已連線，共 ' + r.tools.length + ' 項工具。', tone: 'ok' });
    }),
    logout: () => task('登出', async () => {
      if (!leaveOk()) return;
      const guard = commitGuard();
      const r = await notes.logout();
      // 授權已撤銷，拒絕離開時只切換登入狀態，頁面與未存內容留著。
      const keepView = !guard();
      dispatch({ type: 'message', text: r.warning || (keepView ? '已登出，保留目前頁面的未存內容。' : '已登出。'), tone: r.warning ? 'error' : 'ok' });
      dispatch({ type: 'signedOut', keepView });
    }, { replacesPage: true }),
    loadWorkspaces: () => task('載入工作區', async () => {
      const r = await call('spaces', {});
      if (!Array.isArray(r.data?.workspaces)) throw new Error('無法辨識工作區清單格式');
      dispatch({ type: 'workspaces', workspaces: r.data.workspaces });
    }),
    toggle: id => task('展開子頁', async () => {
      const opening = !get().expanded.has(id);
      if (opening && !get().pages.has(id)) await readPage(id);
      dispatch({ type: 'toggle', id });
    }),
    openPage: id => go({ kind: 'page', id }, 'push'),
    back: () => step('back', 'back'),
    forward: () => step('forward', 'forward'),
    search: query => {
      if (isBusy(get()) || !leaveOk()) return Promise.resolve();
      return task('搜尋', async () => {
        if (!query.trim()) throw new Error('請輸入搜尋文字');
        const guard = commitGuard();
        const r = await call('findNotes', { query });
        if (!guard()) return;
        dispatch({ type: 'visit', entry: null, via: 'push' });
        dispatch({ type: 'search', query, results: Array.isArray(r.data?.pages) ? r.data.pages : [] });
      }, { replacesPage: true });
    },
    findPages: async query => {
      const r = await call('findNotes', { query });
      return Array.isArray(r.data?.pages) ? r.data.pages : [];
    },
    edited: () => dispatch({ type: 'edited' }),
    save: ({ doc, title }) => {
      const view = get().view;
      if (view.kind !== 'page' || view.capability.kind !== 'replace' || view.edit !== 'dirty') return Promise.resolve();
      return task('儲存', async () => {
        if (isEmptyDoc(doc) && !isEmptyDoc(view.page.doc)) throw new Error('要寫回的內容是空白，但原頁有內容；為避免整頁被清空，已停止儲存');
        const content = codec.toMarkdownChecked(doc);
        dispatch({ type: 'saving' });
        const args = { noteId: view.page.id, mode: 'replace', version: view.page.version, content };
        if (title && title !== view.page.title) args.title = title;
        try { await call('editNote', args); }
        catch (e) { dispatch({ type: 'saveFailed' }); throw e; }
        try { show(await readPage(view.page.id)); }
        catch (e) {
          dispatch({ type: 'savedStale' });
          dispatch({ type: 'message', text: '已儲存，但重新載入失敗（' + message(e) + '）。請重新載入此頁後再編輯。', tone: 'error' });
          return;
        }
        dispatch({ type: 'message', text: '已儲存。', tone: 'ok' });
      });
    },
    reloadPage: () => {
      const view = get().view;
      return view.kind === 'page' ? actions.openPage(view.page.id) : Promise.resolve();
    },
    append: doc => {
      const view = get().view;
      if (view.kind !== 'page') return Promise.resolve(false);
      return task('附加', async () => {
        if (isEmptyDoc(doc)) throw new Error('請先輸入要附加的內容');
        const content = codec.toMarkdownChecked(doc);
        await call('editNote', { noteId: view.page.id, mode: 'append', content });
        // 已寫入就回報成功讓附加區清空；附加沒有版本保護，讓使用者重送會重複附加。
        try { show(await readPage(view.page.id)); }
        catch (e) {
          dispatch({ type: 'message', text: '已附加，但重新載入失敗（' + message(e) + '），請手動重新整理此頁。', tone: 'error' });
          return true;
        }
        dispatch({ type: 'message', text: '已附加到頁面末端。', tone: 'ok' });
        return true;
      }, { replacesPage: true }).then(Boolean);
    },
    appendDraft: has => dispatch({ type: 'appendDraft', has }),
    createPage: ({ target, title }) => task('新增頁面', async () => {
      const name = String(title).trim();
      if (!name) throw new Error('請輸入頁面標題');
      const parentId = target.parentId ?? target.spaceId;
      const before = childrenOf(target);
      const response = await call('createNote', { ...target, pages: [{ title: name }] });
      let after;
      try { after = await reloadChildren(target); }
      catch (e) {
        dispatch({ type: 'message', text: '已建立「' + name + '」，但重新載入清單失敗（' + message(e) + '）。', tone: 'error' });
        return true;
      }
      const id = createdPageId(response, { origin: get().origin, exclude: new Set([parentId]), before: before && new Set(before.map(p => p.id)), after, title: name });
      if (!id) { dispatch({ type: 'message', text: '已建立「' + name + '」，已重新整理清單，請從側欄開啟。' + outdatedNote(), tone: 'ok' }); return true; }
      const keepCurrent = () => { dispatch({ type: 'message', text: '已建立「' + name + '」。目前頁面有未存變更，未自動開啟。' + outdatedNote(), tone: 'ok' }); return true; };
      if (hasUnsavedChanges(get())) return keepCurrent();
      let created;
      try { created = await readPage(id); }
      catch (e) {
        dispatch({ type: 'message', text: '已建立「' + name + '」，但開啟失敗（' + message(e) + '）。', tone: 'error' });
        return true;
      }
      // 讀取新頁期間才冒出的未存變更（例如對話框被取消後在原頁打字）不能被新頁蓋掉。
      if (hasUnsavedChanges(get())) return keepCurrent();
      dispatch({ type: 'visit', entry: { kind: 'page', id }, via: 'push' });
      show(created);
      dispatch({ type: 'message', text: '已建立並開啟「' + name + '」。', tone: 'ok' });
      return true;
    }, { replacesPage: true }).then(Boolean),
    openDatabase: input => {
      const id = idFromInput(input);
      if (!id) return task('讀取資料庫', async () => { throw new Error('請輸入資料庫 ID 或網址'); });
      return go({ kind: 'database', id }, 'push');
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
        return true;
      }).then(Boolean);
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
        return true;
      }).then(Boolean);
    }
  };
  return actions;

  // 寫入已成功時，重新查詢失敗不能算成寫入失敗，否則使用者重送會重複新增。
  async function reloadTable(id) {
    let r;
    try { r = await call('tableRead', { tableId: id, limit: 100 }); }
    catch (e) {
      dispatch({ type: 'message', text: '已寫入，但重新載入資料表失敗（' + message(e) + '），請重新開啟資料庫。', tone: 'error' });
      return;
    }
    const table = parseTable(r.data);
    dispatch({ type: 'openDatabase', id, title: r.data?.title || id, table, raw: table ? null : (r.text || '') });
    dispatch({ type: 'message', text: '已寫入。', tone: 'ok' });
  }

  function childrenOf({ spaceId, parentId }) {
    if (spaceId) return get().workspaces.find(w => w.id === spaceId)?.pages ?? null;
    return get().pages.get(parentId)?.children ?? null;
  }

  async function reloadChildren({ spaceId, parentId }) {
    if (spaceId) {
      const r = await call('spaces', {});
      if (!Array.isArray(r.data?.workspaces)) throw new Error('無法辨識工作區清單格式');
      dispatch({ type: 'workspaces', workspaces: r.data.workspaces });
      return r.data.workspaces.find(w => w.id === spaceId)?.pages ?? [];
    }
    const page = await readPage(parentId);
    dispatch({ type: 'expand', id: parentId });
    syncShownPage(page);
    return page.children;
  }

  // 新增子頁可能改動父頁的版本或內文；畫面正開著父頁時要跟上，否則之後的 replace 會帶過期的 version。
  function syncShownPage(fresh) {
    const view = get().view;
    if (view.kind !== 'page' || view.page.id !== fresh.id) return;
    if (fresh.version === view.page.version && fresh.markdown === view.page.markdown) return;
    if (view.edit === 'dirty') dispatch({ type: 'pageOutdated' });
    else if (!hasUnsavedChanges(get())) show(fresh);
  }

  function outdatedNote() {
    const view = get().view;
    return view.kind === 'page' && view.edit === 'outdated' ? '此頁已在伺服器變更，請先保留未存的內容，再按「重新載入」。' : '';
  }
}
