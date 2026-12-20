const { validate, mapAction } = require('./core.cjs');
const { parseAttachment } = require('./text-format.cjs');

const MB = 1024 * 1024;
const fail = message => { throw new Error(message); };

// 只接受頁面 Markdown 裡那種 `<profile origin>/api/files/<id>`；其他網址不送出任何請求。
// URL 解析會默默吃掉 tab、換行與空的 ? #，所以先看原字串；id 只收檔案 id 的字元，不收 %、/ 與 ..。
const FILE_ID = /^\/api\/files\/(?!.*\.\.)[A-Za-z0-9._-]+$/;
function attachmentUrl(input, origin) {
  if (typeof input !== 'string' || /[\u0000-\u001f\u007f?#]/.test(input)) return null;
  let u;
  try { u = new URL(input); } catch { return null; }
  if (u.protocol !== 'https:' || u.origin !== origin || u.username || u.password) return null;
  return FILE_ID.test(u.pathname) ? u.href : null;
}

const imageType = value => {
  const type = String(value ?? '').split(';')[0].trim().toLowerCase();
  return /^image\/[a-z0-9.+-]+$/.test(type) && type !== 'image/svg+xml' ? type : null;
};

const httpsUrl = value => {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch { return null; }
};

async function readLimited(response, maxBytes, tooLarge) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) fail(tooLarge);
  if (!response.body) fail('下載內容是空的');
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      let step;
      try { step = await reader.read(); } catch (e) { fail(e?.name === 'TimeoutError' ? '下載逾時' : '下載中斷'); }
      if (step.done) break;
      total += step.value.byteLength;
      if (total > maxBytes) fail(tooLarge);
      chunks.push(step.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (total === 0) fail('下載內容是空的');
  return Buffer.concat(chunks);
}

// 頁面圖片的取得流程：附件網址 → profile 對應的下載工具 → 預簽名連結 → data URL。
// 快取以附件網址為 key，進行中的請求也放進去，同一張圖同時被要求只送一次。
function createImageLoader({ profile, callTool, fetcher = fetch, maxBytes = 20 * MB, cacheBytes = 200 * MB, timeoutMs = 30000 }) {
  const cache = new Map();
  let used = 0;
  const tooLarge = '圖片超過 ' + Math.round(maxBytes / MB * 10) / 10 + ' MB 上限';
  // callTool 會排進主程序的 exclusive 佇列，使用者的寫入與讀頁也在那裡排隊。
  // 圖片的工具呼叫在這裡先一個接一個，佇列裡同時最多一個，使用者的操作最多等一張圖。
  let turn = Promise.resolve();
  const callInTurn = (name, args) => {
    const result = turn.then(() => callTool(name, args));
    turn = result.catch(() => {});
    return result;
  };

  async function fetchImage(file) {
    if (!profile.actions?.downloadAttachment) fail('profile 未設定 downloadAttachment，無法顯示圖片');
    const mapped = mapAction(profile, 'downloadAttachment', validate('downloadAttachment', { file }));
    const result = await callInTurn(mapped.name, mapped.args);
    const info = result.data && typeof result.data === 'object' ? result.data : parseAttachment(result.text ?? '');
    const size = Number(info?.size);
    if (!info || !/^\d+$/.test(String(info.size ?? '').trim()) || !info.download_url) fail('無法辨識附件資訊');
    if (!imageType(info.content_type)) fail('不是可顯示的圖片格式');
    if (size > maxBytes) fail(tooLarge);
    const url = httpsUrl(info.download_url) ?? fail('下載連結不是 HTTPS');
    let response;
    try {
      // 預簽名連結自帶授權，不送 Authorization 或 cookie，也不跟隨轉址。
      response = await fetcher(url, { redirect: 'error', credentials: 'omit', headers: {}, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) { fail(e?.name === 'TimeoutError' ? '下載逾時' : '下載失敗'); }
    if (!response.ok) fail('下載失敗 HTTP ' + response.status);
    const type = imageType(response.headers.get('content-type')) ?? fail('下載內容不是圖片');
    const bytes = await readLimited(response, maxBytes, tooLarge);
    return 'data:' + type + ';base64,' + bytes.toString('base64');
  }

  function evict() {
    for (const [key, entry] of cache) {
      if (used <= cacheBytes || cache.size <= 1) return;
      if (entry.size === 0) continue;
      cache.delete(key);
      used -= entry.size;
    }
  }

  return {
    load(input) {
      const file = attachmentUrl(input, profile.origin);
      if (!file) return Promise.reject(new Error('只顯示此服務的附件圖片'));
      const hit = cache.get(file);
      if (hit) {
        cache.delete(file);
        cache.set(file, hit);
        return hit.promise;
      }
      const entry = { size: 0, promise: null };
      entry.promise = fetchImage(file).then(src => {
        if (cache.get(file) === entry) { entry.size = src.length; used += src.length; evict(); }
        return src;
      }, e => {
        if (cache.get(file) === entry) cache.delete(file);
        throw e;
      });
      cache.set(file, entry);
      return entry.promise;
    },
    clear() { cache.clear(); used = 0; }
  };
}

module.exports = { createImageLoader, attachmentUrl };
