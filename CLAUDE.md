# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 指令

```bash
npm install
npm test                      # node --test：test/*.test.cjs（core）＋ test/*.test.mjs（renderer；editor.test 用 happy-dom 跑真的 TipTap 編輯器，需 node_modules）
node --test --test-name-pattern="SSE" test/core.test.cjs   # 只跑名稱符合的測試
npm run build                 # vite build：src/index.html → renderer-dist/
npm start                     # vite build && electron .
npm run dist:mac              # vite build && electron-builder，產出 Apple Silicon DMG
```

沒有 lint 或 TypeScript。package 是 `"type":"module"`：主程序與 preload 維持 CommonJS（`.cjs`、不打包）；renderer 是 ESM，由 Vite（`vite.config.js`，root 為 `src/`）打包到 `renderer-dist/`（已 gitignore）。electron-builder 的 `files` 只收 `src/*.cjs`、`renderer-dist/**/*` 與 `package.json`；TipTap 等套件都在 devDependencies，因為已打包進 renderer-dist，不需要進 app 的 node_modules。

執行期設定檔路徑：`$MCP_NOTES_PROFILE`，預設 `~/.config/mcp-notes/profile.local.json`（格式見 `profile.example.json`）。profile 不存在或驗證失敗時 App 仍會啟動，只是 `configured:false`，登入會被拒。

## 架構

Electron 三層，安全邊界是設計重點：

- **`src/core.cjs`**：不依賴 Electron 的純邏輯，測試全部針對這層。包含 profile 驗證（`verifyProfile`）、OAuth 2.1 流程（同 origin discovery → 動態 client 註冊 → PKCE S256 → `127.0.0.1` 隨機埠 loopback callback → token／refresh／revoke）、MCP Streamable HTTP client（`MCP` 類別：`initialize` → `notifications/initialized`、`Mcp-Session-Id`、JSON 或 SSE 回應、`tools/list` 分頁）、`extract`（把 `structuredContent` 或單一 JSON 文字轉成 `{data,text}`）、`validate`（App 操作的參數白名單）、`mapAction`（App 操作名 → profile 指定的遠端工具名與參數鍵）。所有網路函式都接受可注入的 `fetcher`，測試以 mock `Response` 取代真實伺服器。
- **`src/images.cjs`**：頁面圖片的取得流程（純邏輯、可注入 `callTool` 與 `fetcher`，測試在 `test/images.test.cjs`）。只接受 `<profile origin>/api/files/<id>`（HTTPS、無帳密；原字串不得含控制字元、`?`、`#`；id 只收英數、`.`、`_`、`-` 且不得含 `..`），其他網址不送任何請求 → profile 沒有 `downloadAttachment` 對應就回原因 → `validate`＋`mapAction` 呼叫下載工具 → `parseAttachment` 解析 `key: value` → `content_type` 須為 `image/*` 且不是 SVG、`size` 為整數且不超過 20 MB → 預簽名 `download_url` 必須 HTTPS，`fetch` 帶 `redirect:'error'`、`credentials:'omit'`、不帶任何標頭、有逾時，回應類型與實際位元組數再檢查 → 回 `data:<type>;base64,…`。依附件網址做記憶體快取（總量上限、淘汰最久沒用的），進行中的請求共用，失敗不進快取；登入登出時 `clear()`。下載工具的呼叫在 loader 內一個接一個，主程序 exclusive 佇列裡同時最多一個圖片呼叫，使用者的寫入與讀頁最多等一張圖。下載錯誤一律中文：沒有內容回「下載內容是空的」、讀到一半逾時回「下載逾時」。
- **`src/main.cjs`**：主程序。持有 token（`safeStorage` 加密存到 `userData/session.enc`；Linux 的 `basic_text` 後端視為不安全而不落地）。IPC 透過 `handle()` 註冊，每個 handler 都會檢查來源 frame（`trusted`），並以 `exclusive()` 佇列序列化執行。`notes:call` 的流程是 `validate` → 寫入類操作跳原生確認對話框 → `mapAction` → `mcp.call`。`notes:image` 例外：handler 不進 `exclusive()`（圖片多時會擋住讀寫），只有呼叫下載工具那一步進佇列（token refresh 與 MCP session 不能併發），而且 `images.cjs` 讓這些呼叫一次只排一個；下載預簽名連結在佇列外；失敗回 `{error}` 而不是丟 IPC 錯誤。renderer 有未存變更時 `beforeunload` 會擋下關閉，主程序以 `will-prevent-unload` 跳確認框（判斷邏輯是 `core.cjs` 的 `unloadHandler`）。
- **`src/text-format.cjs`**：伺服器的工具都沒有 outputSchema，`spaces`／`findNotes`／`readNote`／`downloadAttachment` 回的是純文字。`main.cjs` 在 `extract` 得到 `data:null` 時，依操作名稱用這裡的解析器轉成結構化資料：工作區清單是縮排的 `- 標題 (id: …)`，括號內 id 後可能有 `locked: no access`（解析成 `locked` 欄位，這種頁 readNote 會回 Not found，側欄顯示為不可點）；搜尋結果每筆是 `- 標題` 加上縮排的 `key: value`；頁面是 `# 標題`、header 行、`child pages:` 清單，本文在 `<content>…</content>` 裡，版本號來自 `version:`。解析失敗就回 `null`，UI 顯示「無法辨識」錯誤（資料庫則顯示原始回應）。附件資訊每行 `key: value`（`parseAttachment`，同 key 取第一次）。頁面之間的連結是指向 `…/p/<id>` 的一般 Markdown 連結；頁面圖片是 `![alt](<origin>/api/files/<id>)`。
- **`src/preload.cjs`**：`contextBridge` 只暴露 `window.notes` 的七個方法（含 `image(url)`）；renderer 永遠拿不到 token。`notes:status` 另回 profile `server` 的 origin，renderer 用它辨識與產生頁面連結。
- **renderer**（Vite 打包，`src/index.html` 是入口，CSP 維持 `script-src 'self'`、`style-src 'self'`、`connect-src 'none'`）：
  - `src/renderer/markdown.js`：Markdown 與 TipTap 文件互轉的唯一路徑。用 `MarkdownManager`（不需 editor，可在 Node 測）加 `getSchema`。`<secret …>…</secret>` 是不可編輯的 inline atom，序列化逐字輸出；HTML 重新解析（複製貼上、拖放）時 `span[data-secret]` 一律還原成 secret 節點、raw 原樣保留，不退化成文字；原始 HTML 一律當字面文字（覆寫 `parseHTMLToken`，不走 DOMParser）。`load()` 做無損檢查：解析再序列化，經 `normalize`（只容許行尾空白、首尾換行與表格欄寬／分隔線長度）後須與原文相同。`toMarkdownChecked()` 在寫回前先確認每個 secret 的 raw 正好是 tokenizer 會讀成一個 secret 的整段文字（與載入同一個正規式 `SECRET`），再確認輸出讀回來是同一份文件。顯示層的圖片節點用 NodeView：向主程序 `window.notes.image` 要 data URL，只放進畫面上的 `<img>`；節點的 `src`、序列化與 `renderHTML`（複製出去的 HTML）永遠是原始網址，失敗時保留佔位並寫出原因（CSP 維持 `img-src 'self' data:`，不加遠端主機）。同一個編輯器的 NodeView 經一條佇列一次只要一張，輪到時 NodeView 已被移除（換頁、刪除）就不送出。貼上與拖放的 `span.image-placeholder` 與 `img` 只收 http(s) 網址；`toMarkdownChecked()` 擋下任何 data URL 圖片，所以原文含 data URL 圖片的頁面無損檢查不過、只能附加。連結只允許 http/https/mailto，同 origin 的 `/p/<id>` 標成頁面連結。
  - `src/renderer/model.js`：純資料與 reducer。狀態為 `auth`（unconfigured／signedOut／signedIn）、`activity`（idle／pending(動作名, replacesPage)／failed(動作名, 訊息)／info，每個動作開始時清掉上一次的錯誤；`replacesPage` 表示動作完成時會換掉頁面內容）、`view`（empty／page／database／search／failed；開頁或開資料庫失敗時進 failed，不保留上一頁）、頁面 `edit`（clean／dirty／saving／stale：已寫入但重新讀取失敗，手上的 version 已過期，要按「重新載入」才能再編輯／outdated：伺服器上的此頁已變更但畫面上有未存修改，不能存、算未存變更，同樣要重新載入）、`draft`（附加區有未送出的內容，也算未存變更）、`nav`（導覽歷史：`back`／`current`／`forward`，項目是 `{kind:'page'|'database', id}`；`visit` 動作以 push／back／forward 移動，重開同頁不推入，搜尋結果使 current 為 null；每次移動後收掉 back／forward 頂端與 current 相同的項目，按「←」「→」一定換到另一個位置）與 `capability`（replace／appendOnly(原因)）。`capability()` 在 version 非整數、meta 有「Markdown 表達不了」的 key、或無損檢查失敗時給 appendOnly。另有資料庫回應解析 `parseTable`、欄位值轉換 `toValue`，以及從格式未知的 createNote 回應或前後子頁清單找出新頁 id 的 `createdPageId`（認不出回 null）。
  - `src/renderer/actions.js`：所有遠端呼叫與狀態轉移（讀頁、儲存、附加、新增頁面／子頁面、資料庫查詢／新增列／編輯儲存格），以注入的 `notes` 呼叫，測試用 mock。開頁與開資料庫（含上一頁／下一頁）一律走 `go(entry, via)`：讀取中直接不動（與停用的按鈕一致，快捷鍵與側鍵不會先問離開再什麼都不做），否則先 `leaveOk`，完成時經 `commitGuard` 守門，通過才移動歷史；拒絕離開時頁面與歷史都不變；讀取失敗時歷史仍移到目標，按上一頁能回去；前進後退一律重新讀取。寫入成功但之後的重新讀取失敗時，一律回報「已寫入」並另外提示重新載入，不可讓使用者以為失敗而重送（append 與 addRecord 沒有版本保護，重送會重複）。replace 另有防線：原頁有內容、寫回內容是空白時拒絕送出（`isEmptyDoc`，見不變式；append 共用）。在目前頁新增子頁後，重讀到的父頁若版本或內文變了，沒有未存變更就重新載入，有就轉 outdated。
  - `src/renderer/editor.js`：TipTap 頁面編輯器（`injectCSS:false`，樣式由 renderer.js import）、`/` 指令選單（`@tiptap/suggestion`，`startOfLine`）、頁面連結點擊導覽。換頁一律走 `loadDocument`：用 `EditorState.create` 換掉整個狀態，history 外掛重新 init。只把載入標成不進歷史不夠：上一頁的步驟還在，全選刪除／全選貼上這種整份文件的步驟對映後會留下來，⌘Z 就把上一頁換進目前頁並可存回。附加區同樣走 `loadDocument`；`src/renderer.js` 不得出現 `setContent`／`clearContent`（測試會擋）。
  - `src/renderer/sidebar.js`：側欄寬度規則（180–520 px，上限再隨視窗寬度收窄讓主區至少保留 520 px；方向鍵步距、Home／End）；存的是使用者選的寬度，視窗縮小時只改顯示寬度；寬度存在 renderer 的 `localStorage`（`sidebarWidth`）。
  - `src/renderer.js`：入口，把 store 狀態畫到 DOM（遠端字串只經 `textContent` 或編輯器 schema），接上事件：標頭「←」「→」、⌘[／⌘]、滑鼠側鍵（button 3／4）；側欄分隔把手（拖曳、方向鍵、雙擊恢復預設）。

### 新增或修改一個 App 操作要同步的地方

操作名稱是寫死在多處的契約，漏一處就會被擋或繞過確認：

1. `core.cjs` 的 `validate`：`keys`（允許的參數）與 `required`。
2. `main.cjs` 的寫入操作清單（`['createNote','editNote','addRecord','editRecord']`），決定是否跳確認對話框。
3. `src/renderer/actions.js` 的呼叫端。
4. `profile.example.json` 與 README 的操作對照表。

`downloadAttachment` 是唯讀操作，只由主程序的 `images.cjs` 呼叫，不在寫入確認清單。現況備註：`validate` 已允許 `tableRead.where`，但 README、範例 profile、UI 都還沒有對應。

## 必須維持的不變式

- 遠端端點一律 HTTPS 且與 profile `server` 同 origin（`sameOrigin`／`verifyMetadata`）；請求都帶 `redirect:'error'` 與逾時。唯一例外是圖片的預簽名下載連結（不同主機）：只在主程序下載、必須 HTTPS、不帶授權與 cookie，且只有附件網址通過 profile origin 檢查後才會取得。
- 圖片節點的 `src` 永遠是原始 Markdown 網址；data URL 只存在於 NodeView 的 `<img>`，不進文件模型與序列化。貼上與拖放只把 http(s) 網址解析成圖片，`toMarkdownChecked` 擋下任何 data URL 圖片當最後防線。
- 圖片載入不拖慢使用者操作：exclusive 佇列裡同時最多一個圖片的工具呼叫，離開頁面後還沒送出的圖片請求不再送出。
- 導覽歷史的 back／forward 頂端永遠不等於目前位置（`visit` 收斂），按「←」一定換到另一個位置或停用。
- `editNote` 的 `replace` 模式必須帶讀取時的整數 `version`，且不接受 `force` 等白名單外參數；失敗的寫入不自動重試。
- `mapAction` 拒絕 `__proto__`／`constructor`／`prototype` 與目的鍵衝突，輸出用 `Object.create(null)`。
- BrowserWindow 維持 `contextIsolation`、`sandbox`、禁止 `nodeIntegration`、封鎖新視窗與導覽。
- 這是公開 repo：測試與範例只用 `*.example.invalid` 網域與虛構工具名（`demo_*`）。真實 profile 檔（`*.local.json`、`profile.json`）與 `*.enc` 已被 `.gitignore` 排除，不可提交。
- 編輯器的 undo／redo 只能回到「這次載入的內容」與「這次載入後在這一頁做的編輯」：換頁、存檔重讀、附加後清空一律經 `loadDocument` 重建 EditorState，不用會留下歷史步驟的 `setContent`／`clearContent`。
- `replacesPage` 的動作進行中（含新增頁面），頁面編輯器、標題與附加區都是唯讀，打的字不能在載入完成時無聲消失。第二道防線：開頁、開資料庫、搜尋、登出、新增頁面在完成、換掉主區內容之前，一律重新檢查 `hasUnsavedChanges`（`commitGuard`）；發起時沒有未存變更、等待期間才冒出的也要問過，拒絕就保留原頁。新增會切換主區內容的非同步流程時要套同一個守門。
- 「空」以文件層級的可見內容判斷（`isEmptyDoc`）：沒有可見文字、也沒有圖片或密碼節點就算空，不列舉字元；空待辦、空程式碼區塊、分隔線都算空。replace 的空白防線與 append 共用。
- 唯讀的頁面編輯器（讀取中、stale、outdated）仍要能聚焦，⌘A 只選編輯器內容，讓使用者能先複製未存的內容。
- 編輯器唯讀時，任何改動文件的 transaction 都由 `readOnlyGuard`（`src/renderer/editor.js`）擋下，主編輯器與附加區都掛著。唯讀時 `onUpdate` 不回報變更，若讓程式插入（例如頁面連結挑選框）改動了文件，重載時會無聲消失。換頁走 `loadDocument` 的 `updateState`，不是 transaction，不受影響。
- secret 的原始標籤不得在任何路徑上被改寫：HTML 重新解析保留成 secret 節點，raw 不是單一完整標籤時由 `toMarkdownChecked` 停止寫入。
- 支援的 MCP 協定版本清單在 `MCP.init()`（`2025-03-26`、`2025-06-18`、`2025-11-25`）。

## 現況限制（README）

已對一個真實服務做過唯讀實機驗證（讀樹、讀頁、搜尋、頁面連結導覽、`/` 選單）；寫入只用 mock 測過。還沒完成 macOS 打包驗證。`main.cjs` 與 `src/renderer.js` 的 DOM 綁定沒有自動化測試；renderer 的 markdown／model／actions／導覽歷史有，圖片取得流程（`images.cjs`）與圖片 NodeView 有，`editor.js` 以 happy-dom 經 keymap 送真實按鍵測跨頁 undo／redo、草稿回報與貼上解析；端到端的鍵盤情境用 Electron mock harness 驗證過（不在 repo）。
