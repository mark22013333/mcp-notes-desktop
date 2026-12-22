import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, createActions } from '../src/renderer/actions.js';
import { createCodec } from '../src/renderer/markdown.js';
import { reduce, initialState, canGoBack, canGoForward } from '../src/renderer/model.js';

const codec = createCodec();
const ORIGIN = 'https://notes.example.invalid';
const P = id => ({ kind: 'page', id });
const D = id => ({ kind: 'database', id });
const visit = (state, entry, via = 'push') => reduce(state, { type: 'visit', entry, via });
const nav = state => ({ back: state.nav.back.map(e => e.id), current: state.nav.current?.id ?? null, forward: state.nav.forward.map(e => e.id) });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise(r => setTimeout(r, 0));

test('開新頁推入歷史；重開目前這頁不推入', () => {
  let s = initialState;
  for (const id of ['a', 'b', 'c']) s = visit(s, P(id));
  s = visit(s, P('c'));
  assert.deepEqual(nav(s), { back: ['a', 'b'], current: 'c', forward: [] });
  assert.deepEqual([canGoBack(s), canGoForward(s)], [true, false]);
});

test('後退與前進在兩個堆疊之間移動，不推入新項目', () => {
  let s = initialState;
  for (const id of ['a', 'b', 'c']) s = visit(s, P(id));
  s = visit(s, P('b'), 'back');
  assert.deepEqual(nav(s), { back: ['a'], current: 'b', forward: ['c'] });
  s = visit(s, P('a'), 'back');
  assert.deepEqual(nav(s), { back: [], current: 'a', forward: ['c', 'b'] });
  assert.equal(canGoBack(s), false);
  s = visit(s, P('b'), 'forward');
  assert.deepEqual(nav(s), { back: ['a'], current: 'b', forward: ['c'] });
});

test('後退之後開新頁會清空 forward', () => {
  let s = initialState;
  for (const id of ['a', 'b']) s = visit(s, P(id));
  s = visit(s, P('a'), 'back');
  s = visit(s, D('x'));
  assert.deepEqual(nav(s), { back: ['a'], current: 'x', forward: [] });
  assert.deepEqual(s.nav.current, D('x'));
});

test('搜尋結果不是歷史項目：後退回到搜尋前那頁', () => {
  let s = visit(visit(initialState, P('a')), null);
  assert.deepEqual(nav(s), { back: ['a'], current: null, forward: [] });
  s = visit(s, P('a'), 'back');
  assert.deepEqual(nav(s), { back: [], current: 'a', forward: [] });
});

function page(id, over = {}) {
  return { id, title: '頁 ' + id, icon: null, url: ORIGIN + '/p/' + id, workspaceId: 'w-1', parentId: null, version: 3, children: [], meta: { id, version: '3' }, markdown: '內文 ' + id, ...over };
}

function harness({ confirm = () => true } = {}) {
  const calls = [], queue = [];
  const notes = {
    call: async (name, args) => {
      calls.push([name, structuredClone(args)]);
      const next = queue.shift();
      if (next === undefined) throw new Error('mock 沒有準備 ' + name + ' 的回應');
      const value = await next;
      if (value instanceof Error) throw value;
      return value;
    }
  };
  const store = createStore();
  const actions = createActions({ notes, store, codec, confirm });
  return { calls, store, actions, respond: (...items) => queue.push(...items) };
}

test('後退與前進重新讀取頁面，不用快取的舊版本', async () => {
  const { calls, store, actions, respond } = harness();
  respond({ data: page('a') }, { data: page('b') }, { data: page('a', { version: 9 }) }, { data: page('b') });
  await actions.openPage('a');
  await actions.openPage('b');
  await actions.back();
  assert.deepEqual([store.get().view.page.id, store.get().view.page.version], ['a', 9]);
  assert.deepEqual(nav(store.get()), { back: [], current: 'a', forward: ['b'] });
  await actions.forward();
  assert.equal(store.get().view.page.id, 'b');
  assert.deepEqual(calls.map(c => c[1].id), ['a', 'b', 'a', 'b']);
});

test('有未存變更時後退先確認；拒絕就留在原頁、歷史不變、不送請求', async () => {
  const asked = [];
  const { calls, store, actions, respond } = harness({ confirm: text => { asked.push(text); return false; } });
  respond({ data: page('a') }, { data: page('b') });
  await actions.openPage('a');
  await actions.openPage('b');
  actions.edited();
  const before = store.get().nav;
  await actions.back();
  assert.equal(asked.length, 1);
  assert.equal(store.get().view.page.id, 'b');
  assert.equal(store.get().view.edit, 'dirty');
  assert.equal(store.get().nav, before);
  assert.equal(calls.length, 2);
});

test('讀取期間才冒出未存變更、完成時拒絕離開：留在原頁，歷史不變', async () => {
  const read = deferred();
  const { store, actions, respond } = harness({ confirm: () => false });
  respond({ data: page('a') }, { data: page('b') }, read.promise);
  await actions.openPage('a');
  await actions.openPage('b');
  const going = actions.back();
  await tick();
  actions.edited();
  read.resolve({ data: page('a') });
  await going;
  assert.deepEqual([store.get().view.page.id, store.get().view.edit], ['b', 'dirty']);
  assert.deepEqual(nav(store.get()), { back: ['a'], current: 'b', forward: [] });
});

test('讀取失敗時歷史停在使用者選的目標，按後退仍能回去', async () => {
  const { store, actions, respond } = harness();
  respond({ data: page('a') }, new Error('Not found'), { data: page('a') }, { data: page('b') });
  await actions.openPage('a');
  await actions.openPage('b');
  assert.equal(store.get().view.kind, 'failed');
  assert.deepEqual(nav(store.get()), { back: ['a'], current: 'b', forward: [] });
  await actions.back();
  assert.equal(store.get().view.page.id, 'a');
  assert.deepEqual(nav(store.get()), { back: [], current: 'a', forward: ['b'] });
  await actions.forward();
  assert.equal(store.get().view.page.id, 'b');
});

test('資料庫也是歷史項目，後退重新查詢', async () => {
  const { calls, store, actions, respond } = harness();
  const table = { data: { properties: [], rows: [] }, text: '' };
  respond(table, { data: page('a') }, table);
  await actions.openDatabase('x');
  await actions.openPage('a');
  await actions.back();
  assert.deepEqual([store.get().view.kind, store.get().view.id], ['database', 'x']);
  assert.deepEqual(calls.map(c => c[0]), ['tableRead', 'readNote', 'tableRead']);
});

test('沒有可去的方向時後退與前進什麼都不做', async () => {
  const { calls, actions } = harness();
  await actions.back();
  await actions.forward();
  assert.equal(calls.length, 0);
});

test('Z → A → 搜尋 → 從結果再開 A：後退回到 Z', async () => {
  const { store, actions, respond } = harness();
  respond({ data: page('z') }, { data: page('a') }, { data: { pages: [{ id: 'a', title: 'A' }] } }, { data: page('a') }, { data: page('z') });
  await actions.openPage('z');
  await actions.openPage('a');
  await actions.search('A');
  await actions.openPage('a');
  assert.deepEqual(nav(store.get()), { back: ['z'], current: 'a', forward: [] });
  await actions.back();
  assert.equal(store.get().view.page.id, 'z');
});

// 隨機走訪：任何時刻往後或往前都會換到不同的位置；current 為 null（搜尋結果）時任何歷史項目都算不同。
test('歷史的兩個堆疊頂端永遠不等於目前位置', () => {
  let seed = 7;
  const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const ids = [P('a'), P('b'), D('a'), P('c')];
  let s = initialState;
  for (let i = 0; i < 5000; i++) {
    const op = rand(4);
    if (op === 0) s = visit(s, ids[rand(ids.length)]);
    else if (op === 1) s = visit(s, null);
    else if (op === 2 && canGoBack(s)) s = visit(s, s.nav.back.at(-1), 'back');
    else if (op === 3 && canGoForward(s)) s = visit(s, s.nav.forward.at(-1), 'forward');
    const { back, current, forward } = s.nav;
    for (const top of [back.at(-1), forward.at(-1)]) {
      if (top && current) assert.ok(top.kind !== current.kind || top.id !== current.id, '第 ' + i + ' 步：' + JSON.stringify(s.nav));
    }
  }
});

test('讀取中按後退不先問離開（與停用的按鈕一致）', async () => {
  const asked = [];
  const read = deferred();
  const { store, actions, respond } = harness({ confirm: text => { asked.push(text); return true; } });
  respond({ data: page('a') }, { data: page('b') }, read.promise);
  await actions.openPage('a');
  await actions.openPage('b');
  actions.edited();
  const going = actions.openPage('c');
  assert.equal(asked.length, 1);
  await actions.back();
  await actions.forward();
  await actions.search('x');
  assert.equal(asked.length, 1);
  read.resolve({ data: page('c') });
  await going;
  assert.equal(store.get().view.page.id, 'c');
});
