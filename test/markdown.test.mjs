import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCodec, load, normalize } from '../src/renderer/markdown.js';

const codec = createCodec();

const lossless = {
  '標題 1–3': '# 第一層\n\n## 第二層\n\n### 第三層',
  '段落與行內格式': '一般文字 **粗體** *斜體* ~~刪除~~ `程式碼`',
  '項目清單（含巢狀）': '- 甲\n- 乙\n  - 乙之一',
  '編號清單': '1. 第一\n2. 第二\n   1. 第二之一',
  '待辦（含巢狀）': '- [ ] 未完成\n- [x] 已完成\n  - [ ] 子項',
  '引言': '> 引用的一段話',
  '程式碼區塊': '```js\nconst a = 1;\n\nconsole.log(a);\n```',
  '表格': '| 名稱 | 數量 |\n| --- | --- |\n| 蘋果 | 3 |\n|  | 空白 |',
  '外部連結': '[範例](https://example.invalid/docs "說明")',
  '裸網址': '參考 https://example.invalid/a 這裡',
  '頁面連結': '[📝 第一週](https://notes.example.invalid/p/page-123)',
  '圖片': '![示意圖](https://example.invalid/a.png)',
  '分隔線': '上段\n\n---\n\n下段',
  'secret 行內': '帳號 demo 密碼 <secret id="s-1">••••••</secret> 結束',
  'secret 獨立段落': '前文\n\n<secret id="s-2">••••••</secret>\n\n後文',
  '混合區塊': '# 筆記\n\n段落\n\n- 甲\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n> 引言\n\n```\ncode\n```\n\n- [ ] 待辦\n\n---\n\n結尾'
};

for (const [name, markdown] of Object.entries(lossless)) {
  test('來回轉換不失真：' + name, () => {
    const r = load(codec, markdown);
    assert.equal(r.lossless, true, codec.toMarkdown(r.doc));
    assert.equal(normalize(codec.toMarkdownChecked(r.doc)), normalize(markdown));
  });
}

test('空白頁載入成合法文件且可無損 replace', () => {
  const r = load(codec, '');
  assert.equal(r.lossless, true);
  assert.deepEqual(r.doc, { type: 'doc', content: [{ type: 'paragraph' }] });
  assert.equal(codec.toMarkdownChecked(r.doc), '');
});

test('secret 標籤成為不可編輯的 atom 節點並逐字輸出', () => {
  const raw = '<secret id="s-9" data-x="1">••••••</secret>';
  const { doc } = load(codec, '密碼 ' + raw);
  const node = doc.content[0].content.find(n => n.type === 'secret');
  assert.equal(node.attrs.raw, raw);
  assert.equal(codec.schema.nodes.secret.spec.atom, true);
  assert.equal(codec.toMarkdown(doc), '密碼 ' + raw);
});

test('頁面連結保留為一般 Markdown 連結', () => {
  const { doc } = load(codec, '[規格](https://notes.example.invalid/p/abc)');
  const mark = doc.content[0].content[0].marks[0];
  assert.deepEqual([mark.type, mark.attrs.href], ['link', 'https://notes.example.invalid/p/abc']);
});

test('無損檢查把無法保留的格式判為有損', () => {
  for (const markdown of ['* 星號清單', '標題\n===', '<b>原始 HTML</b>', '__底線粗體__', '1\\. 跳脫的編號']) {
    assert.equal(load(codec, markdown).lossless, false, markdown);
  }
});

test('原始 HTML 只成為字面文字，不產生節點', () => {
  const { doc } = load(codec, '<img src=x onerror=alert(1)>');
  assert.deepEqual(doc.content.map(n => n.type), ['paragraph']);
  assert.equal(doc.content[0].content[0].type, 'text');
});

test('寫入前檢查擋下讀回來會變結構的輸出', () => {
  const paragraph = text => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
  assert.throws(() => codec.toMarkdownChecked(paragraph('1. 這是文字不是清單')), /無損/);
  assert.equal(codec.toMarkdownChecked(paragraph('a * b')), 'a \\* b');
});

test('含 _ * ~ 的裸網址寫回原樣，不被跳脫成有損', () => {
  for (const markdown of ['見 https://example.invalid/a_b?x=1*2~3 結束', 'https://example.invalid/snake_case_path']) {
    const r = load(codec, markdown);
    assert.equal(r.lossless, true, codec.toMarkdown(r.doc));
    assert.equal(codec.toMarkdownChecked(r.doc), markdown);
  }
});

test('載入時判為可 replace 的頁面，原封不動存回時寫入前檢查也要通過', () => {
  for (const markdown of ['-', '- ']) {
    const r = load(codec, markdown);
    if (r.lossless) assert.doesNotThrow(() => codec.toMarkdownChecked(r.doc), JSON.stringify(markdown));
  }
  assert.equal(load(codec, '-').lossless, false);
});

test('normalize 只容許行尾空白、首尾換行與表格欄寬差異', () => {
  assert.equal(normalize('a  \nb\n\n'), 'a\nb');
  assert.equal(normalize('| a   |\n| ----- |'), normalize('| a |\n| --- |'));
  assert.notEqual(normalize('a\n\n\nb'), normalize('a\n\nb'));
});
