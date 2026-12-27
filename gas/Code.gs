/**
 * ============================================================================
 * Couple Log Book — Google Apps Script 後端 (優化版模式二：100% 私人)
 * ============================================================================
 * 功能特色：
 * 1. Google OAuth 白名單驗證（只放行 Config 分頁內設定的 2 個 Gmail）
 * 2. 簽發 30 日有效 HMAC-SHA256 加密通行證（手機免每小時重登）
 * 3. 自動建立 Google Sheet 雙分頁（Entries + Config）與 100% 私人 Google Drive 相簿資料夾
 * 4. 優化版模式二相片儲存：原圖存於私人資料夾，縮圖存於私人 _thumbnails 子資料夾
 * 5. 嚴格路徑隔離：讀取相片時強制檢查檔案必須位於專屬相簿資料夾內，防止越權讀取
 * 6. 軟刪除保護（Soft Delete）：刪除只會標記 deleted=TRUE，隨時可於 Google Sheet 復原
 * ============================================================================
 */

const SHEET_ENTRIES = 'Entries';
const SHEET_CONFIG = 'Config';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 日
const MAX_BATCH_PHOTOS = 8;

const ENTRIES_HEADERS = [
  'id',
  'date',
  'author_email',
  'author_name',
  'title',
  'content',
  'mood',
  'tags',
  'location',
  'photos_json',
  'drive_links',
  'liked_by',
  'created_at',
  'updated_at',
  'deleted'
];

/**
 * 【首次設定必按一次】
 * 在 Apps Script 編輯器上方選單揀選 setupLogbook，然後按「執行 (Run)」。
 * 它會自動：
 * 1. 建立 Entries 與 Config 兩個分頁及欄位標題
 * 2. 在你的 Google Drive 建立私人資料夾「Couple Log Book Photos」與「_thumbnails」子資料夾
 * 3. 產生隨機 64 字元 Session 加密金鑰（存於 Script Properties，不會出現在試算表內）
 */
function setupLogbook() {
  const ss = getSpreadsheet_();
  const props = PropertiesService.getScriptProperties();

  // 1. 產生或保留加密金鑰
  if (!props.getProperty('SESSION_SECRET')) {
    props.setProperty('SESSION_SECRET', generateRandomHex_(32));
  }

  // 2. 建立 Entries 分頁
  let entriesSheet = ss.getSheetByName(SHEET_ENTRIES);
  if (!entriesSheet) {
    entriesSheet = ss.insertSheet(SHEET_ENTRIES);
  }
  if (entriesSheet.getLastRow() === 0) {
    entriesSheet.appendRow(ENTRIES_HEADERS);
    entriesSheet.getRange(1, 1, 1, ENTRIES_HEADERS.length)
      .setFontWeight('bold')
      .setBackground('#FFF0F5')
      .setFontColor('#3B2E38');
    entriesSheet.setFrozenRows(1);
    // 將 date 欄格式化為純文字，避免自動轉成奇怪日期格式
    entriesSheet.getRange('B:B').setNumberFormat('@');
  }

  // 3. 建立或沿用私人 Google Drive 資料夾
  let folderId = props.getProperty('DRIVE_FOLDER_ID');
  let mainFolder;
  if (folderId) {
    try {
      mainFolder = DriveApp.getFolderById(folderId);
    } catch (err) {
      mainFolder = null;
    }
  }
  if (!mainFolder) {
    mainFolder = DriveApp.createFolder('Couple Log Book Photos');
    folderId = mainFolder.getId();
    props.setProperty('DRIVE_FOLDER_ID', folderId);
  }

  // 建立私人縮圖子資料夾
  let thumbFolderId = props.getProperty('THUMB_FOLDER_ID');
  let thumbFolder;
  if (thumbFolderId) {
    try {
      thumbFolder = DriveApp.getFolderById(thumbFolderId);
    } catch (err) {
      thumbFolder = null;
    }
  }
  if (!thumbFolder) {
    const existing = mainFolder.getFoldersByName('_thumbnails');
    thumbFolder = existing.hasNext() ? existing.next() : mainFolder.createFolder('_thumbnails');
    thumbFolderId = thumbFolder.getId();
    props.setProperty('THUMB_FOLDER_ID', thumbFolderId);
  }

  // 4. 建立 Config 分頁
  let configSheet = ss.getSheetByName(SHEET_CONFIG);
  if (!configSheet) {
    configSheet = ss.insertSheet(SHEET_CONFIG);
  }
  if (configSheet.getLastRow() === 0) {
    const ownerEmail = Session.getActiveUser().getEmail() || 'your.email@gmail.com';
    const defaultRows = [
      ['key', 'value', '說明（請填寫 B 欄）'],
      ['couple_title', '我們的 Log Book', '網站頂部標題，隨時可改'],
      ['anniversary_date', Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'), '在一起日期 (YYYY-MM-DD)，用來自動計算第 N 天'],
      ['user1_email', ownerEmail, '【白名單 1】你的 Gmail 地址（必須填寫）'],
      ['user1_name', '我', '白名單 1 的顯示暱稱'],
      ['user1_color', '#E57C98', '白名單 1 的代表色（預設柔和玫瑰粉）'],
      ['user2_email', 'partner.email@gmail.com', '【白名單 2】另一半的 Gmail 地址（必須填寫）'],
      ['user2_name', 'BB', '白名單 2 的顯示暱稱'],
      ['user2_color', '#9E88DC', '白名單 2 的代表色（預設柔和淡紫）'],
      ['google_client_id', 'PASTE_YOUR_GOOGLE_CLIENT_ID_HERE', '從 Google Cloud Console 取得的 OAuth 用戶端 ID'],
      ['drive_folder_id', folderId, '（自動填入）私人相片原圖資料夾 ID'],
      ['thumb_folder_id', thumbFolderId, '（自動填入）私人縮圖子資料夾 ID']
    ];
    configSheet.getRange(1, 1, defaultRows.length, 3).setValues(defaultRows);
    configSheet.getRange(1, 1, 1, 3)
      .setFontWeight('bold')
      .setBackground('#F4F0FF')
      .setFontColor('#3B2E38');
    configSheet.getRange('B:B').setNumberFormat('@');
    configSheet.autoResizeColumns(1, 3);
  }

  Logger.log('✅ setupLogbook 完成！');
  Logger.log('私人相片資料夾 ID: ' + folderId);
  Logger.log('私人縮圖資料夾 ID: ' + thumbFolderId);
  Logger.log('請回到 Google Sheet 的 Config 分頁填寫 user1_email、user2_email 與 google_client_id。');
}

/**
 * 健康檢查（不包含任何私人資料）
 */
function doGet() {
  return jsonResponse_({
    ok: true,
    service: 'Couple Log Book Private API',
    mode: 'optimized-private-mode-2'
  });
}

/**
 * 主 API 入口（前端以 Content-Type: text/plain 傳送 JSON，避免 CORS preflight 問題）
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ ok: false, error: 'BAD_REQUEST', message: '缺少請求內容' });
    }

    const body = JSON.parse(e.postData.contents);
    const action = body.action || '';
    const config = readConfig_();

    // 登入驗證接口（不需舊 sessionToken）
    if (action === 'auth_google') {
      return jsonResponse_(handleGoogleAuth_(body.idToken, config));
    }

    // 其餘所有操作必須先通過白名單 Session 驗證
    const session = verifySession_(body.sessionToken, config);
    if (!session.ok) {
      return jsonResponse_(session);
    }
    const currentUser = session.user;

    switch (action) {
      case 'get_bootstrap':
        return jsonResponse_(handleGetBootstrap_(currentUser, config));
      case 'get_entries':
        return jsonResponse_(handleGetEntries_(currentUser, config));
      case 'upload_photo':
        return jsonResponse_(handleUploadPhoto_(body, config));
      case 'create_entry':
        return jsonResponse_(handleCreateEntry_(body, currentUser, config));
      case 'update_entry':
        return jsonResponse_(handleUpdateEntry_(body, currentUser, config));
      case 'delete_entry':
        return jsonResponse_(handleDeleteEntry_(body));
      case 'get_trash':
        return jsonResponse_(handleGetTrash_());
      case 'restore_entry':
        return jsonResponse_(handleRestoreEntry_(body));
      case 'permanent_delete_entry':
        return jsonResponse_(handlePermanentDeleteEntry_(body, config));
      case 'empty_trash':
        return jsonResponse_(handleEmptyTrash_(config));
      case 'update_config':
        return jsonResponse_(handleUpdateConfig_(body, currentUser, config));
      case 'toggle_like':
        return jsonResponse_(handleToggleLike_(body, currentUser));
      case 'get_photo_batch':
        return jsonResponse_(handleGetPhotoBatch_(body.fileIds, config));
      case 'get_full_photo':
        return jsonResponse_(handleGetFullPhoto_(body.fileId, config));
      default:
        return jsonResponse_({ ok: false, error: 'UNKNOWN_ACTION', message: '未知的操作類型' });
    }
  } catch (err) {
    Logger.log('doPost error: ' + err.stack);
    return jsonResponse_({
      ok: false,
      error: 'SERVER_ERROR',
      message: '伺服器處理失敗：' + err.message
    });
  }
}

/* ============================================================================
 * 身份驗證（Google ID Token 白名單驗證 + 30 日 HMAC Session）
 * ========================================================================== */

function handleGoogleAuth_(idToken, config) {
  if (!idToken || typeof idToken !== 'string') {
    return { ok: false, error: 'MISSING_TOKEN', message: '缺少 Google 登入憑證' };
  }
  if (!config.google_client_id || config.google_client_id === 'PASTE_YOUR_GOOGLE_CLIENT_ID_HERE') {
    return { ok: false, error: 'SERVER_NOT_CONFIGURED', message: '後端尚未於 Config 分頁填寫 google_client_id' };
  }

  const verifyUrl = 'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken);
  const resp = UrlFetchApp.fetch(verifyUrl, { muteHttpExceptions: true });
  if (resp.getResponseCode() !== 200) {
    return { ok: false, error: 'INVALID_GOOGLE_TOKEN', message: 'Google 登入憑證無效或已過期，請重試' };
  }

  const tokenInfo = JSON.parse(resp.getContentText());
  const emailVerified = tokenInfo.email_verified === true || tokenInfo.email_verified === 'true';
  if (!emailVerified || !tokenInfo.email) {
    return { ok: false, error: 'EMAIL_NOT_VERIFIED', message: '此 Google 帳號的 Email 未完成驗證' };
  }

  // 嚴格核對 OAuth Client ID，防止其他網站的 Token 被重放使用
  if (tokenInfo.aud !== config.google_client_id) {
    return { ok: false, error: 'AUDIENCE_MISMATCH', message: '登入來源不符（Client ID 不一致）' };
  }

  const email = String(tokenInfo.email).trim().toLowerCase();
  const matchedUser = findWhitelistedUser_(email, config);
  if (!matchedUser) {
    return {
      ok: false,
      error: 'FORBIDDEN',
      message: '此 Google 帳號（' + email + '）不在白名單內，無權存取這本 Log Book。'
    };
  }

  const sessionToken = createSessionToken_(matchedUser.email);
  return {
    ok: true,
    sessionToken: sessionToken,
    user: matchedUser,
    meta: buildPublicMeta_(config)
  };
}

function createSessionToken_(email) {
  const secret = getSessionSecret_();
  const payload = {
    email: email.toLowerCase(),
    iat: Date.now(),
    exp: Date.now() + SESSION_TTL_MS
  };
  const encodedPayload = base64UrlEncode_(JSON.stringify(payload));
  const signature = signHmac_(encodedPayload, secret);
  return encodedPayload + '.' + signature;
}

function verifySession_(token, config) {
  if (!token || typeof token !== 'string' || token.indexOf('.') === -1) {
    return { ok: false, error: 'UNAUTHORIZED', message: '請先登入' };
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return { ok: false, error: 'UNAUTHORIZED', message: '登入憑證格式無效' };
  }

  const encodedPayload = parts[0];
  const providedSig = parts[1];
  const expectedSig = signHmac_(encodedPayload, getSessionSecret_());

  if (!constantTimeEqual_(providedSig, expectedSig)) {
    return { ok: false, error: 'UNAUTHORIZED', message: '登入憑證驗證失敗，請重新登入' };
  }

  let payload;
  try {
    payload = JSON.parse(base64UrlDecode_(encodedPayload));
  } catch (err) {
    return { ok: false, error: 'UNAUTHORIZED', message: '登入憑證已損壞' };
  }

  if (!payload.exp || Date.now() > payload.exp) {
    return { ok: false, error: 'SESSION_EXPIRED', message: '登入已過期，請重新以 Google 登入' };
  }

  // 每次請求皆重新核對 Config 白名單（移除 Email 即刻生效）
  const matchedUser = findWhitelistedUser_(String(payload.email || '').toLowerCase(), config);
  if (!matchedUser) {
    return { ok: false, error: 'FORBIDDEN', message: '此帳號已不在白名單內' };
  }

  return { ok: true, user: matchedUser };
}

/* ============================================================================
 * 日記 CRUD 操作
 * ========================================================================== */

function handleGetBootstrap_(currentUser, config) {
  return {
    ok: true,
    user: currentUser,
    meta: buildPublicMeta_(config),
    entries: readAllEntries_(),
    trash: readTrashEntries_()
  };
}

function handleGetEntries_(currentUser, config) {
  return {
    ok: true,
    user: currentUser,
    meta: buildPublicMeta_(config),
    entries: readAllEntries_()
  };
}

function handleCreateEntry_(body, currentUser, config) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = getEntriesSheet_();
    const nowIso = new Date().toISOString();
    const dateStr = sanitizeDate_(body.date);
    const id = 'LOG-' + dateStr.replace(/-/g, '') + '-' + generateRandomHex_(3).toUpperCase();
    const photos = Array.isArray(body.photos) ? body.photos : [];
    const driveLinks = photos
      .map(p => p && p.fullId ? 'https://drive.google.com/file/d/' + p.fullId + '/view' : '')
      .filter(Boolean)
      .join('\n');

    const tagsStr = Array.isArray(body.tags)
      ? body.tags.map(t => String(t).trim()).filter(Boolean).join(', ')
      : String(body.tags || '').trim();

    const row = [
      id,
      dateStr,
      currentUser.email,
      currentUser.name,
      String(body.title || '').trim(),
      String(body.content || '').trim(),
      String(body.mood || '🥰').trim(),
      tagsStr,
      String(body.location || '').trim(),
      JSON.stringify(photos),
      driveLinks,
      JSON.stringify([]),
      nowIso,
      nowIso,
      ''
    ];

    sheet.appendRow(row);
    const newRowIdx = sheet.getLastRow();
    sheet.getRange(newRowIdx, 2).setNumberFormat('@').setValue(dateStr);

    return {
      ok: true,
      entry: rowToEntry_(row)
    };
  } finally {
    lock.releaseLock();
  }
}

function handleUpdateEntry_(body, currentUser) {
  const targetId = String(body.id || '').trim();
  if (!targetId) {
    return { ok: false, error: 'MISSING_ID', message: '缺少紀錄 ID' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = getEntriesSheet_();
    const rowIdx = findEntryRowIndex_(sheet, targetId);
    if (rowIdx === -1) {
      return { ok: false, error: 'NOT_FOUND', message: '找不到該篇紀錄' };
    }

    const existing = sheet.getRange(rowIdx, 1, 1, ENTRIES_HEADERS.length).getValues()[0];
    const nowIso = new Date().toISOString();
    const dateStr = sanitizeDate_(body.date || existing[1]);
    const photos = Array.isArray(body.photos) ? body.photos : safeJsonParse_(existing[9], []);
    const driveLinks = photos
      .map(p => p && p.fullId ? 'https://drive.google.com/file/d/' + p.fullId + '/view' : '')
      .filter(Boolean)
      .join('\n');
    const tagsStr = Array.isArray(body.tags)
      ? body.tags.map(t => String(t).trim()).filter(Boolean).join(', ')
      : String(body.tags !== undefined ? body.tags : existing[7]).trim();

    const updated = [
      existing[0],
      dateStr,
      existing[2], // 保留原紀錄者 Email
      existing[3], // 保留原紀錄者暱稱
      body.title !== undefined ? String(body.title).trim() : existing[4],
      body.content !== undefined ? String(body.content).trim() : existing[5],
      body.mood !== undefined ? String(body.mood).trim() : existing[6],
      tagsStr,
      body.location !== undefined ? String(body.location).trim() : existing[8],
      JSON.stringify(photos),
      driveLinks,
      existing[11],
      existing[12],
      nowIso,
      existing[14]
    ];

    sheet.getRange(rowIdx, 1, 1, ENTRIES_HEADERS.length).setValues([updated]);
    sheet.getRange(rowIdx, 2).setNumberFormat('@').setValue(dateStr);

    return {
      ok: true,
      entry: rowToEntry_(updated)
    };
  } finally {
    lock.releaseLock();
  }
}

function handleDeleteEntry_(body) {
  const targetId = String(body.id || '').trim();
  if (!targetId) {
    return { ok: false, error: 'MISSING_ID', message: '缺少紀錄 ID' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = getEntriesSheet_();
    const rowIdx = findEntryRowIndex_(sheet, targetId);
    if (rowIdx === -1) {
      return { ok: false, error: 'NOT_FOUND', message: '找不到該篇紀錄' };
    }

    // 軟刪除：先移入垃圾桶，用戶可於「垃圾桶」分頁還原或永久刪除
    sheet.getRange(rowIdx, 14).setValue(new Date().toISOString());
    sheet.getRange(rowIdx, 15).setValue('TRUE');
    return { ok: true, id: targetId };
  } finally {
    lock.releaseLock();
  }
}

function handleGetTrash_() {
  return {
    ok: true,
    trash: readTrashEntries_()
  };
}

function handleRestoreEntry_(body) {
  const targetId = String(body.id || '').trim();
  if (!targetId) {
    return { ok: false, error: 'MISSING_ID', message: '缺少紀錄 ID' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = getEntriesSheet_();
    const rowIdx = findEntryRowIndex_(sheet, targetId);
    if (rowIdx === -1) {
      return { ok: false, error: 'NOT_FOUND', message: '找不到該篇紀錄' };
    }

    sheet.getRange(rowIdx, 14).setValue(new Date().toISOString());
    sheet.getRange(rowIdx, 15).setValue('');
    const row = sheet.getRange(rowIdx, 1, 1, ENTRIES_HEADERS.length).getValues()[0];
    return { ok: true, entry: rowToEntry_(row) };
  } finally {
    lock.releaseLock();
  }
}

function handlePermanentDeleteEntry_(body, config) {
  const targetId = String(body.id || '').trim();
  if (!targetId) {
    return { ok: false, error: 'MISSING_ID', message: '缺少紀錄 ID' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = getEntriesSheet_();
    const rowIdx = findEntryRowIndex_(sheet, targetId);
    if (rowIdx === -1) {
      return { ok: false, error: 'NOT_FOUND', message: '找不到該篇紀錄' };
    }

    const row = sheet.getRange(rowIdx, 1, 1, ENTRIES_HEADERS.length).getValues()[0];
    const deletedFlag = String(row[14] || '').trim().toUpperCase();
    if (deletedFlag !== 'TRUE') {
      return { ok: false, error: 'NOT_IN_TRASH', message: '僅可永久刪除位於垃圾桶內的紀錄' };
    }

    const photos = safeJsonParse_(row[9], []);
    const removedFiles = trashEntryPhotos_(photos, config);

    // 真正從 Google Sheet 刪除此列
    sheet.deleteRow(rowIdx);
    return { ok: true, id: targetId, removedFiles: removedFiles };
  } finally {
    lock.releaseLock();
  }
}

function handleEmptyTrash_(config) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = getEntriesSheet_();
    const lastRow = sheet.getLastRow();
    if (lastRow <= 1) {
      return { ok: true, deletedEntries: 0, removedFiles: 0 };
    }

    const rows = sheet.getRange(2, 1, lastRow - 1, ENTRIES_HEADERS.length).getValues();
    let deletedEntries = 0;
    let removedFiles = 0;

    // 由下往上刪除列，確保行號不會錯位
    for (let i = rows.length - 1; i >= 0; i--) {
      const deletedFlag = String(rows[i][14] || '').trim().toUpperCase();
      if (deletedFlag === 'TRUE') {
        const photos = safeJsonParse_(rows[i][9], []);
        removedFiles += trashEntryPhotos_(photos, config);
        sheet.deleteRow(i + 2);
        deletedEntries++;
      }
    }

    return { ok: true, deletedEntries: deletedEntries, removedFiles: removedFiles };
  } finally {
    lock.releaseLock();
  }
}

function trashEntryPhotos_(photos, config) {
  if (!Array.isArray(photos) || photos.length === 0) return 0;
  const allowedFolderIds = [config.drive_folder_id, config.thumb_folder_id].filter(Boolean);
  let count = 0;

  photos.forEach(function (p) {
    if (!p) return;
    [p.fullId, p.thumbId].forEach(function (fileId) {
      if (!fileId || typeof fileId !== 'string') return;
      try {
        const file = DriveApp.getFileById(fileId);
        // 安全保護：只允許刪除位於本 Log Book 相簿資料夾內的檔案
        if (isFileInAllowedFolders_(file, allowedFolderIds)) {
          file.setTrashed(true);
          count++;
        }
      } catch (err) {
        Logger.log('Skip deleting missing Drive file ' + fileId + ': ' + err.message);
      }
    });
  });
  return count;
}

function handleUpdateConfig_(body, currentUser) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = getSpreadsheet_().getSheetByName(SHEET_CONFIG);
    if (!sheet) {
      return { ok: false, error: 'CONFIG_NOT_FOUND', message: '找不到 Config 分頁' };
    }

    // 僅允許更新顯示相關設定，絕不允許從網頁改動白名單 Email 或系統 ID
    const updates = {};
    if (body.coupleTitle !== undefined) {
      const title = String(body.coupleTitle).trim().slice(0, 60);
      if (title) updates.couple_title = title;
    }
    if (body.anniversaryDate !== undefined) {
      const d = String(body.anniversaryDate).trim();
      if (d === '' || /^\d{4}-\d{2}-\d{2}$/.test(d)) {
        updates.anniversary_date = d;
      }
    }
    if (body.user1Name !== undefined) {
      const n1 = String(body.user1Name).trim().slice(0, 24);
      if (n1) updates.user1_name = n1;
    }
    if (body.user1Color !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(body.user1Color).trim())) {
      updates.user1_color = String(body.user1Color).trim();
    }
    if (body.user2Name !== undefined) {
      const n2 = String(body.user2Name).trim().slice(0, 24);
      if (n2) updates.user2_name = n2;
    }
    if (body.user2Color !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(body.user2Color).trim())) {
      updates.user2_color = String(body.user2Color).trim();
    }

    const data = sheet.getDataRange().getValues();
    const keyRowMap = {};
    for (let i = 1; i < data.length; i++) {
      const k = String(data[i][0] || '').trim();
      if (k) keyRowMap[k] = i + 1;
    }

    Object.keys(updates).forEach(function (key) {
      if (keyRowMap[key]) {
        const cell = sheet.getRange(keyRowMap[key], 2);
        cell.setNumberFormat('@').setValue(updates[key]);
      } else {
        sheet.appendRow([key, updates[key], '由網頁設定頁建立']);
        const r = sheet.getLastRow();
        sheet.getRange(r, 2).setNumberFormat('@').setValue(updates[key]);
      }
    });

    const refreshedConfig = readConfig_();
    const refreshedUser = findWhitelistedUser_(currentUser.email, refreshedConfig) || currentUser;
    return {
      ok: true,
      user: refreshedUser,
      meta: buildPublicMeta_(refreshedConfig)
    };
  } finally {
    lock.releaseLock();
  }
}

function readTrashEntries_() {
  const sheet = getEntriesSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];

  const rows = sheet.getRange(2, 1, lastRow - 1, ENTRIES_HEADERS.length).getValues();
  const trashed = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const id = String(row[0] || '').trim();
    const deleted = String(row[14] || '').trim().toUpperCase();
    if (!id || deleted !== 'TRUE') continue;
    trashed.push(rowToEntry_(row));
  }

  trashed.sort(function (a, b) {
    return (b.updatedAt || b.date).localeCompare(a.updatedAt || a.date);
  });
  return trashed;
}

function handleToggleLike_(body, currentUser) {
  const targetId = String(body.id || '').trim();
  if (!targetId) {
    return { ok: false, error: 'MISSING_ID', message: '缺少紀錄 ID' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = getEntriesSheet_();
    const rowIdx = findEntryRowIndex_(sheet, targetId);
    if (rowIdx === -1) {
      return { ok: false, error: 'NOT_FOUND', message: '找不到該篇紀錄' };
    }

    const likedRaw = sheet.getRange(rowIdx, 12).getValue();
    let likedBy = safeJsonParse_(likedRaw, []);
    const email = currentUser.email.toLowerCase();
    const idx = likedBy.indexOf(email);
    if (idx === -1) {
      likedBy.push(email);
    } else {
      likedBy.splice(idx, 1);
    }

    sheet.getRange(rowIdx, 12).setValue(JSON.stringify(likedBy));
    sheet.getRange(rowIdx, 14).setValue(new Date().toISOString());
    return { ok: true, id: targetId, likedBy: likedBy };
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
 * 100% 私人相片上傳與讀取（優化版模式二）
 * ========================================================================== */

function handleUploadPhoto_(body, config) {
  if (!body.fullBase64 || !body.thumbBase64) {
    return { ok: false, error: 'MISSING_PHOTO_DATA', message: '缺少相片資料' };
  }

  const mainFolder = DriveApp.getFolderById(config.drive_folder_id);
  const thumbFolder = DriveApp.getFolderById(config.thumb_folder_id);

  const mimeType = sanitizeMime_(body.mimeType);
  const ext = mimeToExt_(mimeType);
  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd_HHmmss');
  const rand = generateRandomHex_(3);
  const safeBaseName = String(body.fileName || 'photo')
    .replace(/\.[^/.]+$/, '')
    .replace(/[^a-zA-Z0-9_\-\u4e00-\u9fff]/g, '_')
    .slice(0, 40) || 'photo';

  // 1. 儲存高清原圖（100% 私人，不設定任何公開分享）
  const fullBytes = Utilities.base64Decode(stripDataUrlPrefix_(body.fullBase64));
  const fullName = stamp + '_' + safeBaseName + '_' + rand + '.' + ext;
  const fullFile = mainFolder.createFile(Utilities.newBlob(fullBytes, mimeType, fullName));

  // 2. 儲存輕量縮圖於 _thumbnails 子資料夾（同樣 100% 私人）
  const thumbBytes = Utilities.base64Decode(stripDataUrlPrefix_(body.thumbBase64));
  const thumbName = 'thumb_' + stamp + '_' + rand + '.jpg';
  const thumbFile = thumbFolder.createFile(Utilities.newBlob(thumbBytes, 'image/jpeg', thumbName));

  return {
    ok: true,
    photo: {
      fullId: fullFile.getId(),
      thumbId: thumbFile.getId(),
      mimeType: mimeType,
      name: fullName
    }
  };
}

function handleGetPhotoBatch_(fileIds, config) {
  if (!Array.isArray(fileIds) || fileIds.length === 0) {
    return { ok: true, photos: {} };
  }

  const allowedFolderIds = [config.drive_folder_id, config.thumb_folder_id].filter(Boolean);
  const limited = fileIds.slice(0, MAX_BATCH_PHOTOS);
  const result = {};

  limited.forEach(function (id) {
    if (!id || typeof id !== 'string') return;
    try {
      const file = DriveApp.getFileById(id);
      // 嚴格檢查檔案必須屬於本 Log Book 資料夾，絕不讀取 Drive 其他私人檔案
      if (!isFileInAllowedFolders_(file, allowedFolderIds)) {
        return;
      }
      const blob = file.getBlob();
      const mime = blob.getContentType() || 'image/jpeg';
      result[id] = 'data:' + mime + ';base64,' + Utilities.base64Encode(blob.getBytes());
    } catch (err) {
      Logger.log('Skipping photo ' + id + ': ' + err.message);
    }
  });

  return { ok: true, photos: result };
}

function handleGetFullPhoto_(fileId, config) {
  if (!fileId || typeof fileId !== 'string') {
    return { ok: false, error: 'MISSING_FILE_ID', message: '缺少相片 ID' };
  }

  const allowedFolderIds = [config.drive_folder_id, config.thumb_folder_id].filter(Boolean);
  const file = DriveApp.getFileById(fileId);
  if (!isFileInAllowedFolders_(file, allowedFolderIds)) {
    return { ok: false, error: 'FORBIDDEN_FILE', message: '無權讀取此檔案' };
  }

  const blob = file.getBlob();
  const mime = blob.getContentType() || 'image/jpeg';
  const bytes = blob.getBytes();

  return {
    ok: true,
    fileId: fileId,
    name: file.getName(),
    size: bytes.length,
    dataUrl: 'data:' + mime + ';base64,' + Utilities.base64Encode(bytes)
  };
}

function isFileInAllowedFolders_(file, allowedFolderIds) {
  const parents = file.getParents();
  while (parents.hasNext()) {
    const parent = parents.next();
    if (allowedFolderIds.indexOf(parent.getId()) !== -1) {
      return true;
    }
  }
  return false;
}

/* ============================================================================
 * 工具函式
 * ========================================================================== */

function getSpreadsheet_() {
  const props = PropertiesService.getScriptProperties();
  const overrideId = props.getProperty('SPREADSHEET_ID');
  return overrideId ? SpreadsheetApp.openById(overrideId) : SpreadsheetApp.getActiveSpreadsheet();
}

function getEntriesSheet_() {
  const sheet = getSpreadsheet_().getSheetByName(SHEET_ENTRIES);
  if (!sheet) {
    throw new Error('找不到 Entries 分頁，請先執行 setupLogbook()');
  }
  return sheet;
}

function readConfig_() {
  const sheet = getSpreadsheet_().getSheetByName(SHEET_CONFIG);
  if (!sheet) {
    throw new Error('找不到 Config 分頁，請先執行 setupLogbook()');
  }
  const values = sheet.getDataRange().getValues();
  const cfg = {};
  for (let i = 1; i < values.length; i++) {
    const key = String(values[i][0] || '').trim();
    const val = values[i][1];
    if (key) {
      if (val instanceof Date) {
        cfg[key] = Utilities.formatDate(val, Session.getScriptTimeZone(), 'yyyy-MM-dd');
      } else {
        cfg[key] = String(val || '').trim();
      }
    }
  }

  const props = PropertiesService.getScriptProperties();
  if (!cfg.drive_folder_id) cfg.drive_folder_id = props.getProperty('DRIVE_FOLDER_ID') || '';
  if (!cfg.thumb_folder_id) cfg.thumb_folder_id = props.getProperty('THUMB_FOLDER_ID') || '';
  return cfg;
}

function findWhitelistedUser_(email, config) {
  const users = [
    {
      email: (config.user1_email || '').toLowerCase(),
      name: config.user1_name || '我',
      color: config.user1_color || '#E57C98'
    },
    {
      email: (config.user2_email || '').toLowerCase(),
      name: config.user2_name || 'BB',
      color: config.user2_color || '#9E88DC'
    }
  ].filter(u => u.email && u.email.indexOf('@') !== -1);

  for (let i = 0; i < users.length; i++) {
    if (users[i].email === email) {
      return users[i];
    }
  }
  return null;
}

function buildPublicMeta_(config) {
  return {
    coupleTitle: config.couple_title || '我們的 Log Book',
    anniversaryDate: config.anniversary_date || '',
    users: [
      {
        email: (config.user1_email || '').toLowerCase(),
        name: config.user1_name || '我',
        color: config.user1_color || '#E57C98'
      },
      {
        email: (config.user2_email || '').toLowerCase(),
        name: config.user2_name || 'BB',
        color: config.user2_color || '#9E88DC'
      }
    ].filter(u => u.email)
  };
}

function readAllEntries_() {
  const sheet = getEntriesSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];

  const rows = sheet.getRange(2, 1, lastRow - 1, ENTRIES_HEADERS.length).getValues();
  const entries = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const id = String(row[0] || '').trim();
    const deleted = String(row[14] || '').trim().toUpperCase();
    if (!id || deleted === 'TRUE') continue;
    entries.push(rowToEntry_(row));
  }

  entries.sort(function (a, b) {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return b.createdAt.localeCompare(a.createdAt);
  });
  return entries;
}

function rowToEntry_(row) {
  let dateStr = row[1];
  if (dateStr instanceof Date) {
    dateStr = Utilities.formatDate(dateStr, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  } else {
    dateStr = String(dateStr || '').trim();
  }

  const tagsRaw = String(row[7] || '').trim();
  const tags = tagsRaw
    ? tagsRaw.split(',').map(s => s.trim()).filter(Boolean)
    : [];

  return {
    id: String(row[0] || ''),
    date: dateStr,
    authorEmail: String(row[2] || '').toLowerCase(),
    authorName: String(row[3] || ''),
    title: String(row[4] || ''),
    content: String(row[5] || ''),
    mood: String(row[6] || '🥰'),
    tags: tags,
    location: String(row[8] || ''),
    photos: safeJsonParse_(row[9], []),
    likedBy: safeJsonParse_(row[11], []),
    createdAt: String(row[12] || ''),
    updatedAt: String(row[13] || '')
  };
}

function findEntryRowIndex_(sheet, targetId) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return -1;
  const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0] || '').trim() === targetId) {
      return i + 2;
    }
  }
  return -1;
}

function getSessionSecret_() {
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty('SESSION_SECRET');
  if (!secret) {
    secret = generateRandomHex_(32);
    props.setProperty('SESSION_SECRET', secret);
  }
  return secret;
}

function signHmac_(message, secret) {
  const rawBytes = Utilities.computeHmacSha256Signature(message, secret);
  return base64UrlEncodeBytes_(rawBytes);
}

function base64UrlEncode_(str) {
  return base64UrlEncodeBytes_(Utilities.newBlob(str).getBytes());
}

function base64UrlEncodeBytes_(bytes) {
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

function base64UrlDecode_(str) {
  let padded = str.replace(/-/g, '+').replace(/_/g, '/');
  while (padded.length % 4 !== 0) padded += '=';
  return Utilities.newBlob(Utilities.base64Decode(padded)).getDataAsString('UTF-8');
}

function constantTimeEqual_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function generateRandomHex_(byteLen) {
  const chars = '0123456789abcdef';
  let out = '';
  const uuidBytes = Utilities.newBlob(Utilities.getUuid() + Utilities.getUuid() + Date.now()).getBytes();
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, uuidBytes);
  for (let i = 0; i < byteLen; i++) {
    const b = (digest[i % digest.length] + 256) % 256;
    out += chars[(b >> 4) & 0xf] + chars[b & 0xf];
  }
  return out;
}

function sanitizeDate_(val) {
  const s = String(val || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

function sanitizeMime_(mime) {
  const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  return allowed.indexOf(mime) !== -1 ? mime : 'image/jpeg';
}

function mimeToExt_(mime) {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/gif') return 'gif';
  return 'jpg';
}

function stripDataUrlPrefix_(b64) {
  const idx = String(b64).indexOf(',');
  return idx !== -1 ? b64.slice(idx + 1) : b64;
}

function safeJsonParse_(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch (err) {
    return fallback;
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
