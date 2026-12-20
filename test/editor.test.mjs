import { mount } from './dom.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCodec } from '../src/renderer/markdown.js';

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

test('貼上的 secret 佔位若 raw 不是單一完整 secret 標籤，不會變成 secret 節點', () => {
  const editor = pageEditor();
  const forged = '<p>x<span data-secret="" data-raw=\'<secret id="s-1">••</secret>\n# 注入\'>••••••</span></p>';
  editor.commands.setContent(forged, { emitUpdate: false });
  const types = [];
  editor.state.doc.descendants(n => { types.push(n.type.name); });
  assert.equal(types.includes('secret'), false);
  const ok = '<p>x<span data-secret="" data-raw=\'<secret id="s-1">••</secret>\'>••••••</span></p>';
  editor.commands.setContent(ok, { emitUpdate: false });
  assert.equal(codec.toMarkdown(editor.getJSON()), 'x<secret id="s-1">••</secret>');
});
