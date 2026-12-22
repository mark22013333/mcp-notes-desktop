const test = require('node:test');
const assert = require('node:assert/strict');
const { parseText } = require('../src/text-format.cjs');

const WORKSPACES = [
  '- 研發部 (id: ws-1, kind: team)',
  '  - 週會紀錄 (id: p-1)',
  '  - 規格 (草稿) (id: p-2)',
  '- 個人 (id: ws-2, kind: private)',
  '  - (untitled) (id: p-3)',
  '  - 鎖住的頁 (id: p-4, locked: no access)',
  ''
].join('\n');

const SEARCH = [
  '- 📚 讀書會 (第一季)',
  '  id: p-10',
  '  url: https://notes.example.invalid/p/p-10',
  '  path: 研發部 / 週會',
  '  text: …提到 key: value 的格式…',
  '- 沒有 id 的雜訊',
  '  url: https://notes.example.invalid/p/x'
].join('\n');

const PAGE = [
  '# 讀書會 (第一季)',
  'icon: 📚',
  'id: p-10',
  'url: https://notes.example.invalid/p/p-10',
  'workspace_id: ws-1',
  'parent_id: p-1',
  'access: edit',
  'version: 42',
  'updated: 2026-01-02T03:04:05.000Z by 範例',
  'child pages:',
  '- 第一週 (id: c-1)',
  '- 第二週 (筆記) (id: c-2)',
  '- 主管區 (id: c-3, locked: no access)',
  '',
  '<content>',
  '### 章節',
  '',
  '[📝 第一週](https://notes.example.invalid/p/c-1)',
  '</content>',
  ''
].join('\n');

test('workspace list nests top-level pages under their workspace', () => {
  assert.deepEqual(parseText('spaces', WORKSPACES), { workspaces: [
    { type: 'workspace', id: 'ws-1', title: '研發部', pages: [{ id: 'p-1', title: '週會紀錄' }, { id: 'p-2', title: '規格 (草稿)' }] },
    { type: 'workspace', id: 'ws-2', title: '個人', pages: [{ id: 'p-3', title: '(untitled)' }, { id: 'p-4', title: '鎖住的頁', locked: 'no access' }] }
  ] });
});

test('search hits keep every field and drop entries without an id', () => {
  assert.deepEqual(parseText('findNotes', SEARCH), { pages: [{
    title: '📚 讀書會 (第一季)', id: 'p-10', url: 'https://notes.example.invalid/p/p-10',
    path: '研發部 / 週會', text: '…提到 key: value 的格式…'
  }] });
});

test('page exposes version, children and the markdown inside <content>', () => {
  const page = parseText('readNote', PAGE);
  assert.equal(page.title, '讀書會 (第一季)');
  assert.equal(page.version, 42);
  assert.equal(page.parentId, 'p-1');
  assert.equal(page.meta.updated, '2026-01-02T03:04:05.000Z by 範例');
  assert.deepEqual(page.children, [{ id: 'c-1', title: '第一週' }, { id: 'c-2', title: '第二週 (筆記)' }, { id: 'c-3', title: '主管區', locked: 'no access' }]);
  assert.equal(page.markdown, '### 章節\n\n[📝 第一週](https://notes.example.invalid/p/c-1)');
});

test('a page without a numeric version cannot be replaced', () => {
  assert.equal(parseText('readNote', PAGE.replace('version: 42', 'version: unknown')).version, null);
});

test('unrecognised text degrades to null so the raw view stays the fallback', () => {
  assert.equal(parseText('readNote', 'plain words'), null);
  assert.equal(parseText('spaces', 'nothing here'), null);
  assert.equal(parseText('findNotes', ''), null);
  assert.equal(parseText('tableRead', PAGE), null);
});

const ATTACHMENT = [
  'name: 範例圖.png',
  'content_type: image/png',
  'size: 2048',
  'download_url: https://files.example.invalid/blob/abc?sig=xyz&exp=300',
  'note: 第一個 key: value 才算',
  'size: 9',
  ''
].join('\n');

test('attachment info is parsed from key: value lines, first occurrence wins', () => {
  assert.deepEqual(parseText('downloadAttachment', ATTACHMENT), {
    name: '範例圖.png', content_type: 'image/png', size: '2048',
    download_url: 'https://files.example.invalid/blob/abc?sig=xyz&exp=300', note: '第一個 key: value 才算'
  });
  assert.equal(parseText('downloadAttachment', '找不到附件'), null);
});
