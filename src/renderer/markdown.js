import { Node, getSchema, mergeAttributes } from '@tiptap/core';
import { pageIdFromHref } from './model.js';
import { Node as PMNode } from '@tiptap/pm/model';
import StarterKit from '@tiptap/starter-kit';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { Table, TableRow, TableHeader, TableCell, renderTableToMarkdown } from '@tiptap/extension-table';
import { Link } from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import { MarkdownManager } from '@tiptap/markdown';

const SECRET = /^<secret\b[^>]*>[\s\S]*?<\/secret>/;
// raw 必須正好是 Markdown tokenizer 會讀成一個 secret 的整段文字，寫出去再讀回來才會是同一個標籤。
const isWholeSecret = raw => typeof raw === 'string' && SECRET.exec(raw)?.[0] === raw;

export const Secret = Node.create({
  name: 'secret',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { raw: { default: '' } };
  },
  parseHTML() {
    // 一律保留成 secret 節點；貼上的 data-raw 可以任意構造，是否可寫回交給寫入前檢查，不退化成「••••••」文字。
    return [{ tag: 'span[data-secret]', getAttrs: el => ({ raw: el.getAttribute('data-raw') ?? '' }) }];
  },
  renderHTML({ node }) {
    return ['span', { 'data-secret': '', 'data-raw': node.attrs.raw, class: 'secret', contenteditable: 'false' }, '••••••'];
  },
  markdownTokenizer: {
    name: 'secret',
    level: 'inline',
    start: src => src.indexOf('<secret'),
    tokenize: src => {
      const m = SECRET.exec(src);
      return m ? { type: 'secret', raw: m[0] } : undefined;
    }
  },
  parseMarkdown: token => ({ type: 'secret', attrs: { raw: token.raw } }),
  renderMarkdown: node => node.attrs.raw
});

// GFM 會把裸網址自動轉成連結；序列化時寫回裸網址，否則每頁有網址就變成有損。
const isBareUrl = (text, href, title) => !title && text === href && /^https?:\/\/\S+$/.test(href);

const PageLink = Link.extend({
  renderMarkdown(node, h, ctx) {
    const href = node.attrs?.href ?? '', title = node.attrs?.title;
    const text = h.renderChildren(node);
    if (isBareUrl(ctx?.meta?.markText, href, title)) return text;
    return title ? `[${text}](${href} "${String(title).replace(/["\\]/g, '\\$&')}")` : `[${text}](${href})`;
  }
});

// 內建表格序列化前後各多一個換行，夾在其他區塊間會變成三個換行。
const PageTable = Table.extend({
  renderMarkdown: (node, h) => renderTableToMarkdown(node, h).replace(/^\n+|\n+$/g, '')
});

export const allowedHref = href => typeof href === 'string' && /^(https?:\/\/|mailto:)/i.test(href.trim());

// 編輯器顯示用：同 origin 的 /p/<id> 標成頁面連結；不允許的協定不輸出 href。
const displayLink = origin => PageLink.extend({
  renderHTML({ HTMLAttributes }) {
    const href = allowedHref(HTMLAttributes.href) ? HTMLAttributes.href : '';
    const id = pageIdFromHref(href, origin);
    return ['a', mergeAttributes(HTMLAttributes, { href, rel: 'noreferrer', ...(id ? { 'data-page-id': id, class: 'page-link' } : {}) }), 0];
  }
});

// 貼上與拖放的 HTML 可以任意構造：圖片只收 http(s) 網址，data URL、大小寫變形或其他協定一律不成為圖片節點。
const isHttpSrc = src => typeof src === 'string' && /^https?:\/\//i.test(src);
const isDataSrc = src => typeof src === 'string' && /^\s*data:/i.test(src);

// CSP 只允許本機圖片；遠端圖片顯示成佔位文字，不發出請求。
const ImagePlaceholder = Image.extend({
  parseHTML() {
    return [
      { tag: 'span.image-placeholder[data-src]', getAttrs: el => (isHttpSrc(el.getAttribute('data-src')) ? { src: el.getAttribute('data-src'), alt: el.getAttribute('data-alt'), title: el.getAttribute('data-title') } : false) },
      { tag: 'img[src]', getAttrs: el => (isHttpSrc(el.getAttribute('src')) ? null : false) }
    ];
  },
  renderHTML({ node }) {
    const { src, alt, title } = node.attrs;
    return ['span', { class: 'image-placeholder', 'data-src': src || '', 'data-alt': alt ?? '', ...(title ? { 'data-title': title } : {}) }, '圖片：' + (alt || src || '')];
  }
});

const isImageData = src => typeof src === 'string' && /^data:image\/[a-z0-9.+-]+;base64,/i.test(src);

// 一次只向主程序要一張；輪到時 NodeView 已被移除（換頁、刪掉）就不送出。
function oneAtATime(load) {
  let turn = Promise.resolve();
  return (src, isAlive) => {
    const result = turn.then(() => (isAlive() ? load(src) : null));
    turn = result.catch(() => {});
    return result;
  };
}

// 顯示層：圖片節點的 src 永遠是原始網址，data URL 只放在畫面上的 <img>，不進文件模型。
// 取圖交給主程序（loadImage 回 {src} 或 {error}）；失敗時保留佔位並寫出原因。
const displayImage = loadImage => ImagePlaceholder.extend({
  addNodeView() {
    const request = oneAtATime(loadImage);
    return ({ node }) => {
      const { src, alt, title } = node.attrs;
      const label = alt || src || '';
      const dom = document.createElement('div');
      dom.className = 'image-block';
      const placeholder = text => {
        const span = document.createElement('span');
        span.className = 'image-placeholder';
        span.textContent = text;
        dom.replaceChildren(span);
      };
      placeholder('圖片載入中：' + label);
      let alive = true;
      request(src, () => alive).then(r => {
        if (!alive) return;
        if (!isImageData(r?.src)) { placeholder('圖片：' + label + '（' + (r?.error || '無法載入') + '）'); return; }
        const img = document.createElement('img');
        img.src = r.src;
        img.alt = alt ?? '';
        if (title) img.title = title;
        img.draggable = false;
        dom.replaceChildren(img);
      }, e => { if (alive) placeholder('圖片：' + label + '（' + String(e?.message || e) + '）'); });
      return {
        dom,
        update: next => next.type === node.type && next.attrs.src === src && next.attrs.alt === alt && next.attrs.title === title,
        ignoreMutation: () => true,
        destroy: () => { alive = false; }
      };
    };
  }
});

export function pageExtensions({ origin = null, loadImage = null } = {}) {
  const link = origin ? displayLink(origin) : PageLink;
  const image = loadImage ? displayImage(loadImage) : ImagePlaceholder;
  return [
    StarterKit.configure({ trailingNode: false, link: false }),
    link.configure({ openOnClick: false, autolink: false, linkOnPaste: false, isAllowedUri: allowedHref }),
    TaskList,
    TaskItem.configure({ nested: true }),
    PageTable.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
    image.configure({ inline: false }),
    Secret
  ];
}

export function createCodec(extensions = pageExtensions()) {
  const manager = new MarkdownManager({ extensions, markedOptions: { gfm: true } });
  manager.parseHTMLToken = token => manager.htmlAsLiteralText(token.text || token.raw || '', !!token.block);
  // 裸網址的文字若照一般文字跳脫，`a_b` 會變成 `a\_b`；連結標記只能決定前後語法，跳脫要在這裡略過。
  const encodeText = manager.encodeTextForMarkdown.bind(manager);
  manager.encodeTextForMarkdown = (text, node, parent) => {
    const link = (node.marks || []).find(m => m.type === 'link');
    return link && isBareUrl(text, link.attrs?.href, link.attrs?.title) ? text : encodeText(text, node, parent);
  };
  const schema = getSchema(extensions);
  // 空白頁解析出沒有區塊的 doc，不符合 schema（doc 需要至少一個區塊）；補成合法文件。
  const canonical = json => {
    const node = PMNode.fromJSON(schema, json);
    const filled = node.type.createAndFill(node.attrs, node.content) ?? node;
    filled.check();
    return filled.toJSON();
  };
  const toDoc = markdown => canonical(manager.parse(markdown));
  const toMarkdown = doc => manager.serialize(doc);
  // 寫回前確認輸出的 Markdown 讀回來是同一份文件，避免未跳脫的字元改變結構。
  const toMarkdownChecked = doc => {
    if (!secretsIntact(doc)) throw new Error('頁面中的密碼標籤已被改動或無法辨識，已停止寫入');
    if (hasDataImage(doc)) throw new Error('頁面含有 data URL 圖片，已停止寫入');
    const markdown = toMarkdown(doc);
    if (JSON.stringify(toDoc(markdown)) !== JSON.stringify(canonical(doc))) throw new Error('這段內容無法無損轉成 Markdown，已停止寫入');
    return markdown;
  };
  return { schema, toDoc, toMarkdown, toMarkdownChecked };
}

const secretsIntact = node => (node.type !== 'secret' || isWholeSecret(node.attrs?.raw)) && (node.content ?? []).every(secretsIntact);
const hasDataImage = node => (node.type === 'image' && isDataSrc(node.attrs?.src)) || (node.content ?? []).some(hasDataImage);

const TABLE_ROW = /^\|.*\|$/;
const tableRow = line => line.split(/(?<!\\)\|/).map(cell => {
  const c = cell.trim();
  return /^:?-+:?$/.test(c) ? c.replace(/-+/, '---') : c;
}).join('|');

// 表格欄寬補空白與分隔線長度只是排版，序列化器會重排；其餘差異一律視為有損。
export const normalize = markdown => markdown
  .replace(/\r\n?/g, '\n')
  .replace(/[ \t]+$/gm, '')
  .replace(/^\n+|\n+$/g, '')
  .split('\n')
  .map(line => (TABLE_ROW.test(line) ? tableRow(line) : line))
  .join('\n');

export function load(codec, markdown) {
  let doc;
  try { doc = codec.toDoc(markdown); } catch { return { doc: null, lossless: false }; }
  let lossless;
  // 也跑寫入前檢查，避免出現「判定可 replace、但每次儲存都被擋」的頁面。
  try { lossless = normalize(codec.toMarkdownChecked(doc)) === normalize(markdown); } catch { lossless = false; }
  return { doc, lossless };
}
