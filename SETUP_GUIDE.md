# Couple Log Book — 一步步設定與上架指南（優化版模式二 + GitHub Pages）

跟住以下 **5 個步驟**（全程大概 10 分鐘，**完全免費、唔使綁信用卡**），就可以將你哋兩個人專屬嘅 100% 私人 Log Book 放上網，用手機隨時影相寫日記。

---

## 檔案結構一覽

```text
couple-logbook/
├── gas/
│   └── Code.gs           ← 貼去 Google Apps Script（私人後端）
├── docs/                 ← GitHub Pages 直接讀取呢個資料夾
│   ├── index.html        ← 主網頁（支援加到手機主畫面）
│   ├── styles.css        ← 日系極簡排版 × 浪漫微甜粉彩配色
│   ├── config.js         ← 【唯一需要你填寫的檔案】填入 API 網址與 Client ID
│   ├── app.js            ← 主程式邏輯（白名單登入、批次載入私密縮圖、原圖大圖）
│   ├── cache.js          ← IndexedDB 本機私密快取（登出自動清空）
│   ├── image-utils.js    ← 雙份相片處理（縮圖 + 高清/原圖）
│   ├── manifest.json     ← PWA 手機主畫面設定
│   └── icon.svg          ← App 圖示
└── SETUP_GUIDE.md        ← 本設定指南
```

---

## 步驟 1：建立 100% 私人 Google Sheet 與貼入後端程式

1. 用你擁有 **5 TB Google Drive** 嘅 Google 帳號打開 [Google Sheets](https://sheets.google.com)，按「**建立空白試算表**」，改個名例如 `Couple Log Book DB`。
   - **重要**：份 Google Sheet 保持預設的「**受限制（私人）**」，**千祈唔好**開公開連結。
2. 喺試算表頂部選單按：**擴充功能 (Extensions) → Apps Script**。
3. 刪走編輯器入面預設嘅 `function myFunction() {}`，將本專案 `gas/Code.gs` 嘅**全部內容**複製貼入去，按 `Ctrl+S`（或 `Cmd+S`）儲存。
4. 喺上方工具列函式下拉選單揀選 **`setupLogbook`**，然後按 **「執行 (Run)」**。
5. 第一次執行會彈出 Google 權限確認（因為係你自己寫嘅私人程式）：
   - 按 **「審查權限」** → 揀你嘅 Google 帳號 → 如見到警告畫面按左下角 **「進階」** → **「前往 xxx（不安全）」** → **「允許」**。
6. 執行成功後，返去你張 Google Sheet，就會見到自動建好：
   - **`Entries`** 分頁（存放所有日記紀錄）
   - **`Config`** 分頁（存放情侶標題、紀念日、2 人白名單）
   - 同時間你嘅 Google Drive 亦自動建好 100% 私人資料夾 **`Couple Log Book Photos`**（內含 `_thumbnails` 子資料夾）。

---

## 步驟 2：於 `Config` 分頁填寫你哋兩個人嘅白名單

打開 Google Sheet 嘅 **`Config`** 分頁，修改 **B 欄** 嘅值（日後隨時可以直接喺度改，唔使改程式）：

- `couple_title`：頂部顯示標題（例如 `Alex & Chloe`）
- `anniversary_date`：在一起日期（格式 `YYYY-MM-DD`，例如 `2025-07-24`）
- `user1_email`：你嘅 Gmail 地址
- `user1_name`：你嘅暱稱（預設柔和玫瑰粉 `#E57C98`）
- `user2_email`：另一半嘅 Gmail 地址
- `user2_name`：另一半嘅暱稱（預設柔和淡紫 `#9E88DC`）
- `google_client_id`：留待 **步驟 3** 攞到後貼返入去

---

## 步驟 3：免費開 Google OAuth 用戶端 ID（免綁信用卡，3 分鐘完成）

1. 前往 [Google Cloud Console](https://console.cloud.google.com/)，按頂部專案選單 → **「新增專案」**（名可填 `Couple Log Book`）→ 建立後切換去呢個專案。
2. 左側選單進入 **「Google Auth Platform / OAuth 同意畫面 (OAuth consent screen)」**：
   - 對象 (Audience / User Type) 揀 **外部 (External)**，按建立。
   - 填入應用程式名稱（例如 `Our Log Book`）同你嘅 Email。
   - 進入 **「目標對象 / 測試使用者 (Test users)」** → 按 **「新增使用者 (Add users)」**，加入**你同另一半兩個 Gmail 地址**並儲存。
   > 💡 **小貼士**：保持「測試中 (Testing)」狀態就夠，**完全唔使提交 Google 審核**，亦永遠免費，而且額外多一層保障，只有你哋兩個 Gmail 先可以通過 Google 登入！
3. 左側選單進入 **「用戶端 / 憑證 (Clients / Credentials)」** → **「建立用戶端 / 建立 OAuth 用戶端 ID」**：
   - 應用程式類型揀：**網頁應用程式 (Web application)**。
   - 名稱填 `GitHub Pages Frontend`。
   - 喺 **「已授權的 JavaScript 來源 (Authorized JavaScript origins)」** 按「新增 URI」，填入你嘅 GitHub Pages 網域：
     ```text
     https://<你的GitHub用戶名>.github.io
     ```
     ⚠️ **注意**：只填到 `.github.io` 就停，**唔好**加結尾斜線 `/`，亦**唔好**加 repo 名！
   - 按「建立」，複製產生出嚟嘅 **用戶端 ID**（格式係 `123456789-xxxx.apps.googleusercontent.com`）。
4. 將呢個 **用戶端 ID** 貼返入 Google Sheet 嘅 `Config` 分頁 **`google_client_id`** 嗰格！

---

## 步驟 4：將 Apps Script 部署成 Web App 後端

1. 返去 Apps Script 編輯器，按右上角藍色掣 **「部署 (Deploy)」 → 「新增部署作業 (New deployment)」**。
2. 按齒輪揀選類型：**「網頁應用程式 (Web app)」**。
3. 關鍵設定（請務必跟足）：
   - **執行身分 (Execute as)**：**我 (Me)**（確保兩個人上傳嘅相都全數存入你嘅 5 TB 空間，並由你嘅帳號讀寫私人 Sheet／Drive）
   - **誰可以存取 (Who has access)**：**任何人 (Anyone)**（放心：呢個只係容許 GitHub Pages 網頁連線，所有請求進入 `Code.gs` 第一關就會強制檢查 2 人 Google 白名單，陌生人完全存取唔到任何資料）
4. 按 **「部署 (Deploy)」**，複製產生出嚟嘅 **網頁應用程式網址**（以 `https://script.google.com/macros/s/.../exec` 結尾）。

---

## 步驟 5：填入 `docs/config.js` 並開啟 GitHub Pages

1. 打開本專案的 `docs/config.js`，將兩個值換成你剛才攞到嘅網址同 Client ID：
   ```js
   window.LOGBOOK_CONFIG = {
     GAS_API_URL: 'https://script.google.com/macros/s/你的部署ID/exec',
     GOOGLE_CLIENT_ID: '你的用戶端ID.apps.googleusercontent.com',
     FALLBACK_TITLE: 'Our Log Book'
   };
   ```
2. 喺 GitHub 建立一個新 Repository（例如 `our-logbook`），將本專案檔案上傳（Push 或直接喺 GitHub 網頁 Upload files）。
   > 🔒 **私隱安心確認**：免費 GitHub Pages 需要 Repo 為 Public，但入面**完全唔包含**你哋嘅相片、日記、Gmail 名單或任何私密資料——所有資料都 100% 鎖喺你私人 Google Sheet、私人 Google Drive 同後端白名單！
3. 進入 GitHub Repo 嘅 **Settings → Pages**：
   - **Source**：`Deploy from a branch`
   - **Branch**：揀 `main`，資料夾揀 **`/docs`**，按 **Save**。
4. 等約 1–2 分鐘，頁面頂部會出現你哋專屬網址：
   `https://<你的GitHub用戶名>.github.io/<repo名>/`
5. 打開網址，用你或者另一半嘅 Gmail 撳「使用 Google 帳號登入」即可開始使用！

---

## 手機加入主畫面（當原生 App 用）

- **iPhone (Safari)**：打開條網址 → 按底部中間 **「分享 ⬆️」** → 向下碌按 **「加入主畫面」**。
- **Android (Chrome)**：打開條網址 → 按右上角 **「⋮」** → 按 **「加到主畫面 / 安裝應用程式」**。

---

## 常見問題 & 小貼士

- **點解我改完 `Code.gs` 冇生效？**
  喺 Apps Script 改完程式後，必須按 **「部署 → 管理部署作業 → 編輯 (鉛筆圖示) → 版本揀『新版本』→ 部署」** 先會更新，網址唔會變。
- **點樣救返唔小心刪除嘅日記？**
  打開你份 Google Sheet 嘅 `Entries` 分頁，搵返嗰一行，將最後一欄 `deleted` 入面嘅 `TRUE` 刪走，網頁重新整理就即刻返返嚟，連相都完好無缺！
- **另一半登入時出現「存取被攔截」點算？**
  檢查兩處：1) Google Sheet `Config` 分頁嘅 `user2_email` 有冇打錯字或前後多咗空格；2) Google Cloud Console 嘅 OAuth「測試使用者 (Test users)」有冇加入對方嘅 Gmail。
