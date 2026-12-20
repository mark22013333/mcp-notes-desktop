import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, createActions } from '../src/renderer/actions.js';
import { createCodec } from '../src/renderer/markdown.js';
import { replacesPage } from '../src/renderer/model.js';

const codec = createCodec();
const ORIGIN = 'https://notes.example.invalid';
const doc = markdown => codec.toDoc(markdown);
const textDoc = text => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise(r => setTimeout(r, 0));

function page(over = {}) {
  return { id: 'p-1', title: '範例頁', icon: null, url: ORIGIN + '/p/p-1', workspaceId: 'w-1', parentId: null, version: 3, children: [], meta: { id: 'p-1', version: '3' }, markdown: '# 範例\n\n內文', ...over };
}

function harness(responses, { confirm = () => true, logout } = {}) {
  const calls = [];
  const notes = {
    status: async () => ({ signedIn: true, configured: true, persistent: true, origin: ORIGIN }),
    logout: logout ?? (async () => ({ warning: '' })),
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

test('新增頁面期間編輯器唯讀；開新頁的讀取期間冒出未存變更時不換掉目前頁', async () => {
  const read = deferred();
  const { store, actions } = harness({
    readNote: [{ data: page() }, { data: page({ children: [{ id: 'c-1', title: '新' }] }) }, read.promise],
    createNote: [{ data: { id: 'c-1' }, text: '' }]
  });
  await actions.openPage('p-1');
  const creating = actions.createPage({ target: { parentId: 'p-1' }, title: '新' });
  assert.equal(replacesPage(store.get()), true);
  await tick();
  actions.edited();
  read.resolve({ data: page({ id: 'c-1', title: '新', markdown: '新頁' }) });
  assert.equal(await creating, true);
  const s = store.get();
  assert.deepEqual([s.view.page.id, s.view.edit], ['p-1', 'dirty']);
  assert.match(s.activity.text, /未存變更/);
});

const replacing = {
  開頁: { name: 'readNote', reply: () => ({ data: page({ id: 'p-2', markdown: '乙' }) }), run: a => a.openPage('p-2') },
  開資料庫: { name: 'tableRead', reply: () => ({ data: { properties: [], rows: [] } }), run: a => a.openDatabase('db-1') },
  搜尋: { name: 'findNotes', reply: () => ({ data: { pages: [] } }), run: a => a.search('字') }
};

for (const [label, { name, reply, run }] of Object.entries(replacing)) {
  for (const accept of [false, true]) {
    test(label + '的讀取期間冒出未存變更：問過才離開，' + (accept ? '同意後換掉' : '拒絕就留在原頁'), async () => {
      const gate = deferred(), asked = [];
      const responses = { readNote: [{ data: page() }] };
      (responses[name] ??= []).push(gate.promise);
      const { store, actions } = harness(responses, { confirm: t => { asked.push(t); return accept; } });
      await actions.openPage('p-1');
      const pending = run(actions);
      await tick();
      actions.edited();
      gate.resolve(reply());
      await pending;
      assert.equal(asked.length, 1);
      const view = store.get().view;
      assert.equal(view.kind === 'page' && view.page.id === 'p-1', !accept);
      if (!accept) assert.equal(view.edit, 'dirty');
    });
  }
}

for (const accept of [false, true]) {
  test('登出的等待期間冒出未存變更：問過才清掉頁面，' + (accept ? '同意後清掉' : '拒絕就保留內容'), async () => {
    const gate = deferred(), asked = [];
    const { store, actions } = harness({ readNote: [{ data: page() }] }, { logout: () => gate.promise, confirm: t => { asked.push(t); return accept; } });
    await actions.openPage('p-1');
    const pending = actions.logout();
    await tick();
    actions.edited();
    gate.resolve({ warning: '' });
    await pending;
    assert.equal(asked.length, 1);
    assert.equal(store.get().auth, 'signedOut');
    assert.equal(store.get().view.kind, accept ? 'empty' : 'page');
  });
}

const empties = {
  U2060: textDoc('\u2060'), U00AD: textDoc('\u00AD'), U200E: textDoc('\u200E'), U200F: textDoc('\u200F'), U3164: textDoc('\u3164'), U2800: textDoc('\u2800'),
  U034F: textDoc('\u034F'), U115F: textDoc('\u115F'), 混合: textDoc(' \u2060\u00AD\u200B\u3164\u2800 '),
  空待辦: doc('- [ ] '), 空程式碼區塊: doc('```\n```'), 分隔線: doc('---'), 空引言: { type: 'doc', content: [{ type: 'blockquote', content: [{ type: 'paragraph' }] }] }, 空白文件: doc('')
};

test('空白防線以有沒有可見內容為準：不可見字元、空待辦、空程式碼區塊、分隔線都算空', async () => {
  const { calls, store, actions } = harness({ readNote: [{ data: page() }] });
  await actions.openPage('p-1');
  for (const [label, d] of Object.entries(empties)) {
    assert.equal(await actions.append(d), false, label);
    assert.match(store.get().activity.text, /請先輸入/, label);
    actions.edited();
    await actions.save({ doc: d, title: '範例頁' });
    assert.match(store.get().activity.text, /空白/, label);
    assert.equal(store.get().view.edit, 'dirty', label);
  }
  assert.equal(calls.filter(c => c[0] === 'editNote').length, 0);
});

for (const md of ['x', '- [ ] 買', '```\ncode\n```', '![圖](a.png)', '<secret id="s">••••••</secret>', '[連結](' + ORIGIN + '/p/p-9)', '| a |\n| --- |\n| b |']) {
  test('有可見文字或有意義的節點就不算空：' + md.slice(0, 12).replace(/\n/g, ' '), async () => {
    const { calls, actions } = harness({ readNote: [{ data: page({ markdown: '* 星號清單' }) }, { data: page({ markdown: '* 星號清單\n\n' + md }) }], editNote: [{ data: null, text: 'ok' }] });
    await actions.openPage('p-1');
    assert.equal(await actions.append(doc(md)), true);
    assert.equal(calls.filter(c => c[0] === 'editNote').length, 1);
  });
}

test('原頁本身沒有可見內容時，寫回同樣沒有可見內容的文件不被擋', async () => {
  const { calls, actions } = harness({ readNote: [{ data: page({ markdown: '\u2060' }) }, { data: page({ markdown: '新' }) }], editNote: [{ data: null, text: 'ok' }] });
  await actions.openPage('p-1');
  actions.edited();
  await actions.save({ doc: textDoc('\u3164'), title: '範例頁' });
  assert.equal(calls.filter(c => c[0] === 'editNote').length, 1);
});
