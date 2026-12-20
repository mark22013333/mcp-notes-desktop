# MCP Notes Desktop

獨立的 macOS 桌面筆記工具，透過可設定的 MCP Client 存取相容的筆記服務。一般讀寫不需 AI、額外後端或 MCP Inspector。

## 安裝

需要 Node.js 22+、npm。建議於 Apple Silicon Mac 進行實機測試。

```bash
npm install
npm test
mkdir -p ~/.config/mcp-notes
cp profile.example.json ~/.config/mcp-notes/profile.local.json
chmod 600 ~/.config/mcp-notes/profile.local.json
```

編輯本機設定檔，填入你有權限使用的 HTTPS Remote MCP URL、OAuth scope 與工具對應資訊。範例使用不可解析的保留網域及虛構工具名稱，必須替換才可連線。設定檔應保留在 repo 之外；請勿將任何真實服務配置或憑證提交至 Git。

```bash
npm start
# macOS Apple Silicon 安裝檔
npm run dist:mac
```

也可使用 `MCP_NOTES_PROFILE` 環境變數指定本機 JSON 路徑。打包不會包含外部設定檔。正式部署應簽署及公證 macOS App。

## 設定方式

`actions` 將 App 內部操作名稱對應到目標 MCP 工具。每個項目設定 `tool`（實際工具名稱）及選用 `keys`（App 頂層參數名稱到遠端參數名稱的對應）。未對應的鍵維持原樣。

| App 操作 | 本機參數（非遠端協定） |
|---|---|
| findNotes | query |
| spaces | 無 |
| readNote | id |
| createNote | pages（包含 title、content），spaceId 或 parentId |
| editNote | noteId、title、content、mode、version |
| tableRead | tableId、limit |
| addRecord | tableId、title、values |
| editRecord | recordId、title、values |

目標伺服器需支援對應的操作語意與內容格式。若遠端結構或參數型別不同，需擴充 adapter。設定僅支援同 origin 的 OAuth Discovery、動態 client 註冊、PKCE S256、loopback callback、refresh token 及 revocation。首次登入會開啟預設瀏覽器，請確認授權範圍。

## 功能

- 側欄工作區與頁面樹，展開時才讀子頁；上方搜尋頁面。
- 新增頁面：側欄工作區標題旁的「＋」新增到該工作區，頁面上方的「新增子頁面」新增到目前頁面底下。建立後重新整理清單，能確定是哪一頁就直接開啟。
- 所見即所得區塊編輯器：標題、清單、待辦、引言、程式碼、表格、分隔線、連結。
- 在空白行或行首輸入 `/` 開啟指令選單（方向鍵選擇、打字篩選），可插入區塊或搜尋並插入頁面連結。
- 頁面連結在 App 內開啟該頁；有未儲存變更時先確認。
- 儲存以讀取時的版本覆蓋整頁（⌘S 或按鈕），成功後重新讀取；重新讀取失敗時顯示「已儲存」，並要先重新載入才能再編輯。原頁有內容時不允許存成空白（沒有可見文字也沒有圖片或密碼的內容都算空白，例如不可見字元、空待辦、空程式碼區塊、只有分隔線）。讀取其他頁面或新增頁面期間編輯器暫時唯讀，完成時若又冒出未存變更會先詢問。唯讀時仍可用 ⌘A、⌘C 複製頁面內容。在目前頁新增子頁後，若伺服器上的此頁已變更，沒有未存變更時自動重新載入，有未存變更時要先重新載入才能再存。編輯器無法無損保留格式、或伺服器標示有 Markdown 表達不了的內容時，頁面改為唯讀，只能在末端附加內容。
- 資料庫：輸入 ID 或網址開啟表格，可新增列、直接編輯儲存格（選項欄位用下拉選單），點列開啟該列頁面。無法辨識的回應顯示原始文字。
- 快捷鍵：⌥⇧N 叫出 App 並快速新增頁面（有開頁就新增子頁面，否則新增到第一個工作區）、⌘S 儲存。
- 頁面有未存變更、或附加區有未送出的內容時，換頁或關閉視窗前會先確認。
- 寫入前確認，未確定版本不允許覆蓋，不自動重試失敗的寫入。密碼等隱藏內容（secret 標籤）原樣保留、不可編輯。

## 安全性與限制

- 連線 URL、工具對應及 scope 由本機 profile 提供，不內嵌任何實際服務資料。
- OAuth Token 只在主程序與本機 OS 安全儲存處理；renderer 不接收 Token。macOS 透過 Electron safeStorage 使用 Keychain 保護加密金鑰。
- 使用 HTTPS、檢查 callback state 和 issuer、禁止跨 origin OAuth 端點、不跟隨 API redirect。
- 遠端內容只經編輯器 schema 或純文字呈現，Markdown 中的原始 HTML 當作文字，不載入遠端腳本或圖片；未整合第三方 AI。
- 尚未完成 macOS 打包驗證。不同 MCP 服務需要各自驗證相容性。
- 尚不支援附件上傳下載 UI、背景選單列及離線同步。
- 請務必取得資料擁有者對第三方應用程式存取的許可。

本專案測試使用虛構資料與 mock transport。沒有真實服務、客戶資料或金鑰。
