import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, createActions } from '../src/renderer/actions.js';
import { createCodec } from '../src/renderer/markdown.js';
import { capability, pageIdFromHref, parseTable, toValue, idFromInput, reduce, initialState, hasUnsavedChanges, replacesPage } from '../src/renderer/model.js';

const codec = createCodec();
const ORIGIN = 'https://notes.example.invalid';

function page(over = {}) {
  return { id: 'p-1', title: '範例頁', icon: null, url: ORIGIN + '/p/p-1', workspaceId: 'w-1', parentId: null, version: 3, children: [], meta: { id: 'p-1', version: '3' }, markdown: '# 範例\n\n內文', ...over };
}

function harness(responses, { confirm = () => true } = {}) {
  const calls = [];
  const notes = {
    status: async () => ({ signedIn: true, configured: true, persistent: true, origin: ORIGIN }),
    call: async (name, args) => {
      calls.push([name, structuredClone(args)]);
      const next = responses[name]?.shift();
      if (next instanceof Error) throw next;
      if (next === undefined) throw new Error('mock 沒有準備 ' + name + ' 的回應');
      return next;
    }
  };
  const store = createStore();
  const actions = createActions({ notes, store, codec, confirm });
  return { calls, store, actions };
}

const doc = markdown => codec.toDoc(markdown);

test('可無損的頁面開成 replace，編輯後儲存帶讀取時版本並重新讀取', async () => {
  const { calls, store, actions } = harness({ readNote: [{ data: page() }, { data: page({ version: 4, markdown: '# 範例\n\n改過' }) }], editNote: [{ data: null, text: 'ok' }] });
  await actions.openPage('p-1');
  assert.deepEqual(store.get().view.capability, { kind: 'replace' });
  assert.equal(store.get().view.edit, 'clean');
  actions.edited();
  assert.equal(store.get().view.edit, 'dirty');
  await actions.save({ doc: doc('# 範例\n\n改過'), title: '新標題' });
  assert.deepEqual(calls[1], ['editNote', { noteId: 'p-1', mode: 'replace', version: 3, content: '# 範例\n\n改過', title: '新標題' }]);
  assert.equal(calls[2][0], 'readNote');
  assert.equal(store.get().view.page.version, 4);
  assert.equal(store.get().view.edit, 'clean');
});

test('儲存失敗回到 dirty、顯示錯誤、不自動重試', async () => {
  const { calls, store, actions } = harness({ readNote: [{ data: page() }], editNote: [new Error('version mismatch')] });
  await actions.openPage('p-1');
  actions.edited();
  await actions.save({ doc: doc('# 範例\n\n改過'), title: '範例頁' });
  assert.equal(store.get().view.edit, 'dirty');
  assert.equal(store.get().activity.kind, 'failed');
  assert.equal(store.get().activity.label, '儲存');
  assert.match(store.get().activity.text, /version mismatch/);
  assert.equal(calls.filter(c => c[0] === 'editNote').length, 1);
  assert.equal('title' in calls[1][1], false);
});

test('開頁失敗換成錯誤檢視，不留上一頁的已同步狀態；下一次成功清掉錯誤', async () => {
  const { store, actions } = harness({ readNote: [{ data: page() }, new Error('Not found, or you have no access to it.'), { data: page({ id: 'p-3', version: 0, markdown: '', title: '(untitled)' }) }] });
  await actions.openPage('p-1');
  await actions.openPage('p-locked');
  assert.deepEqual(store.get().view, { kind: 'failed', label: '讀取頁面', text: 'Not found, or you have no access to it.' });
  assert.equal(store.get().activity.kind, 'idle');
  await actions.openPage('p-3');
  assert.deepEqual([store.get().view.kind, store.get().view.edit, store.get().view.capability.kind], ['page', 'clean', 'replace']);
  assert.equal(store.get().activity.kind, 'idle');
});

test('展開失敗顯示帶動作名稱的錯誤，下一個動作開始時清除', async () => {
  const { store, actions } = harness({ readNote: [new Error('Not found'), { data: page() }] });
  await actions.toggle('p-x');
  assert.deepEqual(store.get().activity, { kind: 'failed', label: '展開子頁', text: 'Not found' });
  await actions.openPage('p-1');
  assert.equal(store.get().activity.kind, 'idle');
});

test('未編輯（clean）時不送出 replace', async () => {
  const { calls, actions } = harness({ readNote: [{ data: page() }] });
  await actions.openPage('p-1');
  await actions.save({ doc: doc('# 範例\n\n內文'), title: '範例頁' });
  assert.equal(calls.length, 1);
});

test('有損頁面變 appendOnly，不可 replace，只能附加', async () => {
  const lossy = page({ markdown: '* 星號清單' });
  const { calls, store, actions } = harness({ readNote: [{ data: lossy }, { data: page({ version: 4, markdown: '* 星號清單\n\n附加' }) }], editNote: [{ data: null, text: 'ok' }] });
  await actions.openPage('p-1');
  assert.deepEqual(store.get().view.capability, { kind: 'appendOnly', reason: '編輯器無法無損保留此頁格式' });
  actions.edited();
  assert.equal(store.get().view.edit, 'clean');
  await actions.save({ doc: doc('改壞'), title: 'x' });
  assert.equal(calls.length, 1);
  assert.equal(await actions.append(doc('附加')), true);
  assert.deepEqual(calls[1], ['editNote', { noteId: 'p-1', mode: 'append', content: '附加' }]);
  assert.equal(calls[2][0], 'readNote');
});

test('version 為 null 或 meta 標示無法表達時為 appendOnly', () => {
  assert.equal(capability(page({ version: null }), true).kind, 'appendOnly');
  assert.equal(capability(page({ meta: { ['This page contains content that cannot be represented in markdown and will be lost']: 'true' } }), true).kind, 'appendOnly');
  assert.equal(capability(page(), true).kind, 'replace');
});

test('有未存變更時離開頁面要確認，取消就留在原頁', async () => {
  const { calls, store, actions } = harness({ readNote: [{ data: page() }] }, { confirm: () => false });
  await actions.openPage('p-1');
  actions.edited();
  await actions.openPage('p-2');
  await actions.search('範例');
  await actions.openDatabase('t-1');
  assert.equal(store.get().view.page.id, 'p-1');
  assert.equal(calls.length, 1);
});

const tableData = {
  title: '任務',
  properties: { 名稱: { type: 'title' }, 狀態: { type: 'status', options: [{ name: '待辦' }, { name: '完成' }] }, 標籤: { type: 'multi_select', options: [{ name: '甲' }, { name: '乙' }] }, 點數: { type: 'number' }, 到期: { type: 'date' } },
  rows: [{ id: 'r-1', title: '第一筆', url: ORIGIN + '/p/r-1', values: { 狀態: '待辦', 標籤: ['甲'], 點數: 2 } }]
};

test('資料庫：解析欄位與資料列，記入最近開啟', async () => {
  const { store, actions } = harness({ tableRead: [{ data: tableData }] });
  await actions.openDatabase(ORIGIN + '/db/t-1');
  const view = store.get().view;
  assert.equal(view.kind, 'database');
  assert.equal(view.id, 't-1');
  assert.deepEqual(view.table.properties.map(p => [p.name, p.type]), [['狀態', 'status'], ['標籤', 'multi_select'], ['點數', 'number'], ['到期', 'date']]);
  assert.deepEqual(view.table.properties[0].options, ['待辦', '完成']);
  assert.deepEqual(view.table.rows[0].values, { 狀態: '待辦', 標籤: '甲', 點數: '2' });
  assert.deepEqual(store.get().recentDatabases, [{ id: 't-1', title: '任務' }]);
});

test('資料庫：新增列依欄位型別轉換值，寫入後重新查詢', async () => {
  const { calls, actions } = harness({ tableRead: [{ data: tableData }, { data: tableData }], addRecord: [{ data: null, text: 'ok' }] });
  await actions.openDatabase('t-1');
  await actions.addRow({ title: ' 新任務 ', inputs: { 狀態: '完成', 標籤: '甲, 乙', 點數: '5', 到期: '2026-01-31', 不存在: 'x' } });
  assert.deepEqual(calls[1], ['addRecord', { tableId: 't-1', title: '新任務', values: { 狀態: '完成', 標籤: ['甲', '乙'], 點數: 5, 到期: '2026-01-31' } }]);
  assert.equal(calls[2][0], 'tableRead');
});

test('資料庫：編輯儲存格與標題走 editRecord', async () => {
  const { calls, actions } = harness({ tableRead: [{ data: tableData }, { data: tableData }, { data: tableData }], editRecord: [{ data: null, text: 'ok' }, { data: null, text: 'ok' }] });
  await actions.openDatabase('t-1');
  await actions.editCell({ rowId: 'r-1', property: '狀態', input: '完成' });
  await actions.editCell({ rowId: 'r-1', property: null, input: '改名' });
  assert.deepEqual(calls[1], ['editRecord', { recordId: 'r-1', values: { 狀態: '完成' } }]);
  assert.deepEqual(calls[3], ['editRecord', { recordId: 'r-1', title: '改名' }]);
});

test('資料庫：無法辨識的回應保留原始文字', async () => {
  const { store, actions } = harness({ tableRead: [{ data: null, text: '純文字回應' }] });
  await actions.openDatabase('t-9');
  assert.equal(store.get().view.table, null);
  assert.equal(store.get().view.raw, '純文字回應');
});

test('欄位值轉換拒絕錯誤格式', () => {
  assert.throws(() => toValue('number', 'abc'), /數字/);
  assert.throws(() => toValue('date', '2026/1/1'), /YYYY-MM-DD/);
  assert.equal(toValue('checkbox', 'true'), true);
  assert.equal(parseTable({ properties: [], rows: [{ title: '缺 id' }] }), null);
  assert.equal(parseTable({ properties: [{ name: 'A', type: 'text' }], rows: [] }).properties[0].name, 'A');
});

test('頁面連結只認同 origin 的 /p/<id>', () => {
  assert.equal(pageIdFromHref(ORIGIN + '/p/abc-1', ORIGIN), 'abc-1');
  assert.equal(pageIdFromHref('https://other.example.invalid/p/abc', ORIGIN), null);
  assert.equal(pageIdFromHref(ORIGIN + '/x/abc', ORIGIN), null);
  assert.equal(pageIdFromHref('javascript:alert(1)', ORIGIN), null);
  assert.equal(idFromInput(' ' + ORIGIN + '/p/abc '), 'abc');
});

test('原頁有內容、寫回內容是空白時拒絕送出 replace', async () => {
  const { calls, store, actions } = harness({ readNote: [{ data: page() }] });
  await actions.openPage('p-1');
  actions.edited();
  await actions.save({ doc: doc(''), title: '範例頁' });
  await actions.save({ doc: doc('  \n\n'), title: '範例頁' });
  assert.equal(calls.filter(c => c[0] === 'editNote').length, 0);
  assert.equal(store.get().view.edit, 'dirty');
  assert.equal(store.get().activity.kind, 'failed');
  assert.match(store.get().activity.text, /空白/);
});

test('原本就是空白的頁面可以存成空白以外的內容，也可以維持空白', async () => {
  const { calls, actions } = harness({ readNote: [{ data: page({ markdown: '', version: 0 }) }, { data: page({ markdown: '', version: 1 }) }], editNote: [{ data: null, text: 'ok' }] });
  await actions.openPage('p-1');
  actions.edited();
  await actions.save({ doc: doc(''), title: '新標題' });
  assert.deepEqual(calls[1], ['editNote', { noteId: 'p-1', mode: 'replace', version: 0, content: '', title: '新標題' }]);
});

test('replace 成功但重新讀取失敗：顯示已儲存、不卡在儲存中、要重新載入才能再編輯', async () => {
  const { calls, store, actions } = harness({ readNote: [{ data: page() }, new Error('timeout'), { data: page({ version: 4, markdown: '# 範例\n\n改過' }) }], editNote: [{ data: null, text: 'ok' }] });
  await actions.openPage('p-1');
  actions.edited();
  await actions.save({ doc: doc('# 範例\n\n改過'), title: '範例頁' });
  const s = store.get();
  assert.equal(s.view.edit, 'stale');
  assert.equal(hasUnsavedChanges(s), false);
  assert.equal(s.activity.kind, 'info');
  assert.match(s.activity.text, /已儲存，但重新載入失敗/);
  actions.edited();
  await actions.save({ doc: doc('# 範例\n\n再改'), title: '範例頁' });
  assert.equal(calls.filter(c => c[0] === 'editNote').length, 1);
  await actions.reloadPage();
  assert.deepEqual([store.get().view.edit, store.get().view.page.version], ['clean', 4]);
});

test('append 成功但重新讀取失敗：回報已附加（讓附加區清空），不顯示附加失敗', async () => {
  const lossy = page({ markdown: '* 星號清單' });
  const { calls, store, actions } = harness({ readNote: [{ data: lossy }, new Error('timeout')], editNote: [{ data: null, text: 'ok' }] });
  await actions.openPage('p-1');
  assert.equal(await actions.append(doc('附加')), true);
  assert.equal(calls.filter(c => c[0] === 'editNote').length, 1);
  assert.equal(store.get().activity.kind, 'info');
  assert.match(store.get().activity.text, /已附加，但重新載入失敗/);
});

test('附加區有未送出的草稿時離開頁面要確認', async () => {
  const asked = [];
  const { calls, store, actions } = harness({ readNote: [{ data: page({ markdown: '* 星號清單' }) }] }, { confirm: t => { asked.push(t); return false; } });
  await actions.openPage('p-1');
  actions.appendDraft(true);
  assert.equal(hasUnsavedChanges(store.get()), true);
  await actions.openPage('p-2');
  assert.equal(asked.length, 1);
  assert.equal(calls.length, 1);
  actions.appendDraft(false);
  assert.equal(hasUnsavedChanges(store.get()), false);
});

test('資料庫：新增列與編輯儲存格回報成敗，讓畫面只在成功時清空表單', async () => {
  const { calls, actions } = harness({ tableRead: [{ data: tableData }, { data: tableData }], addRecord: [{ data: null, text: 'ok' }], editRecord: [new Error('rejected')] });
  await actions.openDatabase('t-1');
  assert.equal(await actions.addRow({ title: '新任務', inputs: { 點數: 'abc' } }), false);
  assert.equal(calls.filter(c => c[0] === 'addRecord').length, 0);
  assert.equal(await actions.addRow({ title: '新任務', inputs: { 點數: '1' } }), true);
  assert.equal(await actions.editCell({ rowId: 'r-1', property: '狀態', input: '完成' }), false);
});

test('資料庫：寫入成功但重新查詢失敗仍回報成功並提示重新載入', async () => {
  const { store, actions } = harness({ tableRead: [{ data: tableData }, new Error('timeout')], addRecord: [{ data: null, text: 'ok' }] });
  await actions.openDatabase('t-1');
  assert.equal(await actions.addRow({ title: '新任務', inputs: {} }), true);
  assert.equal(store.get().activity.kind, 'info');
  assert.match(store.get().activity.text, /已寫入，但重新載入資料表失敗/);
});

const spaces = pages => ({ data: { workspaces: [{ type: 'workspace', id: 'w-1', title: '工作區', pages }] } });

test('新增頁面：在工作區下新增，從重新載入的清單找到唯一的新頁並開啟', async () => {
  const { calls, store, actions } = harness({
    spaces: [spaces([{ id: 'p-1', title: '舊頁' }]), spaces([{ id: 'p-1', title: '舊頁' }, { id: 'p-new', title: '新頁' }])],
    createNote: [{ data: null, text: '無法辨識的回應' }],
    readNote: [{ data: page({ id: 'p-new', title: '新頁', markdown: '' }) }]
  });
  await actions.loadWorkspaces();
  assert.equal(await actions.createPage({ target: { spaceId: 'w-1' }, title: ' 新頁 ' }), true);
  assert.deepEqual(calls[1], ['createNote', { spaceId: 'w-1', pages: [{ title: '新頁' }] }]);
  assert.deepEqual(calls.map(c => c[0]), ['spaces', 'createNote', 'spaces', 'readNote']);
  assert.equal(store.get().view.page.id, 'p-new');
});

test('新增子頁面：回應裡有唯一一個頁面網址就開它，並展開父頁', async () => {
  const { calls, store, actions } = harness({
    readNote: [{ data: page() }, { data: page({ children: [{ id: 'c-9', title: '子頁' }] }) }, { data: page({ id: 'c-9', title: '子頁', parentId: 'p-1', markdown: '' }) }],
    createNote: [{ data: null, text: 'Created 1 page under ' + ORIGIN + '/p/p-1:\n- 子頁 ' + ORIGIN + '/p/c-9' }]
  });
  await actions.openPage('p-1');
  assert.equal(await actions.createPage({ target: { parentId: 'p-1' }, title: '子頁' }), true);
  assert.deepEqual(calls[1], ['createNote', { parentId: 'p-1', pages: [{ title: '子頁' }] }]);
  assert.equal(calls[3][1].id, 'c-9');
  assert.equal(store.get().view.page.id, 'c-9');
  assert.equal(store.get().expanded.has('p-1'), true);
});

test('新增頁面：認不出新頁 id 時只重新整理清單並提示，不亂開', async () => {
  const { calls, store, actions } = harness({
    spaces: [spaces([]), spaces([{ id: 'a', title: '甲' }, { id: 'b', title: '乙' }])],
    createNote: [{ data: null, text: 'ok' }]
  });
  await actions.loadWorkspaces();
  assert.equal(await actions.createPage({ target: { spaceId: 'w-1' }, title: '丙' }), true);
  assert.equal(calls.some(c => c[0] === 'readNote'), false);
  assert.equal(store.get().view.kind, 'empty');
  assert.match(store.get().activity.text, /已建立/);
});

test('新增頁面：目前頁面有未存變更時不自動開新頁', async () => {
  const { calls, store, actions } = harness({
    readNote: [{ data: page() }, { data: page({ children: [{ id: 'c-1', title: '新' }] }) }],
    createNote: [{ data: { id: 'c-1' }, text: '' }]
  });
  await actions.openPage('p-1');
  actions.edited();
  assert.equal(await actions.createPage({ target: { parentId: 'p-1' }, title: '新' }), true);
  assert.equal(calls.length, 3);
  assert.deepEqual([store.get().view.page.id, store.get().view.edit], ['p-1', 'dirty']);
  assert.match(store.get().activity.text, /未存變更/);
});

test('新增頁面：標題空白或寫入失敗回報失敗', async () => {
  const { calls, actions } = harness({ createNote: [new Error('已取消寫入')] });
  assert.equal(await actions.createPage({ target: { spaceId: 'w-1' }, title: '  ' }), false);
  assert.equal(calls.length, 0);
  assert.equal(await actions.createPage({ target: { spaceId: 'w-1' }, title: '新' }), false);
});

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const textDoc = text => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

test('讀取新頁期間標成「會換掉頁面內容」，讓畫面把編輯器設成唯讀；展開側欄不算', async () => {
  const next = deferred(), child = deferred();
  const { store, actions } = harness({ readNote: [{ data: page() }, next.promise, child.promise] });
  await actions.openPage('p-1');
  assert.equal(replacesPage(store.get()), false);
  const opening = actions.openPage('p-2');
  assert.equal(replacesPage(store.get()), true);
  next.resolve({ data: page({ id: 'p-2', markdown: '乙' }) });
  await opening;
  assert.deepEqual([replacesPage(store.get()), store.get().view.page.id], [false, 'p-2']);
  const expanding = actions.toggle('c-1');
  assert.equal(replacesPage(store.get()), false);
  child.resolve({ data: page({ id: 'c-1' }) });
  await expanding;
});

test('附加送出期間也標成會換掉頁面內容（附加區會在重新載入後清空）', async () => {
  const write = deferred();
  const { store, actions } = harness({ readNote: [{ data: page({ markdown: '* 星號清單' }) }, { data: page({ markdown: '* 星號清單\n\n附加' }) }], editNote: [write.promise] });
  await actions.openPage('p-1');
  const appending = actions.append(doc('附加'));
  assert.equal(replacesPage(store.get()), true);
  write.resolve({ data: null, text: 'ok' });
  assert.equal(await appending, true);
  assert.equal(replacesPage(store.get()), false);
});

test('空白防線把零寬字元與 NBSP 也視為空白', async () => {
  const { calls, store, actions } = harness({ readNote: [{ data: page({ markdown: '* 星號清單' }) }, { data: page() }] });
  await actions.openPage('p-1');
  for (const text of ['\u200B', '\u200C\u200D', ' \u200B\u00A0 ']) {
    assert.equal(await actions.append(textDoc(text)), false);
    assert.match(store.get().activity.text, /請先輸入/, JSON.stringify(text));
  }
  await actions.openPage('p-1');
  for (const text of ['\u200B', '\u200C\u200D', ' \u200B\u00A0 ', '\uFEFF', '\u00A0']) {
    actions.edited();
    await actions.save({ doc: textDoc(text), title: '範例頁' });
    assert.equal(store.get().view.edit, 'dirty');
  }
  for (const text of ['\u200B', '\u200C\u200D', ' \u200B\u00A0 ']) {
    await actions.save({ doc: textDoc(text), title: '範例頁' });
    assert.match(store.get().activity.text, /空白/, JSON.stringify(text));
  }
  assert.equal(calls.filter(c => c[0] === 'editNote').length, 0);
});

test('在目前頁新增子頁後父頁版本變了：沒有未存變更就重新載入父頁', async () => {
  const { store, actions } = harness({
    readNote: [{ data: page() }, { data: page({ version: 4, markdown: '# 範例\n\n內文\n\n[新](' + ORIGIN + '/p/c-1)', children: [{ id: 'c-1', title: '新' }, { id: 'c-2', title: '新' }] }) }],
    createNote: [{ data: null, text: 'ok' }]
  });
  await actions.openPage('p-1');
  // 兩個同名的新子頁：認不出是哪一個，不會自動開子頁，留在父頁。
  assert.equal(await actions.createPage({ target: { parentId: 'p-1' }, title: '新' }), true);
  const view = store.get().view;
  assert.deepEqual([view.page.id, view.page.version, view.edit], ['p-1', 4, 'clean']);
  assert.match(view.page.markdown, /c-1/);
});

test('在目前頁新增子頁後父頁版本變了：有未存變更就不覆蓋，改成需要重新載入，離開仍要確認', async () => {
  const asked = [];
  const { calls, store, actions } = harness({
    readNote: [{ data: page() }, { data: page({ version: 4, children: [{ id: 'c-1', title: '新' }] }) }, { data: page({ version: 4 }) }],
    createNote: [{ data: { id: 'c-1' }, text: '' }],
    editNote: []
  }, { confirm: t => { asked.push(t); return true; } });
  await actions.openPage('p-1');
  actions.edited();
  assert.equal(await actions.createPage({ target: { parentId: 'p-1' }, title: '新' }), true);
  let s = store.get();
  assert.deepEqual([s.view.page.id, s.view.page.version, s.view.edit], ['p-1', 3, 'outdated']);
  assert.equal(hasUnsavedChanges(s), true);
  assert.match(s.activity.text, /重新載入/);
  actions.edited();
  await actions.save({ doc: doc('# 範例\n\n改過'), title: '範例頁' });
  assert.equal(calls.filter(c => c[0] === 'editNote').length, 0);
  await actions.reloadPage();
  s = store.get();
  assert.equal(asked.length, 1);
  assert.deepEqual([s.view.page.version, s.view.edit], [4, 'clean']);
});

test('reducer 拒絕未知動作，登出清掉頁面狀態', () => {
  assert.throws(() => reduce(initialState, { type: 'nope' }));
  const s = reduce({ ...initialState, auth: 'signedIn', view: { kind: 'search', query: 'a', results: [] } }, { type: 'signedOut' });
  assert.deepEqual([s.auth, s.view.kind], ['signedOut', 'empty']);
});
