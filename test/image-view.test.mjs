import { mount } from './dom.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCodec, load } from '../src/renderer/markdown.js';

const { createPageEditor, loadDocument } = await import('../src/renderer/editor.js');
const codec = createCodec();
const MD = '前文\n\n![示意圖](https://notes.example.invalid/api/files/f-1)\n\n後文';
const DATA = 'data:image/png;base64,iVBORw0KGgo=';
const settle = () => new Promise(r => setTimeout(r, 0));

function open(loadImage) {
  const requested = [];
  const editor = createPageEditor({ element: mount(), menu: mount(), origin: 'https://notes.example.invalid', onUpdate: () => {}, onPageLink: () => {}, onNavigate: () => {}, loadImage: src => { requested.push(src); return loadImage(src); } });
  const { doc, lossless } = load(codec, MD);
  assert.equal(lossless, true);
  loadDocument(editor, doc);
  return { editor, requested };
}

test('圖片顯示成 <img>（data URL），文件模型與序列化仍是原始網址', async () => {
  const { editor, requested } = open(async () => ({ src: DATA }));
  await settle();
  const img = editor.view.dom.querySelector('img');
  assert.equal(img?.getAttribute('src'), DATA);
  assert.equal(img.getAttribute('alt'), '示意圖');
  assert.deepEqual(requested, ['https://notes.example.invalid/api/files/f-1']);
  assert.equal(editor.getJSON().content[1].attrs.src, 'https://notes.example.invalid/api/files/f-1');
  assert.equal(codec.toMarkdownChecked(editor.getJSON()), MD);
});

test('複製出去的 HTML 仍是原始網址的佔位，貼回來還是同一張圖', async () => {
  const { editor } = open(async () => ({ src: DATA }));
  await settle();
  const html = editor.getHTML();
  assert.equal(html.includes('data:'), false);
  editor.commands.setContent(html, { emitUpdate: false });
  assert.equal(codec.toMarkdownChecked(editor.getJSON()), MD);
});

test('取圖失敗時維持佔位並顯示原因，文件不變', async () => {
  const { editor } = open(async () => ({ error: 'profile 未設定 downloadAttachment，無法顯示圖片' }));
  await settle();
  assert.equal(editor.view.dom.querySelector('img'), null);
  const placeholder = editor.view.dom.querySelector('.image-placeholder');
  assert.match(placeholder.textContent, /示意圖/);
  assert.match(placeholder.textContent, /profile 未設定 downloadAttachment/);
  assert.equal(codec.toMarkdownChecked(editor.getJSON()), MD);
});

test('回傳的不是圖片 data URL 時不放進 <img>', async () => {
  const { editor } = open(async () => ({ src: 'https://files.example.invalid/x.png' }));
  await settle();
  assert.equal(editor.view.dom.querySelector('img'), null);
});

const many = n => Array.from({ length: n }, (_, i) => `![圖 ${i}](https://notes.example.invalid/api/files/f-${i})`).join('\n\n');

test('一頁多張圖一次只向主程序要一張；離開頁面後還沒送出的不再送出', async () => {
  const pending = [];
  const requested = [];
  const editor = createPageEditor({ element: mount(), menu: mount(), origin: 'https://notes.example.invalid', onUpdate: () => {}, onPageLink: () => {}, onNavigate: () => {}, loadImage: src => { requested.push(src); return new Promise(r => pending.push(r)); } });
  loadDocument(editor, codec.toDoc(many(5)));
  await settle();
  assert.deepEqual(requested, ['https://notes.example.invalid/api/files/f-0']);
  pending.shift()({ src: DATA });
  await settle();
  assert.equal(requested.length, 2);
  loadDocument(editor, codec.toDoc('別頁'));
  pending.shift()({ src: DATA });
  await settle();
  assert.equal(requested.length, 2);
  loadDocument(editor, codec.toDoc(many(1)));
  await settle();
  assert.equal(requested.length, 3);
});

for (const html of [
  '<p>a</p><span class="image-placeholder" data-src="data:image/png;base64,AAAA" data-alt="x">圖片</span>',
  '<p>a</p><span class="image-placeholder" data-src=" DATA:image/png;base64,AAAA" data-alt="x">圖片</span>',
  '<p>a</p><img src="DATA:image/png;base64,AAAA" alt="y">',
  '<p>a</p><img src=" data:image/png;base64,AAAA" alt="y">',
  '<p>a</p><img src="javascript:alert(1)" alt="y">'
]) {
  test('貼上或拖放的圖片只接受 http(s) 網址，data URL 進不了文件：' + html.slice(9, 50), () => {
    const { editor } = open(async () => ({ error: 'x' }));
    editor.commands.setContent(html, { emitUpdate: false });
    const images = editor.getJSON().content.filter(n => n.type === 'image');
    assert.deepEqual(images, []);
    assert.equal(codec.toMarkdownChecked(editor.getJSON()).includes('data:'), false);
  });
}

test('寫入前檢查擋下任何 data URL 圖片；頁面原文含 data URL 時只能附加', () => {
  const doc = { type: 'doc', content: [{ type: 'image', attrs: { src: 'Data:image/png;base64,AAAA', alt: 'x', title: null } }] };
  assert.throws(() => codec.toMarkdownChecked(doc), /data URL/);
  assert.equal(load(codec, '![x](data:image/png;base64,AAAA)').lossless, false);
});
