import { Editor, Extension, createDocument } from '@tiptap/core';
import { EditorState, Plugin } from '@tiptap/pm/state';
import Suggestion from '@tiptap/suggestion';
import { pageExtensions } from './markdown.js';

export const slashItems = [
  { title: '標題 1', keys: 'h1 heading 標題', run: c => c.setNode('heading', { level: 1 }) },
  { title: '標題 2', keys: 'h2 heading 標題', run: c => c.setNode('heading', { level: 2 }) },
  { title: '標題 3', keys: 'h3 heading 標題', run: c => c.setNode('heading', { level: 3 }) },
  { title: '項目清單', keys: 'bullet list ul 清單', run: c => c.toggleBulletList() },
  { title: '編號清單', keys: 'ordered number ol 清單', run: c => c.toggleOrderedList() },
  { title: '待辦', keys: 'todo task checkbox 待辦', run: c => c.toggleTaskList() },
  { title: '引言', keys: 'quote blockquote 引用', run: c => c.toggleBlockquote() },
  { title: '程式碼區塊', keys: 'code 程式', run: c => c.toggleCodeBlock() },
  { title: '表格', keys: 'table 表格', run: c => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }) },
  { title: '分隔線', keys: 'divider hr rule 分隔', run: c => c.setHorizontalRule() },
  { title: '頁面連結', keys: 'link page 連結 頁面', pageLink: true }
];

export const filterItems = query => {
  const q = query.trim().toLowerCase();
  return q ? slashItems.filter(i => (i.title + ' ' + i.keys).toLowerCase().includes(q)) : slashItems;
};

function slashMenu(menu, onPageLink) {
  let items = [], active = 0, choose = null;
  const paint = () => {
    menu.replaceChildren(...items.map((item, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = item.title;
      b.className = i === active ? 'active' : '';
      b.addEventListener('mousedown', e => { e.preventDefault(); choose(item); });
      return b;
    }));
    if (!items.length) {
      const p = document.createElement('p');
      p.textContent = '沒有符合的指令';
      menu.append(p);
    }
  };
  const place = rect => {
    const r = rect?.();
    if (!r) return;
    menu.style.left = Math.round(r.left) + 'px';
    menu.style.top = Math.round(r.bottom + 4) + 'px';
  };
  const update = props => {
    items = props.items;
    active = Math.min(active, Math.max(items.length - 1, 0));
    choose = item => props.command(item);
    paint();
    place(props.clientRect);
  };
  return Extension.create({
    name: 'slashCommand',
    addProseMirrorPlugins() {
      return [Suggestion({
        editor: this.editor,
        char: '/',
        startOfLine: true,
        allow: ({ editor }) => editor.isEditable && editor.isFocused,
        items: ({ query }) => filterItems(query),
        command: ({ editor, range, props: item }) => {
          const chain = editor.chain().focus().deleteRange(range);
          if (item.pageLink) { chain.run(); onPageLink(editor, editor.state.selection.from); return; }
          item.run(chain).run();
        },
        render: () => ({
          onStart: props => { active = 0; menu.hidden = false; update(props); },
          onUpdate: update,
          onKeyDown: ({ event }) => {
            if (event.key === 'Escape') { menu.hidden = true; return true; }
            if (!items.length) return false;
            if (event.key === 'ArrowDown') { active = (active + 1) % items.length; paint(); return true; }
            if (event.key === 'ArrowUp') { active = (active - 1 + items.length) % items.length; paint(); return true; }
            if (event.key === 'Enter') { choose(items[active]); return true; }
            return false;
          },
          onExit: () => { menu.hidden = true; menu.replaceChildren(); }
        })
      })];
    }
  });
}

// 唯讀期間（讀取中、存檔中、stale、outdated）任何改動文件的 transaction 都擋下：
// 唯讀時 onUpdate 不回報變更，這種改動會在重載時無聲消失。換頁走 updateState，不是 transaction，不受影響。
const readOnlyGuard = Extension.create({
  name: 'readOnlyGuard',
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [new Plugin({ filterTransaction: tr => !tr.docChanged || editor.isEditable })];
  }
});

export function createPageEditor({ element, menu, origin, loadImage = null, onUpdate, onPageLink, onNavigate }) {
  const editor = new Editor({
    element,
    injectCSS: false,
    extensions: [...pageExtensions({ origin, loadImage }), slashMenu(menu, onPageLink), readOnlyGuard],
    // 唯讀時（讀取中、stale、outdated）仍要能聚焦，使用者才有辦法先複製未存的內容。
    editorProps: { attributes: { tabindex: '0' } },
    onUpdate: ({ editor }) => { if (editor.isEditable) onUpdate(); }
  });
  // 唯讀的聚焦元素上 ⌘A 會選到整個視窗；改成只選編輯器內容，⌘C 才複製得到這一頁。
  editor.view.dom.addEventListener('keydown', e => {
    if (editor.isEditable || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'a') return;
    e.preventDefault();
    window.getSelection().selectAllChildren(editor.view.dom);
  });
  element.addEventListener('click', e => {
    const a = e.target.closest?.('a');
    if (!a) return;
    e.preventDefault();
    if (a.dataset.pageId) onNavigate(a.dataset.pageId);
  });
  return editor;
}

// 換頁時換掉整個 EditorState，所有外掛（含 history）重新 init：undo／redo 只看得到這次載入之後的編輯，
// 碰不到上一頁或更早一次載入的內容。只關掉這次載入的歷史不夠，上一頁的步驟還在，整頁取代的步驟對映後會留下來。
export function loadDocument(editor, doc) {
  const { schema, plugins } = editor.state;
  editor.view.updateState(EditorState.create({ schema, plugins, doc: createDocument(doc ?? '', schema) }));
}

export function createAppendEditor({ element, origin, loadImage = null, onDraft = () => {} }) {
  return new Editor({ element, injectCSS: false, extensions: [...pageExtensions({ origin, loadImage }), readOnlyGuard], onUpdate: ({ editor }) => onDraft(!editor.isEmpty) });
}
