/**
 * Couple Log Book v3.0.0 — IndexedDB 本機儲存中心
 * 1. photos : 私密相片縮圖／原圖快取（LRU 最多 250 份）
 * 2. kv     : 本機回憶清單快照（實現 0 秒秒開 + 背景靜默同步）
 * 3. outbox : 離線待發送佇列（連同已處理相片安全暫存，有訊號自動補發）
 * 按「登出」時呼叫 clearAll() 會完整清空全部 3 個儲存區；
 * 設定頁「清除本機相片快取」只呼叫 clearPhotosOnly()，絕不影響未發送的離線回憶。
 */
(function () {
  const DB_NAME = 'couple_logbook_private_cache_v1';
  const DB_VERSION = 2;
  const STORE_PHOTOS = 'photos';
  const STORE_KV = 'kv';
  const STORE_OUTBOX = 'outbox';
  const MAX_CACHE_ITEMS = 250;

  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve) {
      if (!('indexedDB' in window)) {
        resolve(null);
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function (event) {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_PHOTOS)) {
          const store = db.createObjectStore(STORE_PHOTOS, { keyPath: 'id' });
          store.createIndex('ts', 'ts', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_KV)) {
          db.createObjectStore(STORE_KV, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          const outStore = db.createObjectStore(STORE_OUTBOX, { keyPath: 'id' });
          outStore.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { resolve(null); };
    });
    return dbPromise;
  }

  /* ---- Photos Store ---- */
  async function get(id) {
    try {
      const db = await openDb();
      if (!db || !id) return null;
      return await new Promise(function (resolve) {
        const tx = db.transaction(STORE_PHOTOS, 'readonly');
        const req = tx.objectStore(STORE_PHOTOS).get(id);
        req.onsuccess = function () { resolve(req.result ? req.result.dataUrl : null); };
        req.onerror = function () { resolve(null); };
      });
    } catch (e) { return null; }
  }

  async function set(id, dataUrl) {
    try {
      const db = await openDb();
      if (!db || !id || !dataUrl) return;
      await new Promise(function (resolve) {
        const tx = db.transaction(STORE_PHOTOS, 'readwrite');
        tx.objectStore(STORE_PHOTOS).put({ id: id, dataUrl: dataUrl, ts: Date.now() });
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      });
      pruneIfNeeded(db);
    } catch (e) {}
  }

  function pruneIfNeeded(db) {
    try {
      const tx = db.transaction(STORE_PHOTOS, 'readwrite');
      const store = tx.objectStore(STORE_PHOTOS);
      const countReq = store.count();
      countReq.onsuccess = function () {
        const excess = countReq.result - MAX_CACHE_ITEMS;
        if (excess <= 0) return;
        let removed = 0;
        const cursorReq = store.index('ts').openCursor();
        cursorReq.onsuccess = function (e) {
          const cursor = e.target.result;
          if (cursor && removed < excess) {
            cursor.delete();
            removed++;
            cursor.continue();
          }
        };
      };
    } catch (e) {}
  }

  async function getCount() {
    try {
      const db = await openDb();
      if (!db) return 0;
      return await new Promise(function (resolve) {
        const tx = db.transaction(STORE_PHOTOS, 'readonly');
        const req = tx.objectStore(STORE_PHOTOS).count();
        req.onsuccess = function () { resolve(req.result || 0); };
        req.onerror = function () { resolve(0); };
      });
    } catch (e) { return 0; }
  }

  async function clearPhotosOnly() {
    try {
      const db = await openDb();
      if (!db) return;
      await new Promise(function (resolve) {
        const tx = db.transaction(STORE_PHOTOS, 'readwrite');
        tx.objectStore(STORE_PHOTOS).clear();
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      });
    } catch (e) {}
  }

  /* ---- KV Snapshot Store (Instant 0-second Startup) ---- */
  async function getKv(key) {
    try {
      const db = await openDb();
      if (!db || !key) return null;
      return await new Promise(function (resolve) {
        const tx = db.transaction(STORE_KV, 'readonly');
        const req = tx.objectStore(STORE_KV).get(key);
        req.onsuccess = function () { resolve(req.result ? req.result.value : null); };
        req.onerror = function () { resolve(null); };
      });
    } catch (e) { return null; }
  }

  async function setKv(key, value) {
    try {
      const db = await openDb();
      if (!db || !key) return;
      await new Promise(function (resolve) {
        const tx = db.transaction(STORE_KV, 'readwrite');
        tx.objectStore(STORE_KV).put({ key: key, value: value, ts: Date.now() });
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      });
    } catch (e) {}
  }

  /* ---- Offline Outbox Store ---- */
  async function getOutbox() {
    try {
      const db = await openDb();
      if (!db) return [];
      return await new Promise(function (resolve) {
        const tx = db.transaction(STORE_OUTBOX, 'readonly');
        const req = tx.objectStore(STORE_OUTBOX).getAll();
        req.onsuccess = function () {
          const list = Array.isArray(req.result) ? req.result : [];
          list.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
          resolve(list);
        };
        req.onerror = function () { resolve([]); };
      });
    } catch (e) { return []; }
  }

  async function putOutboxItem(item) {
    try {
      const db = await openDb();
      if (!db || !item || !item.id) return;
      await new Promise(function (resolve) {
        const tx = db.transaction(STORE_OUTBOX, 'readwrite');
        tx.objectStore(STORE_OUTBOX).put(item);
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      });
    } catch (e) {}
  }

  async function deleteOutboxItem(id) {
    try {
      const db = await openDb();
      if (!db || !id) return;
      await new Promise(function (resolve) {
        const tx = db.transaction(STORE_OUTBOX, 'readwrite');
        tx.objectStore(STORE_OUTBOX).delete(id);
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      });
    } catch (e) {}
  }

  /* ---- Full Wipe on Logout ---- */
  async function clearAll() {
    try {
      const db = await openDb();
      if (!db) return;
      await new Promise(function (resolve) {
        const tx = db.transaction([STORE_PHOTOS, STORE_KV, STORE_OUTBOX], 'readwrite');
        tx.objectStore(STORE_PHOTOS).clear();
        tx.objectStore(STORE_KV).clear();
        tx.objectStore(STORE_OUTBOX).clear();
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      });
    } catch (e) {}
  }

  window.PhotoCache = {
    get: get,
    set: set,
    getCount: getCount,
    clearPhotosOnly: clearPhotosOnly,
    getKv: getKv,
    setKv: setKv,
    getOutbox: getOutbox,
    putOutboxItem: putOutboxItem,
    deleteOutboxItem: deleteOutboxItem,
    clearAll: clearAll
  };
})();
