const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyProfile } = require('../src/core.cjs');
const { createImageLoader } = require('../src/images.cjs');

const ORIGIN = 'https://notes.example.invalid';
const FILE = ORIGIN + '/api/files/f-1';
const DOWNLOAD = 'https://files.example.invalid/blob/f-1?sig=demo';
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const profile = (actions = { downloadAttachment: { tool: 'demo_download', keys: { file: 'url' } } }) => verifyProfile({ server: ORIGIN + '/mcp', scope: 'notes:access', actions });
const info = (over = {}) => Object.entries({ name: 'a.png', content_type: 'image/png', size: String(PNG.length), download_url: DOWNLOAD, ...over }).map(([k, v]) => k + ': ' + v).join('\n');

function harness({ text = info(), body = PNG, type = 'image/png', status = 200, actions } = {}) {
  const tools = [], fetches = [];
  const loader = createImageLoader({
    profile: profile(actions),
    maxBytes: 1024,
    cacheBytes: 4096,
    callTool: async (name, args) => { tools.push([name, { ...args }]); return { data: null, text: typeof text === 'function' ? text(args) : text }; },
    fetcher: async (url, init) => { fetches.push([url, init]); return new Response(body, { status, headers: { 'Content-Type': type } }); }
  });
  return { loader, tools, fetches };
}

const rejects = (promise, pattern) => assert.rejects(promise, e => { assert.match(e.message, pattern); return true; });

test('附件網址經 profile 對應的工具取得下載連結，下載後回傳 data URL', async () => {
  const { loader, tools, fetches } = harness();
  assert.equal(await loader.load(FILE), 'data:image/png;base64,' + Buffer.from(PNG).toString('base64'));
  assert.deepEqual(tools, [['demo_download', { url: FILE }]]);
  const [url, init] = fetches[0];
  assert.equal(url, DOWNLOAD);
  assert.equal(init.redirect, 'error');
  assert.equal(init.credentials, 'omit');
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(new Headers(init.headers).has('authorization'), false);
});

for (const [name, url] of Object.entries({
  '其他主機': 'https://other.example.invalid/api/files/f-1',
  '同主機但不是附件路徑': ORIGIN + '/p/f-1',
  '非 HTTPS': 'http://notes.example.invalid/api/files/f-1',
  '帶帳密': 'https://u:p@notes.example.invalid/api/files/f-1',
  '路徑跳脫': ORIGIN + '/api/files/../p/x',
  'data URL': 'data:image/png;base64,AAAA',
  '不是網址': 'f-1',
  'id 含編碼的斜線與跳脫': ORIGIN + '/api/files/a%2F..%2F..%2Fadmin',
  'id 含 %00': ORIGIN + '/api/files/abc%00',
  'id 含 ..': ORIGIN + '/api/files/a..b',
  'id 含控制字元（網址解析會吃掉）': ORIGIN + '/api/files/f-\n1',
  'id 含 tab': ORIGIN + '/api/files/f\t-1',
  '結尾是空查詢': FILE + '?',
  '結尾是空片段': FILE + '#'
})) {
  test('不是 profile origin 底下的附件網址一律拒絕且不送請求：' + name, async () => {
    const { loader, tools, fetches } = harness();
    await rejects(loader.load(url), /只顯示此服務的附件圖片/);
    assert.deepEqual([tools.length, fetches.length], [0, 0]);
  });
}

test('profile 沒有 downloadAttachment 對應時說明原因，不送請求', async () => {
  const { loader, tools, fetches } = harness({ actions: { readNote: { tool: 'demo_read' } } });
  await rejects(loader.load(FILE), /profile 未設定 downloadAttachment/);
  assert.deepEqual([tools.length, fetches.length], [0, 0]);
});

for (const [name, over, pattern] of [
  ['非圖片類型', { content_type: 'application/pdf' }, /不是可顯示的圖片格式/],
  ['SVG', { content_type: 'image/svg+xml' }, /不是可顯示的圖片格式/],
  ['宣告大小超過上限', { size: '2048' }, /超過/],
  ['大小不是數字', { size: 'big' }, /無法辨識附件資訊/],
  ['下載連結不是 HTTPS', { download_url: 'http://files.example.invalid/blob' }, /下載連結不是 HTTPS/],
  ['下載連結帶帳密', { download_url: 'https://u:p@files.example.invalid/blob' }, /下載連結不是 HTTPS/]
]) {
  test('附件資訊不合格就拒絕下載：' + name, async () => {
    const { loader, fetches } = harness({ text: info(over) });
    await rejects(loader.load(FILE), pattern);
    assert.equal(fetches.length, 0);
  });
}

test('認不出的附件回應不下載', async () => {
  const { loader, fetches } = harness({ text: 'Not found' });
  await rejects(loader.load(FILE), /無法辨識附件資訊/);
  assert.equal(fetches.length, 0);
});

test('下載回應的類型不是允許的圖片就拒絕', async () => {
  await rejects(harness({ type: 'text/html' }).loader.load(FILE), /下載內容不是圖片/);
  await rejects(harness({ type: 'image/svg+xml' }).loader.load(FILE), /下載內容不是圖片/);
});

test('實際下載位元組超過上限就停止', async () => {
  await rejects(harness({ body: new Uint8Array(2000) }).loader.load(FILE), /超過/);
});

test('下載失敗的 HTTP 狀態回報給使用者', async () => {
  await rejects(harness({ status: 403 }).loader.load(FILE), /HTTP 403/);
});

test('同一張圖同時要求多次只取一次；之後命中快取', async () => {
  const { loader, tools, fetches } = harness();
  const all = await Promise.all([loader.load(FILE), loader.load(FILE), loader.load(FILE)]);
  assert.equal(new Set(all).size, 1);
  assert.equal(await loader.load(FILE), all[0]);
  assert.deepEqual([tools.length, fetches.length], [1, 1]);
});

test('失敗不進快取，下次會重試', async () => {
  let n = 0;
  const { loader, tools } = harness({ text: () => (n++ === 0 ? 'Not found' : info()) });
  await rejects(loader.load(FILE), /無法辨識/);
  assert.match(await loader.load(FILE), /^data:image\/png;base64,/);
  assert.equal(tools.length, 2);
});

test('快取超過總量上限時淘汰最久沒用的', async () => {
  const { loader, tools } = harness({ body: new Uint8Array(900), text: () => info({ size: '900' }) });
  const url = i => ORIGIN + '/api/files/f-' + i;
  for (const i of [1, 2, 3]) await loader.load(url(i));
  await loader.load(url(1));
  await loader.load(url(4));
  assert.equal(tools.length, 4);
  await loader.load(url(1));
  assert.equal(tools.length, 4);
  await loader.load(url(2));
  assert.equal(tools.length, 5);
});

test('clear 之後重新取得', async () => {
  const { loader, tools } = harness();
  await loader.load(FILE);
  loader.clear();
  await loader.load(FILE);
  assert.equal(tools.length, 2);
});

test('合理的附件 id 照常取得', async () => {
  for (const id of ['f-1', 'A_b-9', 'photo.png']) {
    const { loader, tools } = harness();
    await loader.load(ORIGIN + '/api/files/' + id);
    assert.equal(tools.length, 1, id);
  }
});

// 使用者的寫入與讀頁跟下載工具共用同一條 exclusive 佇列：一頁很多圖時，最多只等一個已經送出的圖片呼叫。
test('圖片的工具呼叫一次只佔一個 exclusive 位置', async () => {
  let queue = Promise.resolve();
  const exclusive = fn => { const r = queue.then(fn, fn); queue = r.catch(() => {}); return r; };
  const order = [];
  const loader = createImageLoader({
    profile: profile(),
    callTool: () => exclusive(async () => { order.push('image'); await new Promise(r => setTimeout(r, 5)); return { data: null, text: info() }; }),
    fetcher: async () => new Response(PNG, { headers: { 'Content-Type': 'image/png' } })
  });
  const images = Array.from({ length: 20 }, (_, i) => loader.load(ORIGIN + '/api/files/f-' + i));
  await new Promise(r => setTimeout(r, 1));
  await exclusive(async () => { order.push('save'); });
  await Promise.all(images);
  assert.ok(order.indexOf('save') <= 1, order.join(','));
});

test('回應沒有內容時給明確的中文原因', async () => {
  await rejects(harness({ body: null }).loader.load(FILE), /下載內容是空的/);
  await rejects(harness({ body: new Uint8Array(0) }).loader.load(FILE), /下載內容是空的/);
});

test('內容讀到一半逾時回報「下載逾時」', async () => {
  const loader = createImageLoader({
    profile: profile(),
    timeoutMs: 30,
    callTool: async () => ({ data: null, text: info() }),
    fetcher: async (url, init) => new Response(new ReadableStream({
      start(c) { c.enqueue(PNG.slice(0, 2)); init.signal.addEventListener('abort', () => c.error(init.signal.reason)); }
    }), { headers: { 'Content-Type': 'image/png' } })
  });
  await rejects(loader.load(FILE), /^下載逾時$/);
});
