import { Node, getSchema } from '@tiptap/core';
import { Node as PMNode } from '@tiptap/pm/model';
import StarterKit from '@tiptap/starter-kit';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { Table, TableRow, TableHeader, TableCell, renderTableToMarkdown } from '@tiptap/extension-table';
import { Link } from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import { MarkdownManager } from '@tiptap/markdown';

const SECRET = /^<secret\b[^>]*>[\s\S]*?<\/secret>/;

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
    return [{ tag: 'span[data-secret]', getAttrs: el => ({ raw: el.getAttribute('data-raw') || '' }) }];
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
const PageLink = Link.extend({
  renderMarkdown(node, h, ctx) {
    const href = node.attrs?.href ?? '', title = node.attrs?.title;
    const text = h.renderChildren(node);
    if (!title && ctx?.meta?.markText === href && /^https?:\/\/\S+$/.test(href)) return text;
    return title ? `[${text}](${href} "${String(title).replace(/["\\]/g, '\\$&')}")` : `[${text}](${href})`;
  }
});

// 內建表格序列化前後各多一個換行，夾在其他區塊間會變成三個換行。
const PageTable = Table.extend({
  renderMarkdown: (node, h) => renderTableToMarkdown(node, h).replace(/^\n+|\n+$/g, '')
});

export const LINK_PROTOCOLS = ['http', 'https', 'mailto'];

export function pageExtensions() {
  return [
    StarterKit.configure({ trailingNode: false, link: false }),
    PageLink.configure({ openOnClick: false, autolink: false, linkOnPaste: false, protocols: LINK_PROTOCOLS }),
    TaskList,
    TaskItem.configure({ nested: true }),
    PageTable.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
    Image.configure({ inline: false }),
    Secret
  ];
}

export function createCodec(extensions = pageExtensions()) {
  const manager = new MarkdownManager({ extensions, markedOptions: { gfm: true } });
  manager.parseHTMLToken = token => manager.htmlAsLiteralText(token.text || token.raw || '', !!token.block);
  const schema = getSchema(extensions);
  const canonical = doc => PMNode.fromJSON(schema, doc).toJSON();
  const toDoc = markdown => canonical(manager.parse(markdown));
  const toMarkdown = doc => manager.serialize(doc);
  // 寫回前確認輸出的 Markdown 讀回來是同一份文件，避免未跳脫的字元改變結構。
  const toMarkdownChecked = doc => {
    const markdown = toMarkdown(doc);
    if (JSON.stringify(toDoc(markdown)) !== JSON.stringify(canonical(doc))) throw new Error('這段內容無法無損轉成 Markdown，已停止寫入');
    return markdown;
  };
  return { schema, toDoc, toMarkdown, toMarkdownChecked };
}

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
  try { lossless = normalize(codec.toMarkdown(doc)) === normalize(markdown); } catch { lossless = false; }
  return { doc, lossless };
}
