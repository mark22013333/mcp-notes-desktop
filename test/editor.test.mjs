import { mount } from './dom.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCodec, load } from '../src/renderer/markdown.js';

const { createPageEditor, createAppendEditor, loadDocument } = await import('../src/renderer/editor.js');
const codec = createCodec();

const pageEditor = (over = {}) => createPageEditor({ element: mount(), menu: mount(), origin: null, onUpdate: () => {}, onPageLink: () => {}, onNavigate: () => {}, ...over });

test('換頁載入不進 undo 歷史：開頁後 undo 不會清空頁面', () => {
  const editor = pageEditor();
  loadDocument(editor, codec.toDoc('# 甲頁\n\n內文'));
  editor.commands.undo();
  assert.equal(codec.toMarkdown(editor.getJSON()), '# 甲頁\n\n內文');
});

test('在上一頁打字後換頁，undo 不會把上一頁的內容或空白帶回來', () => {
  const editor = pageEditor();
  loadDocument(editor, codec.toDoc('甲'));
  editor.commands.insertContentAt(editor.state.doc.content.size - 1, '改');
  loadDocument(editor, codec.toDoc('乙頁內容'));
  editor.commands.undo();
  editor.commands.undo();
  assert.equal(codec.toMarkdown(editor.getJSON()), '乙頁內容');
});

// 走 ProseMirror 的 keydown 路徑（keymap 外掛），跟使用者按鍵一樣；happy-dom 的 platform 是 Mac，Mod 即 ⌘。⌘⇧Z 的比對要靠 keyCode。
const press = (editor, key, { shift = false } = {}) => {
  const keyCode = key === 'Backspace' ? 8 : key.toUpperCase().charCodeAt(0);
  editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, metaKey: key.length === 1, shiftKey: shift, bubbles: true, cancelable: true }));
};
const undoKey = editor => press(editor, 'z');
const redoKey = editor => press(editor, 'Z', { shift: true });
const markdownOf = editor => codec.toMarkdownChecked(editor.getJSON());

const crossPage = {
  '全選刪除後捨棄換頁': editor => { press(editor, 'a'); press(editor, 'Backspace'); },
  '全選貼上後捨棄換頁': editor => { press(editor, 'a'); editor.view.pasteText('貼上的整頁內容'); },
  '全選刪除、存檔重讀後換頁': editor => { press(editor, 'a'); press(editor, 'Backspace'); loadDocument(editor, codec.toDoc('')); },
  '全選貼上、存檔重讀後換頁': editor => { press(editor, 'a'); editor.view.pasteText('甲存過的新內容'); loadDocument(editor, codec.toDoc('甲存過的新內容')); }
};

for (const [name, editOnA] of Object.entries(crossPage)) {
  test('換頁後 ⌘Z／⌘⇧Z 只回到這一頁的內容：' + name, () => {
    const editor = pageEditor();
    loadDocument(editor, codec.toDoc('# 甲頁\n\n甲的內文'));
    editOnA(editor);
    assert.doesNotMatch(markdownOf(editor), /甲的內文/, '甲頁的編輯有生效');
    loadDocument(editor, codec.toDoc('乙一\n\n乙二'));
    for (const step of [undoKey, redoKey, undoKey, undoKey, redoKey, redoKey]) {
      step(editor);
      assert.equal(markdownOf(editor), '乙一\n\n乙二');
    }
  });
}

test('換頁後的 undo 仍能退回這一頁自己的編輯，但退不出這次載入的內容', () => {
  const editor = pageEditor();
  loadDocument(editor, codec.toDoc('甲'));
  press(editor, 'a'); press(editor, 'Backspace');
  loadDocument(editor, codec.toDoc('乙'));
  press(editor, 'a'); editor.view.pasteText('乙改');
  assert.equal(markdownOf(editor), '乙改');
  undoKey(editor); undoKey(editor); undoKey(editor);
  assert.equal(markdownOf(editor), '乙');
  redoKey(editor);
  assert.equal(markdownOf(editor), '乙改');
});

test('附加區換頁清空後，⌘Z／⌘⇧Z 不會帶回上一頁沒送出的草稿', async () => {
  const editor = createAppendEditor({ element: mount(), origin: null });
  editor.view.pasteText('甲頁的草稿');
  // 超過 history 的合併間隔，讓下一個編輯成為獨立的 undo 步驟，跟使用者實際的操作節奏一樣。
  await new Promise(r => setTimeout(r, 600));
  press(editor, 'a'); press(editor, 'Backspace');
  loadDocument(editor, null);
  for (const step of [undoKey, undoKey, redoKey]) {
    step(editor);
    assert.equal(editor.isEmpty, true);
  }
});

test('畫面程式換掉編輯器內容只能經由 loadDocument（setContent／clearContent 會留下可 undo 的步驟）', () => {
  const source = readFileSync(new URL('../src/renderer.js', import.meta.url), 'utf8');
  assert.deepEqual(source.match(/\.(setContent|clearContent)\(/g) ?? [], []);
});

test('載入頁面不觸發編輯通知，之後的編輯才會', () => {
  let edits = 0;
  const editor = pageEditor({ onUpdate: () => edits++ });
  loadDocument(editor, codec.toDoc('甲'));
  assert.equal(edits, 0);
  editor.commands.insertContent('乙');
  assert.equal(edits, 1);
});

test('附加區回報是否有未送出的草稿', () => {
  const drafts = [];
  const editor = createAppendEditor({ element: mount(), origin: null, onDraft: has => drafts.push(has) });
  editor.commands.insertContent('草稿');
  editor.commands.clearContent(true);
  assert.deepEqual(drafts, [true, false]);
});

test('圖片佔位在複製貼上（重新解析 HTML）後仍是圖片節點', () => {
  const editor = pageEditor();
  loadDocument(editor, codec.toDoc('![示意圖](https://example.invalid/a_b.png)'));
  const html = editor.getHTML();
  editor.commands.setContent(html, { emitUpdate: false });
  assert.equal(codec.toMarkdown(editor.getJSON()), '![示意圖](https://example.invalid/a_b.png)');
});

// 複製貼上、拖放都會讓 secret 經過一次 HTML 重新解析。
const reparse = editor => editor.commands.setContent(editor.getHTML(), { emitUpdate: false });
const attr = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

for (const raw of ['<secret id="s-1">••••••</secret>', '<secret id="s-2">a > b</secret>', '<secret id="s-3" note="x>y">值</secret>', '<secret id="s-4">a < b</secret>', '<secret id="s-5">多\n行</secret>']) {
  test('secret 經 HTML 重新解析後原始標籤逐字保留：' + raw, () => {
    const { doc, lossless } = load(codec, '前' + raw + '後');
    assert.equal(lossless, true);
    const editor = pageEditor();
    loadDocument(editor, doc);
    reparse(editor);
    assert.equal(markdownOf(editor), '前' + raw + '後');
  });
}

test('貼上的 secret 佔位若 raw 不是單一完整 secret 標籤，寫入前檢查擋下', () => {
  for (const raw of ['<secret id="s-1">••</secret>\n# 注入', '<secret id="a">1</secret><secret id="b">2</secret>', '••••••', '']) {
    const editor = pageEditor();
    editor.commands.setContent('<p>x<span data-secret="" data-raw="' + attr(raw) + '">••••••</span></p>', { emitUpdate: false });
    assert.throws(() => markdownOf(editor), /密碼標籤/, JSON.stringify(raw));
  }
  const editor = pageEditor();
  editor.commands.setContent('<p>x<span data-secret="" data-raw="' + attr('<secret id="s-1">••</secret>') + '">••••••</span></p>', { emitUpdate: false });
  assert.equal(markdownOf(editor), 'x<secret id="s-1">••</secret>');
});
