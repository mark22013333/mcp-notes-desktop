import { mount } from './dom.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCodec } from '../src/renderer/markdown.js';

const { createPageEditor, createAppendEditor, loadDocument } = await import('../src/renderer/editor.js');
const codec = createCodec();
const editors = {
  page: () => createPageEditor({ element: mount(), menu: mount(), origin: null, onUpdate: () => {}, onPageLink: () => {}, onNavigate: () => {} }),
  append: () => createAppendEditor({ element: mount(), origin: null })
};
const text = editor => codec.toMarkdown(editor.getJSON());

for (const [name, make] of Object.entries(editors)) {
  test(`${name}：唯讀時程式插入的內容一律被擋下，不會無聲改動再被重載吃掉`, () => {
    const editor = make();
    loadDocument(editor, codec.toDoc('原文'));
    editor.setEditable(false, false);
    editor.chain().focus().insertContentAt(1, [{ type: 'text', text: '連結', marks: [{ type: 'link', attrs: { href: 'https://notes.example.invalid/p/x' } }] }]).run();
    editor.commands.insertContent('另一段');
    assert.equal(text(editor), '原文');
  });

  test(`${name}：可編輯時同樣的插入會生效`, () => {
    const editor = make();
    loadDocument(editor, codec.toDoc('原文'));
    editor.commands.insertContentAt(1, '前');
    assert.equal(text(editor), '前原文');
  });

  test(`${name}：唯讀時仍可換頁載入`, () => {
    const editor = make();
    editor.setEditable(false, false);
    loadDocument(editor, codec.toDoc('# 新頁'));
    assert.equal(text(editor), '# 新頁');
  });
}
