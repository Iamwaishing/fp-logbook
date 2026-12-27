/**
 * ============================================================================
 * Couple Log Book — 前端設定檔
 * ============================================================================
 * 請依照 SETUP_GUIDE.md 的步驟，將下面兩個值換成你自己的網址與 Client ID。
 * 注意：這兩個值屬於公開前端設定，真正保護你私隱的是 Google Apps Script 後端
 * 的 2 人 Email 白名單驗證與 100% 私人 Drive 權限。
 */
window.LOGBOOK_CONFIG = {
  // 1. 貼上你的 Google Apps Script 部署後 Web App 網址（以 /exec 結尾）
  GAS_API_URL: 'https://script.google.com/macros/s/AKfycbwCRmeNiCt9MJ40KxHBbYbregaJ7uKRk5pZ9nY_hcEZoCsb1jIdOmzIMd9vX9dnh3bz_Q/exec',

  // 2. 貼上你的 Google Cloud OAuth 2.0 用戶端 ID（以 .apps.googleusercontent.com 結尾）
  GOOGLE_CLIENT_ID: '487788970800-npjtt2rsqid0748pflqe4np7dr7l7v7v.apps.googleusercontent.com',

  // 登入頁在驗證前顯示的預設標題（登入後會自動讀取 Google Sheet Config 分頁內的標題）
  FALLBACK_TITLE: 'Our Log Book'
};
