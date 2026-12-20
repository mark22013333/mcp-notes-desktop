import { mount } from './dom.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCodec } from '../src/renderer/markdown.js';

const { createPageEditor, loadDocument } = await import('../src/renderer/editor.js');
const codec = createCodec();
const pageEditor = () => createPageEditor({ element: mount(), menu: mount(), origin: null, onUpdate: () => {}, onPageLink: () => {}, onNavigate: () => {} });
const cmdA = () => new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true });

test('唯讀時編輯器仍可聚焦，⌘A 選取整份內容讓 ⌘C 能複製', () => {
  const editor = pageEditor();
  loadDocument(editor, codec.toDoc('甲的內文\n\n乙的內文'));
  editor.setEditable(false, false);
  assert.equal(editor.view.dom.getAttribute('contenteditable'), 'false');
  assert.equal(editor.view.dom.getAttribute('tabindex'), '0');
  const event = cmdA();
  editor.view.dom.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(window.getSelection().toString().replace(/\s+/g, ''), '甲的內文乙的內文');
});

test('可編輯時 ⌘A 交給編輯器自己處理，不被唯讀路徑攔截', () => {
  const editor = pageEditor();
  loadDocument(editor, codec.toDoc('甲'));
  const event = cmdA();
  editor.view.dom.dispatchEvent(event);
  assert.equal(editor.view.state.selection.from, 0);
  assert.equal(editor.view.state.selection.to, editor.view.state.doc.content.size);
});
