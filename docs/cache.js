/**
 * Couple Log Book — IndexedDB 本地私密相片快取
 * 用途：在優化版模式二下，將已驗證讀取過的縮圖與最近瀏覽原圖暫存在本機瀏覽器，
 * 令第二次瀏覽幾乎秒開；按「登出」時會呼叫 clearAll() 完整清空。
 */
(function () {
  const DB_NAME = 'couple_logbook_private_cache_v1';
  const STORE_NAME = 'photos';
  const MAX_CACHE_ITEMS = 250;

  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!('indexedDB' in window)) {
        resolve(null);
        return;
      }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function (event) {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('ts', 'ts', { unique: false });
        }
      };
      req.onsuccess = function () {
        resolve(req.result);
      };
      req.onerror = function () {
        resolve(null);
      };
    });
    return dbPromise;
  }

  async function get(id) {
    try {
      const db = await openDb();
      if (!db || !id) return null;
      return await new Promise(function (resolve) {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(id);
        req.onsuccess = function () {
          resolve(req.result ? req.result.dataUrl : null);
        };
        req.onerror = function () {
          resolve(null);
        };
      });
    } catch (e) {
      return null;
    }
  }

  async function set(id, dataUrl) {
    try {
      const db = await openDb();
      if (!db || !id || !dataUrl) return;
      await new Promise(function (resolve) {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put({ id: id, dataUrl: dataUrl, ts: Date.now() });
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      });
      pruneIfNeeded(db);
    } catch (e) {
      // Ignore quota errors gracefully
    }
  }

  function pruneIfNeeded(db) {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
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
    } catch (e) {
      // Ignore cleanup errors
    }
  }

  async function getCount() {
    try {
      const db = await openDb();
      if (!db) return 0;
      return await new Promise(function (resolve) {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).count();
        req.onsuccess = function () { resolve(req.result || 0); };
        req.onerror = function () { resolve(0); };
      });
    } catch (e) {
      return 0;
    }
  }

  async function clearAll() {
    try {
      const db = await openDb();
      if (!db) return;
      await new Promise(function (resolve) {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      });
    } catch (e) {
      // Ignore errors
    }
  }

  window.PhotoCache = { get: get, set: set, getCount: getCount, clearAll: clearAll };
})();
