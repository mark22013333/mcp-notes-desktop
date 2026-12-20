# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 指令

```bash
npm test                      # node --test test/*.test.cjs；純 Node 內建，不需 npm install 也能跑
node --test --test-name-pattern="SSE" test/core.test.cjs   # 只跑名稱符合的測試
npm start                     # electron .（需先 npm install）
npm run dist:mac              # electron-builder，產出 Apple Silicon DMG
```

沒有 lint、bundler 或 TypeScript。原始碼為 CommonJS（`.cjs`），renderer 為純瀏覽器 JS，直接由 `index.html` 載入。

執行期設定檔路徑：`$MCP_NOTES_PROFILE`，預設 `~/.config/mcp-notes/profile.local.json`（格式見 `profile.example.json`）。profile 不存在或驗證失敗時 App 仍會啟動，只是 `configured:false`，登入會被拒。

## 架構

Electron 三層，安全邊界是設計重點：

- **`src/core.cjs`**：不依賴 Electron 的純邏輯，測試全部針對這層。包含 profile 驗證（`verifyProfile`）、OAuth 2.1 流程（同 origin discovery → 動態 client 註冊 → PKCE S256 → `127.0.0.1` 隨機埠 loopback callback → token／refresh／revoke）、MCP Streamable HTTP client（`MCP` 類別：`initialize` → `notifications/initialized`、`Mcp-Session-Id`、JSON 或 SSE 回應、`tools/list` 分頁）、`extract`（把 `structuredContent` 或單一 JSON 文字轉成 `{data,text}`）、`validate`（App 操作的參數白名單）、`mapAction`（App 操作名 → profile 指定的遠端工具名與參數鍵）。所有網路函式都接受可注入的 `fetcher`，測試以 mock `Response` 取代真實伺服器。
- **`src/main.cjs`**：主程序。持有 token（`safeStorage` 加密存到 `userData/session.enc`；Linux 的 `basic_text` 後端視為不安全而不落地）。IPC 透過 `handle()` 註冊，每個 handler 都會檢查來源 frame（`trusted`），並以 `exclusive()` 佇列序列化執行。`notes:call` 的流程是 `validate` → 寫入類操作跳原生確認對話框 → `mapAction` → `mcp.call`。
- **`src/text-format.cjs`**：伺服器的工具都沒有 outputSchema，`spaces`／`findNotes`／`readNote` 回的是純文字。`main.cjs` 在 `extract` 得到 `data:null` 時，依操作名稱用這裡的解析器轉成結構化資料：工作區清單是縮排的 `- 標題 (id: …)`；搜尋結果每筆是 `- 標題` 加上縮排的 `key: value`；頁面是 `# 標題`、header 行、`child pages:` 清單，本文在 `<content>…</content>` 裡，版本號來自 `version:`。解析失敗就回 `null`，UI 退回原始回應檢視。頁面之間的連結是指向 `…/p/<id>` 的一般 Markdown 連結。
- **`src/preload.cjs`**：`contextBridge` 只暴露 `window.notes` 的六個方法；renderer 永遠拿不到 token。
- **`src/renderer.js`**：UI 狀態機（create／read／append／replace 模式），只用 `textContent` 顯示遠端內容，未知回傳格式時引導使用者看「原始回應」面板。

### 新增或修改一個 App 操作要同步的地方

操作名稱是寫死在多處的契約，漏一處就會被擋或繞過確認：

1. `core.cjs` 的 `validate`：`keys`（允許的參數）與 `required`。
2. `main.cjs` 的寫入操作清單（`['createNote','editNote','addRecord','editRecord']`），決定是否跳確認對話框。
3. `renderer.js` 的呼叫端。
4. `profile.example.json` 與 README 的操作對照表。

現況備註：`validate` 已允許 `downloadAttachment` 與 `tableRead.where`，但 README、範例 profile、UI 都還沒有對應。

## 必須維持的不變式

- 遠端端點一律 HTTPS 且與 profile `server` 同 origin（`sameOrigin`／`verifyMetadata`）；請求都帶 `redirect:'error'` 與逾時。
- `editNote` 的 `replace` 模式必須帶讀取時的整數 `version`，且不接受 `force` 等白名單外參數；失敗的寫入不自動重試。
- `mapAction` 拒絕 `__proto__`／`constructor`／`prototype` 與目的鍵衝突，輸出用 `Object.create(null)`。
- BrowserWindow 維持 `contextIsolation`、`sandbox`、禁止 `nodeIntegration`、封鎖新視窗與導覽。
- 這是公開 repo：測試與範例只用 `*.example.invalid` 網域與虛構工具名（`demo_*`）。真實 profile 檔（`*.local.json`、`profile.json`）與 `*.enc` 已被 `.gitignore` 排除，不可提交。
- 支援的 MCP 協定版本清單在 `MCP.init()`（`2025-03-26`、`2025-06-18`、`2025-11-25`）。

## 現況限制（README）

尚未對任何真實遠端服務實機登入，也還沒完成 macOS 打包與完整 UI 驗證；測試只涵蓋 `core.cjs`，`main.cjs`／`renderer.js` 沒有自動化測試。
