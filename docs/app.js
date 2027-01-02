/**
 * ============================================================================
 * Couple Log Book v3.4.0 — 主應用程式邏輯 (作者權限鎖定 + 啟動同步彈窗 + 統一中文日期 + 全文檢視優化)
 * ============================================================================
 */
(function () {
  const APP_VERSION = '3.4.0';
  const SESSION_KEY = 'couple_logbook_session_v1';
  const DRAFT_KEY = 'couple_logbook_draft_v1';
  const SNAPSHOT_KV_KEY = 'snapshot_v1';
  const PENDING_ACTIONS_KV_KEY = 'pending_actions_v1';
  const PUSH_PREFS_CACHE_KV_KEY = 'push_prefs_cache_v1';
  const PUSH_STATUS_CACHE_KV_KEY = 'push_status_cache_v1';
  const PUSH_PREFS_SYNC_BACKUP_KEY = 'couple_logbook_push_prefs_backup_v1';
  const PUSH_PROMPT_DISMISSED_KEY = 'couple_logbook_push_prompt_dismissed_v1';
  const TAB_ORDER = ['timeline', 'gallery', 'trash', 'settings'];
  const MOODS = ['🥰', '✨', '😋', '☕', '🌿', '🎉', '😴', '🥹'];
  const ANNIV_EMOJIS = ['💕', '👀', '🎂', '✈️', '💍', '🌹', '🏠', '🎓', '🎉', '✨'];
  const PRESET_COLORS = ['#E57C98', '#9E88DC', '#F09A7B', '#6DB3A8', '#74A9DF', '#D99B52'];
  const SPECIAL_MILESTONE_DAYS = [520, 521, 1314, 3344];
  const PHOTO_BATCH_SIZE = 6;

  const cfg = window.LOGBOOK_CONFIG || {};

  const state = {
    sessionToken: null,
    user: null,
    meta: { coupleTitle: cfg.FALLBACK_TITLE || 'Our Log Book', anniversaryDate: '', customAnniversaries: [], pushEnabled: false, vapidPublicKey: '', users: [] },
    entries: [],
    trash: [],
    outbox: [],
    pendingActions: [],
    activeTab: 'timeline',
    authorFilter: 'all',
    tagFilter: 'all',
    searchQuery: '',
    photoDataMap: {},
    inFlightIds: new Set(),
    // Smoothness, Lazy Loading & Durable Sync (v3.3.0)
    isSyncing: false,
    isFlushingOutbox: false,
    isFlushingActions: false,
    flushActionsPromise: null,
    pushPrefsEpoch: 0,
    pushPrefsSyncTimer: null,
    pushSyncHideTimer: null,
    configSyncHideTimer: null,
    annivSyncHideTimer: null,
    retryBackoffTimer: null,
    retryAttemptCount: 0,
    outboxProgressMap: {},
    purgeProgressMap: {},
    orphanScanResult: null,
    isCleaningOrphans: false,
    lastRenderedDataSig: '',
    thumbObserver: null,
    thumbQueue: new Set(),
    thumbFlushTimer: null,
    // Gestures & Animated Modals
    modalCloseTimers: {},
    ptrStartY: 0,
    ptrPullDist: 0,
    ptrActive: false,
    composerDragStartY: 0,
    composerDragDist: 0,
    composerDragActive: false,
    lbTouchStartX: 0,
    lbTouchStartY: 0,
    lbTouchActive: false,
    lbSwipeDir: 0,
    // Scroll lock & update checker
    isScrollLocked: false,
    scrollLockY: 0,
    latestVersionInfo: null,
    lastUpdateCheckAt: 0,
    // Hidden test mode (in-memory only; auto-hides on reload)
    devToolsUnlocked: false,
    versionTapCount: 0,
    versionTapTimer: null,
    // Native Push (Preloaded + Reconciled)
    swRegistration: null,
    pushSubscription: null,
    pushServerSubscribed: null,
    pushDeviceCount: 0,
    pushStatusLoaded: false,
    isRefreshingPush: false,
    hasCheckedPushPrompt: false,
    // Custom Anniversaries Modal
    editingAnnivId: null,
    draftAnnivEmoji: '💕',
    // Composer
    editingId: null,
    draftMood: '🥰',
    draftExistingPhotos: [],
    draftNewFiles: [],
    isSubmitting: false,
    // Gallery & Lightbox (Gallery supports cross-post swiping; Timeline is per-post)
    galleryFlatItems: [],
    lightboxItems: [],
    lightboxIndex: 0,
    lightboxSource: 'timeline'
  };

  const $ = function (id) { return document.getElementById(id); };

  /* ==========================================================================
   * Initialization
   * ======================================================================== */

  function init() {
    cleanCacheBustUrlParams();
    requestPersistentStorage();
    $('login-brand-title').textContent = cfg.FALLBACK_TITLE || 'Our Log Book';
    $('settings-version-pill').textContent = 'v' + APP_VERSION;
    preventPinchZoom();
    bindEvents();
    bindPullToRefresh();
    bindComposerDragDismiss();
    bindLightboxGestures();
    renderMoodPicker();
    renderAnnivEmojiPicker();
    renderPresetColors();
    registerServiceWorker();
    updateNetworkBanner();

    // 啟動時自動無快取偵測網站有冇新版本
    checkForWebUpdate(false);

    if (!isConfigured()) {
      $('setup-notice').classList.remove('hidden');
      return;
    }

    initGoogleSignInButton();
    tryRestoreSession();
  }

  function requestPersistentStorage() {
    try {
      if (navigator.storage && typeof navigator.storage.persist === 'function') {
        navigator.storage.persist().catch(function () {});
      }
    } catch (e) {}
  }

  function cleanCacheBustUrlParams() {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('v') || url.searchParams.has('t')) {
        url.searchParams.delete('v');
        url.searchParams.delete('t');
        window.history.replaceState({}, document.title, url.pathname + url.hash);
      }
    } catch (e) {}
  }

  function preventPinchZoom() {
    // 防止 iOS Safari 雙指或手勢意外縮放整個介面
    document.addEventListener('gesturestart', function (e) { e.preventDefault(); });
    document.addEventListener('gesturechange', function (e) { e.preventDefault(); });
  }

  function isConfigured() {
    return (
      cfg.GAS_API_URL &&
      cfg.GOOGLE_CLIENT_ID &&
      cfg.GAS_API_URL.indexOf('PASTE_YOUR_') === -1 &&
      cfg.GOOGLE_CLIENT_ID.indexOf('PASTE_YOUR_') === -1
    );
  }

  function bindEvents() {
    // Bottom Tab Bar
    $('tab-timeline').addEventListener('click', function () { setActiveTab('timeline'); });
    $('tab-gallery').addEventListener('click', function () { setActiveTab('gallery'); });
    $('tab-trash').addEventListener('click', function () { setActiveTab('trash'); });
    $('tab-settings').addEventListener('click', function () { setActiveTab('settings'); });

    // Header actions
    $('toggle-search-btn').addEventListener('click', toggleSearchDrawer);
    $('search-input').addEventListener('input', function (e) {
      state.searchQuery = e.target.value.trim().toLowerCase();
      if (state.activeTab !== 'timeline') setActiveTab('timeline');
      renderTimeline();
    });
    $('refresh-btn').addEventListener('click', function () {
      if (state.outbox.length > 0 && navigator.onLine) {
        flushOutbox(false);
      }
      fetchBootstrap(true);
    });
    $('fab-new-entry').addEventListener('click', function () { openComposer(null); });

    // Trash & Settings actions
    $('empty-trash-btn').addEventListener('click', confirmEmptyTrash);
    $('settings-save-btn').addEventListener('click', saveSettingsConfig);
    $('timeline-milestone-banner').addEventListener('click', openCustomAnniversariesSection);
    $('add-anniv-btn').addEventListener('click', function () { openAnnivModal(null); });
    $('anniv-cancel-btn').addEventListener('click', closeAnnivModal);
    $('anniv-save-btn').addEventListener('click', saveAnnivModal);
    $('anniv-modal').addEventListener('click', function (e) {
      if (e.target === $('anniv-modal')) closeAnnivModal();
    });
    $('flush-outbox-btn').addEventListener('click', function () { flushOutbox(true); });
    $('clear-cache-btn').addEventListener('click', clearLocalPhotoCache);
    $('scan-orphan-drive-btn').addEventListener('click', scanOrphanDrivePhotos);
    $('clean-orphan-drive-btn').addEventListener('click', cleanOrphanDrivePhotos);
    $('push-toggle-btn').addEventListener('click', togglePushSubscription);
    $('push-test-btn').addEventListener('click', sendTestPushNotification);
    $('push-prompt-enable-btn').addEventListener('click', handlePushPromptEnable);
    $('push-prompt-later-btn').addEventListener('click', handlePushPromptLater);
    $('settings-version-pill').addEventListener('click', handleVersionPillTap);
    ['push-pref-entry', 'push-pref-like', 'push-pref-anniv', 'push-pref-discreet'].forEach(function (id) {
      $(id).addEventListener('change', savePushPreferences);
    });
    $('check-update-btn').addEventListener('click', function () { checkForWebUpdate(true); });
    $('apply-update-btn').addEventListener('click', applyWebUpdate);
    $('update-banner-btn').addEventListener('click', applyWebUpdate);
    $('update-banner-close').addEventListener('click', function () {
      $('update-banner').classList.add('hidden');
    });
    $('logout-btn').addEventListener('click', logout);

    // 網絡狀態即時監聽（有返訊號自動補發離線佇列 + 待同步動作 + 靜默同步）
    window.addEventListener('offline', function () {
      clearTimeout(state.retryBackoffTimer);
      updateNetworkBanner();
      updateComposerOfflineHint();
    });
    window.addEventListener('online', function () {
      state.retryAttemptCount = 0;
      clearTimeout(state.retryBackoffTimer);
      updateNetworkBanner();
      updateComposerOfflineHint();
      if (state.sessionToken) {
        if (state.outbox.length > 0) {
          flushOutbox(false);
        }
        fetchBootstrap(false);
      }
    });

    function flushUrgentKeepaliveOnLeave() {
      if (!state.sessionToken || !navigator.onLine) return;
      if (state.pushPrefsSyncTimer) {
        clearTimeout(state.pushPrefsSyncTimer);
        state.pushPrefsSyncTimer = null;
      }
      const hasSmallPending = state.pendingActions.some(function (a) {
        return a.type === 'push_prefs' || a.type === 'push_sub' || a.type === 'push_unsub' || a.type === 'update_config' || a.type === 'soft_delete' || a.type === 'restore';
      });
      if (hasSmallPending && !state.isFlushingActions) {
        flushPendingActions(null, { onlyNonLike: true });
      }
    }

    // 臨退去背景或秒閂 App 前，唔等 280ms 防抖即時用 keepalive 推送細型修改
    window.addEventListener('pagehide', flushUrgentKeepaliveOnLeave);

    // 由背景切回前景時自動補發離線佇列 + 待同步動作 + 檢查網站更新
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        flushUrgentKeepaliveOnLeave();
        return;
      }
      if (document.visibilityState === 'visible') {
        state.retryAttemptCount = 0;
        clearTimeout(state.retryBackoffTimer);
        updateNetworkBanner();
        if (state.sessionToken && navigator.onLine) {
          if (state.outbox.length > 0) {
            flushOutbox(false);
          }
          if (state.pendingActions.length > 0) {
            flushPendingActions(null);
          }
        }
        if (Date.now() - state.lastUpdateCheckAt > 5 * 60 * 1000) {
          checkForWebUpdate(false);
        }
      }
    });

    // Loading / Prompt 彈窗期間徹底禁止觸控滑動背景畫面（特別針對 iOS Safari）
    ['loading-overlay', 'push-prompt-modal'].forEach(function (id) {
      $(id).addEventListener('touchmove', function (e) {
        e.preventDefault();
      }, { passive: false });
    });

    ['settings-u1-color', 'settings-u2-color'].forEach(function (id) {
      $(id).addEventListener('input', syncColorSwatches);
    });

    // Composer events
    $('composer-cancel-btn').addEventListener('click', closeComposer);
    $('composer-modal').addEventListener('click', function (e) {
      if (e.target === $('composer-modal')) closeComposer();
    });
    $('composer-submit-btn').addEventListener('click', submitComposer);
    $('composer-file-input').addEventListener('change', handleFileSelection);
    ['composer-title', 'composer-content', 'composer-location', 'composer-tags', 'composer-date'].forEach(function (id) {
      $(id).addEventListener('input', saveDraftToStorage);
    });
    document.querySelectorAll('.quick-tag-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        appendQuickTag(btn.getAttribute('data-tag'));
      });
    });

    // Lightbox events
    $('lightbox-close-btn').addEventListener('click', function () { closeLightbox(false); });
    $('lightbox-load-hd-btn').addEventListener('click', loadCurrentLightboxFullPhoto);
    $('lightbox-modal').addEventListener('click', function (e) {
      if (e.target === $('lightbox-modal')) closeLightbox(false);
    });
    $('lightbox-bottom').addEventListener('click', function (e) {
      if (e.target === $('lightbox-bottom') && $('lightbox-modal').classList.contains('is-text-only')) {
        closeLightbox(false);
      }
    });
    $('lightbox-content').addEventListener('scroll', syncLightboxContentFade, { passive: true });
    document.addEventListener('keydown', function (e) {
      if (!$('lightbox-modal').classList.contains('hidden')) {
        if (e.key === 'Escape') closeLightbox(false);
        if (e.key === 'ArrowLeft') stepLightbox(-1);
        if (e.key === 'ArrowRight') stepLightbox(1);
      }
    });
  }

  /* ==========================================================================
   * Symmetric Modal Open/Close Animation Helpers & Loading Overlay
   * ======================================================================== */

  function openAnimatedModal(id) {
    const el = $(id);
    if (!el) return;
    if (state.modalCloseTimers[id]) {
      clearTimeout(state.modalCloseTimers[id]);
      delete state.modalCloseTimers[id];
    }
    if (!el.classList.contains('hidden') && el.classList.contains('is-open')) {
      return;
    }
    el.classList.remove('hidden');
    void el.offsetWidth;
    el.classList.add('is-open');
  }

  function closeAnimatedModal(id, durationMs, onDone) {
    const el = $(id);
    if (!el) return;
    if (state.modalCloseTimers[id]) {
      clearTimeout(state.modalCloseTimers[id]);
      delete state.modalCloseTimers[id];
    }
    if (el.classList.contains('hidden')) {
      if (onDone) onDone();
      return;
    }
    el.classList.remove('is-open');
    state.modalCloseTimers[id] = setTimeout(function () {
      delete state.modalCloseTimers[id];
      el.classList.add('hidden');
      if (onDone) onDone();
    }, durationMs || 260);
  }

  function lockBackgroundScroll() {
    if (state.isScrollLocked) return;
    state.scrollLockY = window.scrollY || window.pageYOffset || 0;
    document.body.style.top = '-' + state.scrollLockY + 'px';
    document.body.classList.add('scroll-locked');
    state.isScrollLocked = true;
  }

  function unlockBackgroundScroll() {
    if (!state.isScrollLocked) return;
    const stillOpen = ['loading-overlay', 'push-prompt-modal', 'anniv-modal', 'lightbox-modal'].some(function (id) {
      const el = $(id);
      return el && !el.classList.contains('hidden') && el.classList.contains('is-open');
    });
    if (stillOpen) return;
    document.body.classList.remove('scroll-locked');
    document.body.style.top = '';
    window.scrollTo(0, state.scrollLockY);
    state.isScrollLocked = false;
  }

  function showLoading(title, subtitle, progressPercent) {
    $('loading-title').textContent = title || '處理中…';
    $('loading-subtitle').textContent = subtitle || '';
    const wrap = $('loading-progress-wrap');
    const fill = $('loading-progress-fill');
    if (typeof progressPercent === 'number') {
      wrap.classList.remove('hidden');
      fill.style.width = Math.max(0, Math.min(100, progressPercent)) + '%';
    } else {
      wrap.classList.add('hidden');
      fill.style.width = '0%';
    }
    lockBackgroundScroll();
    openAnimatedModal('loading-overlay');
  }

  function hideLoading() {
    closeAnimatedModal('loading-overlay', 220, unlockBackgroundScroll);
  }

  /* ==========================================================================
   * Website Version & Update Checker (docs/version.json)
   * ======================================================================== */

  function isNewerVersion(remoteVer, localVer) {
    const r = String(remoteVer || '').replace(/^v/i, '').split('.').map(function (n) { return parseInt(n, 10) || 0; });
    const l = String(localVer || '').replace(/^v/i, '').split('.').map(function (n) { return parseInt(n, 10) || 0; });
    const len = Math.max(r.length, l.length);
    for (let i = 0; i < len; i++) {
      const rv = r[i] || 0;
      const lv = l[i] || 0;
      if (rv > lv) return true;
      if (rv < lv) return false;
    }
    return false;
  }

  async function checkForWebUpdate(isManual) {
    state.lastUpdateCheckAt = Date.now();
    const statusEl = $('settings-version-status');
    const checkBtn = $('check-update-btn');
    const applyBtn = $('apply-update-btn');

    if (isManual) {
      checkBtn.disabled = true;
      statusEl.textContent = '正在檢查網站是否有新版本…';
    }

    try {
      const res = await fetch('./version.json?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) throw new Error('無法讀取版本資訊');
      const info = await res.json();
      const remoteVer = String(info.version || '').trim();

      if (remoteVer && isNewerVersion(remoteVer, APP_VERSION)) {
        state.latestVersionInfo = info;
        $('update-banner-version').textContent = 'v' + remoteVer;
        $('update-banner').classList.remove('hidden');

        const notes = info.notes ? '（' + info.notes + '）' : '';
        statusEl.textContent = '✨ 發現新版本 v' + remoteVer + notes;
        applyBtn.textContent = '✨ 立即套用 v' + remoteVer;
        applyBtn.classList.remove('hidden');
        if (isManual) showToast('發現網站新版本 v' + remoteVer + ' ✨');
      } else {
        state.latestVersionInfo = null;
        $('update-banner').classList.add('hidden');
        applyBtn.classList.add('hidden');
        statusEl.textContent = '✅ 目前已經係最新版本（v' + APP_VERSION + '）。';
        if (isManual) showToast('目前已經係最新版本（v' + APP_VERSION + '）');
      }
    } catch (err) {
      if (isManual) {
        statusEl.textContent = '暫時未能連線檢查更新，請稍後再試。';
        showToast('檢查更新失敗，請檢查網絡連線');
      }
    } finally {
      if (isManual) {
        checkBtn.disabled = false;
      }
    }
  }

  async function applyWebUpdate() {
    const nextVer = (state.latestVersionInfo && state.latestVersionInfo.version) || String(Date.now());
    showLoading('正在更新網站…', '正在載入最新版本 v' + nextVer);
    try {
      if ('caches' in window && window.caches) {
        const keys = await window.caches.keys();
        await Promise.all(keys.map(function (k) { return window.caches.delete(k); }));
      }
    } catch (e) {}

    const base = window.location.origin + window.location.pathname;
    window.location.replace(base + '?v=' + encodeURIComponent(nextVer) + '&t=' + Date.now());
  }

  /* ==========================================================================
   * Google Sign-In & Session Management
   * ======================================================================== */

  function initGoogleSignInButton() {
    let attempts = 0;
    const timer = setInterval(function () {
      attempts++;
      if (window.google && window.google.accounts && window.google.accounts.id) {
        clearInterval(timer);
        window.google.accounts.id.initialize({
          client_id: cfg.GOOGLE_CLIENT_ID,
          callback: handleGoogleCredentialResponse,
          auto_select: false
        });
        window.google.accounts.id.renderButton($('google-signin-button'), {
          theme: 'outline',
          size: 'large',
          shape: 'pill',
          text: 'signin_with',
          width: 280,
          locale: 'zh_HK'
        });
      } else if (attempts > 60) {
        clearInterval(timer);
        showLoginStatus('error', '無法載入 Google 登入元件，請檢查網絡連線後重新整理。');
      }
    }, 150);
  }

  async function handleGoogleCredentialResponse(response) {
    if (!response || !response.credential) {
      showLoginStatus('error', '未能取得 Google 登入憑證，請重試。');
      return;
    }

    showLoginStatus('info', '正在向後端核對白名單身份…');
    try {
      const res = await apiPost('auth_google', { idToken: response.credential }, false);
      if (!res.ok) {
        showLoginStatus('error', '⛔ ' + (res.message || '存取被拒絕'));
        return;
      }

      state.sessionToken = res.sessionToken;
      state.user = res.user;
      state.meta = res.meta || state.meta;
      persistSession();
      hideLoginStatus();
      enterApp();
      await loadOutboxFromCache();
      await loadPendingActionsFromCache();
      await fetchBootstrap(false, { blocking: true });
    } catch (err) {
      showLoginStatus('error', '連線後端失敗：' + err.message);
    }
  }

  async function tryRestoreSession() {
    try {
      const saved = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      if (!saved || !saved.sessionToken) return;

      state.sessionToken = saved.sessionToken;
      state.user = saved.user || null;
      state.meta = saved.meta || state.meta;
      enterApp();

      // 0 秒秒開：先從本機 IndexedDB 同時讀取快照、離線佇列與待同步動作
      await Promise.all([
        loadOutboxFromCache(),
        loadPendingActionsFromCache(),
        (async function () {
          if (!window.PhotoCache || !window.PhotoCache.getKv) return;
          const snapshot = await window.PhotoCache.getKv(SNAPSHOT_KV_KEY);
          if (snapshot && Array.isArray(snapshot.entries)) {
            state.entries = snapshot.entries;
            state.trash = Array.isArray(snapshot.trash) ? snapshot.trash : [];
            if (snapshot.meta) {
              state.meta = Object.assign({}, state.meta, snapshot.meta);
            }
          }
        })()
      ]);

      applyOptimisticPendingOverlay();
      if (state.entries.length > 0 || state.trash.length > 0) {
        renderHeader();
        renderAll();
      } else {
        renderOutbox();
      }

      // 啟動即先由本機快取 0 秒秒讀推播狀態（唔搶跑問伺服器，等 fetchBootstrap 補傳完待同步設定先再拉雲端，徹底杜絕舊值倒蓋！）
      refreshPushUi({ silent: true, cacheOnly: true });

      // 有訊號時彈出醒目全屏同步提示並同步最新 Google Sheet 資料，離線則直接保留本機快取秒開
      if (navigator.onLine) {
        if (state.outbox.length > 0) {
          flushOutbox(false);
        }
        fetchBootstrap(false, { blocking: true });
      } else {
        updateNetworkBanner();
      }
    } catch (err) {
      localStorage.removeItem(SESSION_KEY);
    }
  }

  function persistSession() {
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      sessionToken: state.sessionToken,
      user: state.user,
      meta: state.meta
    }));
  }

  function saveSnapshotToCache() {
    if (!window.PhotoCache || !window.PhotoCache.setKv) return;
    try {
      window.PhotoCache.setKv(SNAPSHOT_KV_KEY, {
        entries: state.entries,
        trash: state.trash,
        meta: state.meta
      });
    } catch (e) {}
  }

  async function logout() {
    clearTimeout(state.retryBackoffTimer);
    localStorage.removeItem(SESSION_KEY);
    clearPushPrefsSyncBackup();
    state.sessionToken = null;
    state.user = null;
    state.entries = [];
    state.trash = [];
    state.outbox = [];
    state.pendingActions = [];
    state.photoDataMap = {};
    state.outboxProgressMap = {};
    state.purgeProgressMap = {};
    state.orphanScanResult = null;
    state.isCleaningOrphans = false;
    state.lastRenderedDataSig = '';
    state.pushSubscription = null;
    state.pushServerSubscribed = null;
    state.pushDeviceCount = 0;
    state.pushStatusLoaded = false;
    state.pushPrefsEpoch = 0;
    state.devToolsUnlocked = false;
    syncDevToolsVisibility();
    state.inFlightIds.clear();
    if (state.thumbObserver) {
      state.thumbObserver.disconnect();
    }
    if (window.PhotoCache) {
      await window.PhotoCache.clearAll();
    }
    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.google.accounts.id.disableAutoSelect();
    }
    renderOutbox();
    $('app-view').classList.add('hidden');
    $('login-view').classList.remove('hidden');
    showLoginStatus('info', '已安全登出，並清空本機私密快取。');
  }

  function enterApp() {
    $('login-view').classList.add('hidden');
    $('app-view').classList.remove('hidden');
    renderHeader();
    updateNetworkBanner();
  }

  function showLoginStatus(type, text) {
    const el = $('login-status');
    el.className = 'login-status ' + type;
    el.textContent = text;
    el.classList.remove('hidden');
  }

  function hideLoginStatus() {
    $('login-status').classList.add('hidden');
  }

  /* ==========================================================================
   * Network Status, Unified Local-First Sync Queue & Outbox (v3.2.0)
   * ======================================================================== */

  function isNetworkError(err) {
    if (!navigator.onLine) return true;
    const msg = String((err && err.message) || err || '');
    return /failed to fetch|load failed|networkerror|network request failed|abort|timeout/i.test(msg);
  }

  function scheduleRetryBackoff() {
    clearTimeout(state.retryBackoffTimer);
    if (!navigator.onLine || !state.sessionToken) return;
    if (state.outbox.length === 0 && state.pendingActions.length === 0) {
      state.retryAttemptCount = 0;
      return;
    }
    const delayMs = Math.min(45000, 3000 * Math.pow(2, Math.min(state.retryAttemptCount, 4)));
    state.retryAttemptCount++;
    state.retryBackoffTimer = setTimeout(function () {
      if (!navigator.onLine || !state.sessionToken) return;
      if (state.outbox.length > 0 && !state.isFlushingOutbox) {
        flushOutbox(false);
      }
      if (state.pendingActions.length > 0 && !state.isFlushingActions) {
        flushPendingActions(null);
      }
    }, delayMs);
  }

  function updateNetworkBanner() {
    const banner = $('network-banner');
    if (!banner) return;

    const pendingCount = state.pendingActions.length;
    const purgingCount = state.pendingActions.filter(function (a) { return a.type === 'purge_entry'; }).length;

    if (state.isFlushingOutbox || state.isFlushingActions) {
      banner.className = 'network-banner syncing';
      if (state.isFlushingOutbox) {
        banner.textContent = '⏳ 正在自動續傳未完成嘅回憶上雲端…';
      } else if (purgingCount > 0) {
        banner.textContent = '🗑 正在分批安全清理雲端相片（中斷重開會自動續刪）…';
      } else {
        banner.textContent = '⏳ 正在將本機待同步修改寫入 Google Sheet…';
      }
      return;
    }

    if (!navigator.onLine) {
      banner.className = 'network-banner offline';
      if (state.outbox.length > 0 || pendingCount > 0) {
        const parts = [];
        if (state.outbox.length > 0) parts.push(state.outbox.length + ' 篇回憶');
        if (pendingCount > 0) parts.push(pendingCount + ' 項變更');
        banner.textContent = '✈️ 目前離線模式（' + parts.join('、') + '待有訊號自動同步）';
      } else {
        banner.textContent = '✈️ 目前無訊號：仍可瀏覽已快取回憶，亦可繼續操作稍後自動同步';
      }
      return;
    }

    if (state.outbox.length > 0) {
      banner.className = 'network-banner syncing';
      banner.textContent = '📦 有 ' + state.outbox.length + ' 篇未完成回憶等待續傳，點「立即續傳」或下拉可即刻傳送';
      return;
    }

    if (purgingCount > 0) {
      banner.className = 'network-banner syncing';
      banner.textContent = '🗑 有 ' + purgingCount + ' 篇垃圾桶紀錄待繼續清理雲端相片…';
      return;
    }

    if (pendingCount > 0) {
      banner.className = 'network-banner syncing';
      banner.textContent = '⏳ 有 ' + pendingCount + ' 項變更等待同步至 Google Sheet…';
      return;
    }

    banner.className = 'network-banner hidden';
    banner.textContent = '';
  }

  function updateComposerOfflineHint() {
    const hint = $('composer-offline-hint');
    if (!hint) return;
    hint.classList.toggle('hidden', navigator.onLine);
  }

  function setPushSyncPill(mode, text) {
    const pill = $('push-sync-pill');
    if (!pill) return;
    clearTimeout(state.pushSyncHideTimer);
    if (!mode) {
      pill.className = 'sync-pill hidden';
      pill.textContent = '';
      return;
    }
    pill.className = 'sync-pill ' + mode;
    pill.textContent = text;
    if (mode === 'saved') {
      state.pushSyncHideTimer = setTimeout(function () {
        pill.className = 'sync-pill hidden';
        pill.textContent = '';
      }, 2400);
    }
  }

  function setConfigSyncPill(mode, text) {
    const pill = $('config-sync-pill');
    if (!pill) return;
    clearTimeout(state.configSyncHideTimer);
    if (!mode) {
      pill.className = 'sync-pill hidden';
      pill.textContent = '';
      return;
    }
    pill.className = 'sync-pill ' + mode;
    pill.textContent = text;
    if (mode === 'saved') {
      state.configSyncHideTimer = setTimeout(function () {
        pill.className = 'sync-pill hidden';
        pill.textContent = '';
      }, 2400);
    }
  }

  function setAnnivSyncPill(mode, text) {
    const pill = $('anniv-sync-pill');
    if (!pill) return;
    clearTimeout(state.annivSyncHideTimer);
    if (!mode) {
      pill.className = 'sync-pill hidden';
      pill.textContent = '';
      return;
    }
    pill.className = 'sync-pill ' + mode;
    pill.textContent = text;
    if (mode === 'saved') {
      state.annivSyncHideTimer = setTimeout(function () {
        pill.className = 'sync-pill hidden';
        pill.textContent = '';
      }, 2400);
    }
  }

  function writePushPrefsSyncBackup(endpoint, prefs) {
    try {
      localStorage.setItem(PUSH_PREFS_SYNC_BACKUP_KEY, JSON.stringify({
        endpoint: endpoint,
        prefs: prefs,
        updatedAt: Date.now()
      }));
    } catch (e) {}
  }

  function readPushPrefsSyncBackup() {
    try {
      const raw = localStorage.getItem(PUSH_PREFS_SYNC_BACKUP_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.endpoint && parsed.prefs ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function clearPushPrefsSyncBackup(endpointOptional, maxUpdatedAtOptional) {
    try {
      if (endpointOptional || maxUpdatedAtOptional) {
        const cur = readPushPrefsSyncBackup();
        if (!cur) return;
        if (endpointOptional && cur.endpoint !== endpointOptional) return;
        if (maxUpdatedAtOptional && cur.updatedAt > maxUpdatedAtOptional) return;
      }
      localStorage.removeItem(PUSH_PREFS_SYNC_BACKUP_KEY);
    } catch (e) {}
  }

  async function loadPendingActionsFromCache() {
    if (!window.PhotoCache || !window.PhotoCache.getKv) {
      state.pendingActions = [];
    } else {
      const list = await window.PhotoCache.getKv(PENDING_ACTIONS_KV_KEY);
      state.pendingActions = Array.isArray(list) ? list : [];
    }

    // 秒殺 App 保底：若上次撥動通知開關時 IndexedDB 未趕得切落盤，從同步 localStorage 備份無損復原！
    const backup = readPushPrefsSyncBackup();
    if (backup) {
      const existing = state.pendingActions.find(function (a) {
        return a.type === 'push_prefs' && a.endpoint === backup.endpoint;
      });
      if (!existing || (backup.updatedAt || 0) >= (existing.createdAt || 0)) {
        state.pendingActions = state.pendingActions.filter(function (a) {
          return !(a.type === 'push_prefs' && a.endpoint === backup.endpoint);
        });
        state.pendingActions.push({
          id: 'act_backup_' + (backup.updatedAt || Date.now()),
          type: 'push_prefs',
          endpoint: backup.endpoint,
          prefs: backup.prefs,
          createdAt: backup.updatedAt || Date.now()
        });
        await savePendingActionsToCache();
      }
    }
  }

  async function savePendingActionsToCache() {
    if (!window.PhotoCache || !window.PhotoCache.setKv) return;
    try {
      await window.PhotoCache.setKv(PENDING_ACTIONS_KV_KEY, state.pendingActions);
    } catch (e) {}
  }

  async function upsertPendingAction(action) {
    const record = Object.assign({
      id: 'act_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      createdAt: Date.now()
    }, action);

    state.pendingActions = state.pendingActions.filter(function (item) {
      if (record.type === 'toggle_like' && item.type === 'toggle_like' && item.entryId === record.entryId) {
        return false;
      }
      if (record.type === 'push_prefs' && item.type === 'push_prefs' && item.endpoint === record.endpoint) {
        return false;
      }
      if (record.type === 'push_sub' && (item.type === 'push_sub' || item.type === 'push_unsub') && item.endpoint === record.endpoint) {
        return false;
      }
      if (record.type === 'push_unsub' && (item.type === 'push_sub' || item.type === 'push_unsub' || item.type === 'push_prefs') && item.endpoint === record.endpoint) {
        return false;
      }
      if (record.type === 'update_config' && item.type === 'update_config') {
        record.payload = Object.assign({}, item.payload || {}, record.payload || {});
        return false;
      }
      if ((record.type === 'soft_delete' || record.type === 'restore') &&
          (item.type === 'soft_delete' || item.type === 'restore') &&
          item.entryId === record.entryId) {
        return false;
      }
      if (record.type === 'purge_entry' &&
          (item.type === 'purge_entry' || item.type === 'restore' || item.type === 'toggle_like') &&
          item.entryId === record.entryId) {
        return false;
      }
      return true;
    });
    state.pendingActions.push(record);
    await savePendingActionsToCache();
    updateNetworkBanner();
    return record;
  }

  async function removePendingAction(predicate) {
    const before = state.pendingActions.length;
    state.pendingActions = state.pendingActions.filter(function (item) { return !predicate(item); });
    if (state.pendingActions.length !== before) {
      await savePendingActionsToCache();
      updateNetworkBanner();
    }
  }

  function applyConfigPayloadToLocalState(payload) {
    if (!payload) return;
    if (payload.coupleTitle) {
      state.meta.coupleTitle = payload.coupleTitle;
    }
    if (Array.isArray(payload.customAnniversaries)) {
      state.meta.customAnniversaries = payload.customAnniversaries.map(function (a) {
        return Object.assign({}, a);
      });
    }
    const users = (state.meta.users || []).map(function (u) { return Object.assign({}, u); });
    if (users[0]) {
      if (payload.user1Name) users[0].name = payload.user1Name;
      if (payload.user1Color) users[0].color = payload.user1Color;
    }
    if (users[1]) {
      if (payload.user2Name) users[1].name = payload.user2Name;
      if (payload.user2Color) users[1].color = payload.user2Color;
    }
    state.meta.users = users;
    if (state.user && state.user.email) {
      const me = users.find(function (u) { return u.email === state.user.email.toLowerCase(); });
      if (me) {
        state.user = Object.assign({}, state.user, { name: me.name, color: me.color });
      }
    }
  }

  /**
   * 將尚未同步完成嘅本機樂觀動作套用到 state.entries / state.trash / state.meta，
   * 確保即使背景重新拉取雲端資料，畫面亦唔會閃回舊狀態。
   */
  function applyOptimisticPendingOverlay() {
    state.pendingActions.forEach(function (act) {
      if (act.type === 'update_config' && act.payload) {
        applyConfigPayloadToLocalState(act.payload);
      } else if (act.type === 'soft_delete') {
        const idx = state.entries.findIndex(function (e) { return e.id === act.entryId; });
        if (idx !== -1) {
          const item = state.entries.splice(idx, 1)[0];
          if (!state.trash.some(function (t) { return t.id === item.id; })) {
            state.trash.unshift(item);
          }
        }
      } else if (act.type === 'restore') {
        const idx = state.trash.findIndex(function (e) { return e.id === act.entryId; });
        if (idx !== -1) {
          const item = state.trash.splice(idx, 1)[0];
          item.purging = false;
          if (!state.entries.some(function (e) { return e.id === item.id; })) {
            state.entries.unshift(item);
          }
          sortEntriesDesc();
        }
      } else if (act.type === 'purge_entry') {
        const tItem = state.trash.find(function (e) { return e.id === act.entryId; });
        if (tItem) {
          tItem.purging = true;
        }
      }
    });
  }

  /**
   * 統一沖洗所有本機待同步佇列（按優先順序：設定 → 推播開關/偏好 → 軟刪/還原 → 派心 → 可續刪垃圾桶）
   * 所有細請求均啟用 keepalive: true，即使秒閂 App 亦可由系統網絡層繼續送達；
   * 若遇網絡中斷則原封不動保留於 IndexedDB，下次開 App／切前景／有訊號即自動續跑。
   */
  async function flushPendingActions(bootstrapEntriesOptional, options) {
    const opts = options || {};
    if (!state.sessionToken || !navigator.onLine) return;

    // 共享等待鎖：如果已經有一輪沖洗進行中，呼叫方必須真正等佢完成，唔可以 0ms 跳過搶先去讀舊值！
    if (state.flushActionsPromise) {
      try {
        await state.flushActionsPromise;
      } catch (e) {}
      // 等完後若佇列仍有符合條件嘅新項目（例如剛寫入或需要 bootstrapEntries），先繼續行新一輪
      const hasRemaining = state.pendingActions.some(function (a) {
        if (opts.onlyNonLike && (a.type === 'toggle_like' || a.type === 'purge_entry')) return false;
        if (opts.skipPurge && a.type === 'purge_entry') return false;
        return true;
      });
      if (!hasRemaining || state.flushActionsPromise) return;
    }

    if (state.pendingActions.length === 0) return;

    const runPromise = (async function () {
      state.isFlushingActions = true;
      updateNetworkBanner();

      let needBootstrapForLikes = false;
      let hadNetworkFailure = false;
      let trashChanged = false;

      const priorityOrder = {
        update_config: 1,
        push_unsub: 2,
        push_sub: 3,
        push_prefs: 4,
        soft_delete: 5,
        restore: 6,
        toggle_like: 7,
        purge_entry: 8,
        delete_orphan_files: 9
      };

      try {
        const snapshot = state.pendingActions.slice().sort(function (a, b) {
          return (priorityOrder[a.type] || 99) - (priorityOrder[b.type] || 99);
        });

        for (let i = 0; i < snapshot.length; i++) {
          const act = snapshot[i];
          if (!state.pendingActions.some(function (x) { return x.id === act.id; })) continue;
          if (opts.skipPurge && act.type === 'purge_entry') continue;
          if (opts.onlyNonLike && (act.type === 'toggle_like' || act.type === 'purge_entry')) continue;

          if (act.type === 'update_config') {
            if (act.payload && act.payload.customAnniversaries !== undefined) {
              setAnnivSyncPill('syncing', '⏳ 同步中…');
            }
            if (!act.payload || act.payload.coupleTitle !== undefined || act.payload.user1Name !== undefined || act.payload.user2Name !== undefined) {
              setConfigSyncPill('syncing', '⏳ 同步中…');
            }
            const res = await apiPost('update_config', act.payload, true, { keepalive: true });
            if (res.ok) {
              await removePendingAction(function (x) { return x.id === act.id; });
              if (res.user) state.user = res.user;
              if (res.meta) state.meta = res.meta;
              persistSession();
              saveSnapshotToCache();
              renderHeader();
              renderNextMilestoneBanner();
              renderCustomAnniversariesList();
              if (act.payload && act.payload.customAnniversaries !== undefined) {
                setAnnivSyncPill('saved', '✅ 已同步');
              }
              if (!act.payload || act.payload.coupleTitle !== undefined || act.payload.user1Name !== undefined || act.payload.user2Name !== undefined) {
                setConfigSyncPill('saved', '✅ 已同步');
              }
            }
          } else if (act.type === 'push_unsub') {
            setPushSyncPill('syncing', '⏳ 關閉同步中…');
            const res = await apiPost('delete_push_sub', { endpoint: act.endpoint }, true, { keepalive: true });
            if (res.ok) {
              await removePendingAction(function (x) { return x.id === act.id; });
              state.pushPrefsEpoch++;
              state.pushServerSubscribed = false;
              savePushStatusCache({
                endpoint: '',
                subscribedThisDevice: false,
                deviceCount: Math.max(0, (state.pushDeviceCount || 1) - 1),
                prefs: null
              });
              setPushSyncPill('saved', '✅ 已關閉');
            }
          } else if (act.type === 'push_sub') {
            setPushSyncPill('syncing', '⏳ 開啟同步中…');
            const res = await apiPost('save_push_sub', {
              subscription: act.subscription,
              deviceLabel: act.deviceLabel,
              prefs: act.prefs
            }, true, { keepalive: true });
            if (res.ok) {
              await removePendingAction(function (x) { return x.id === act.id; });
              state.pushPrefsEpoch++;
              state.pushServerSubscribed = true;
              savePushStatusCache({
                endpoint: act.endpoint,
                subscribedThisDevice: true,
                deviceCount: Math.max(1, state.pushDeviceCount || 1),
                prefs: act.prefs
              });
              setPushSyncPill('saved', '✅ 已開啟');
            }
          } else if (act.type === 'push_prefs') {
            setPushSyncPill('syncing', '⏳ 同步中…');
            const res = await apiPost('update_push_prefs', {
              endpoint: act.endpoint,
              prefs: act.prefs
            }, true, { keepalive: true });
            if (res.ok) {
              await removePendingAction(function (x) { return x.id === act.id; });
              clearPushPrefsSyncBackup(act.endpoint, act.createdAt);
              state.pushPrefsEpoch++;
              if (window.PhotoCache && window.PhotoCache.setKv) {
                window.PhotoCache.setKv(PUSH_PREFS_CACHE_KV_KEY, {
                  endpoint: act.endpoint,
                  prefs: act.prefs,
                  updatedAt: Date.now()
                });
              }
              savePushStatusCache({
                endpoint: act.endpoint,
                subscribedThisDevice: state.pushServerSubscribed !== false,
                deviceCount: Math.max(1, state.pushDeviceCount || 1),
                prefs: act.prefs
              });
              setPushSyncPill('saved', '✅ 已同步');
            }
          } else if (act.type === 'soft_delete') {
            const res = await apiPost('delete_entry', { id: act.entryId }, true, { keepalive: true });
            if (res.ok || res.error === 'NOT_FOUND' || res.error === 'FORBIDDEN_OWNER') {
              await removePendingAction(function (x) { return x.id === act.id; });
            }
          } else if (act.type === 'restore') {
            const res = await apiPost('restore_entry', { id: act.entryId }, true, { keepalive: true });
            if (res.ok || res.error === 'NOT_FOUND' || res.error === 'PURGING_IN_PROGRESS' || res.error === 'FORBIDDEN_OWNER') {
              await removePendingAction(function (x) { return x.id === act.id; });
              if (res.ok && res.entry) {
                const idx = state.entries.findIndex(function (e) { return e.id === res.entry.id; });
                if (idx !== -1) state.entries[idx] = res.entry;
              }
            }
          } else if (act.type === 'toggle_like') {
            if (!Array.isArray(bootstrapEntriesOptional)) {
              needBootstrapForLikes = true;
              continue;
            }
            const myEmail = state.user ? state.user.email.toLowerCase() : '';
            const srvEntry = bootstrapEntriesOptional.find(function (e) { return e.id === act.entryId; });
            if (!srvEntry || !myEmail) {
              await removePendingAction(function (x) { return x.id === act.id; });
              continue;
            }
            const srvLiked = (srvEntry.likedBy || []).indexOf(myEmail) !== -1;
            if (srvLiked === Boolean(act.desiredLiked)) {
              await removePendingAction(function (x) { return x.id === act.id; });
            } else {
              const likeRes = await apiPost('toggle_like', { id: act.entryId }, true, { keepalive: true });
              if (likeRes.ok && Array.isArray(likeRes.likedBy)) {
                srvEntry.likedBy = likeRes.likedBy;
                await removePendingAction(function (x) { return x.id === act.id; });
              }
            }
          } else if (act.type === 'purge_entry') {
            const purgeResult = await runPurgeEntryStepLoop(act);
            if (purgeResult.completed) {
              trashChanged = true;
            } else if (purgeResult.networkError) {
              hadNetworkFailure = true;
            }
          } else if (act.type === 'delete_orphan_files') {
            const delRes = await apiPost('delete_orphan_files', { fileIds: act.fileIds || [] }, true, { keepalive: true });
            if (delRes.ok || delRes.error === 'UNKNOWN_ACTION') {
              await removePendingAction(function (x) { return x.id === act.id; });
            }
          }
        }

        if (!hadNetworkFailure && state.pendingActions.length === 0) {
          state.retryAttemptCount = 0;
        }
      } catch (err) {
        if (isNetworkError(err)) {
          hadNetworkFailure = true;
          if (state.pendingActions.some(function (x) { return x.type === 'push_prefs' || x.type === 'push_sub' || x.type === 'push_unsub'; })) {
            setPushSyncPill('queued', '📦 待連線同步');
          }
          if (state.pendingActions.some(function (x) { return x.type === 'update_config'; })) {
            setConfigSyncPill('queued', '📦 待連線同步');
          }
        }
      } finally {
        state.isFlushingActions = false;
        state.flushActionsPromise = null;
        updateNetworkBanner();
        if (trashChanged) {
          saveSnapshotToCache();
          renderTrashBadge();
          renderTrash();
        }
      }

      if (hadNetworkFailure) {
        scheduleRetryBackoff();
      }

      if (needBootstrapForLikes && !opts.onlyNonLike && !state.isSyncing && navigator.onLine) {
        fetchBootstrap(false);
      }
    })();

    state.flushActionsPromise = runPromise;
    return runPromise;
  }

  /**
   * 垃圾桶逐批可續刪循環：每次向後端刪 2 張雲端相片，即時更新卡底進度條，
   * 直到後端確認 0 張殘留並刪除 Google Sheet 紀錄才移除本地任務。
   */
  async function runPurgeEntryStepLoop(act) {
    const entryId = act.entryId;
    const trashEntry = state.trash.find(function (e) { return e.id === entryId; });
    const initialTotal = Math.max(
      Number(act.totalPhotos) || 0,
      trashEntry && Array.isArray(trashEntry.photos) ? trashEntry.photos.length : 0
    );

    if (trashEntry) {
      trashEntry.purging = true;
    }

    let remaining = trashEntry && Array.isArray(trashEntry.photos) ? trashEntry.photos.length : initialTotal;
    const initDone = Math.max(0, initialTotal - remaining);
    const initPct = initialTotal > 0 ? Math.max(8, Math.round((initDone / initialTotal) * 92)) : 45;

    updateTrashPurgeCardProgress(entryId, {
      active: true,
      totalPhotos: initialTotal,
      remainingPhotos: remaining,
      percent: initPct,
      label: initialTotal > 0
        ? '正在清理雲端相片 ' + initDone + ' / ' + initialTotal + ' 張…'
        : '正在刪除 Google Sheet 紀錄…'
    });

    try {
      let guardLoops = 0;
      while (guardLoops < 80) {
        guardLoops++;
        if (!navigator.onLine) {
          throw new Error('Failed to fetch');
        }

        let res = await apiPost('purge_entry_step', { id: entryId, batchSize: 2 });

        // 向下兼容：若後端 Code.gs 尚未部署新版 purge_entry_step，自動降級呼叫舊接口
        if (!res.ok && res.error === 'UNKNOWN_ACTION') {
          res = await apiPost('permanent_delete_entry', { id: entryId });
          if (res.ok) {
            res.done = true;
            res.remainingPhotos = 0;
          }
        }

        if (!res.ok) {
          if (res.error === 'NOT_FOUND') {
            res.done = true;
            res.remainingPhotos = 0;
          } else if (res.error === 'NOT_IN_TRASH' || res.error === 'FORBIDDEN_OWNER') {
            await removePendingAction(function (x) { return x.id === act.id; });
            delete state.purgeProgressMap[entryId];
            return { completed: false, networkError: false };
          } else {
            throw new Error(res.message || '清理雲端相片失敗');
          }
        }

        if (res.done) {
          updateTrashPurgeCardProgress(entryId, {
            active: true,
            totalPhotos: initialTotal,
            remainingPhotos: 0,
            percent: 100,
            label: '已完成清理 ✨'
          });
          if (trashEntry && Array.isArray(trashEntry.photos)) {
            trashEntry.photos.forEach(function (p) {
              if (p.thumbId) delete state.photoDataMap[p.thumbId];
              if (p.fullId) delete state.photoDataMap[p.fullId];
            });
          }
          state.trash = state.trash.filter(function (e) { return e.id !== entryId; });
          delete state.purgeProgressMap[entryId];
          await removePendingAction(function (x) { return x.id === act.id; });
          saveSnapshotToCache();
          renderTrashBadge();
          renderTrash();
          return { completed: true, networkError: false };
        }

        remaining = typeof res.remainingPhotos === 'number' ? res.remainingPhotos : Math.max(0, remaining - 2);
        if (trashEntry && Array.isArray(trashEntry.photos) && trashEntry.photos.length > remaining) {
          trashEntry.photos = trashEntry.photos.slice(trashEntry.photos.length - remaining);
          saveSnapshotToCache();
        }

        const doneCount = Math.max(0, initialTotal - remaining);
        const pct = initialTotal > 0 ? Math.min(95, Math.max(10, Math.round((doneCount / initialTotal) * 95))) : 60;
        updateTrashPurgeCardProgress(entryId, {
          active: true,
          totalPhotos: initialTotal,
          remainingPhotos: remaining,
          percent: pct,
          label: '正在清理雲端相片 ' + doneCount + ' / ' + initialTotal + ' 張…'
        });
      }
      return { completed: false, networkError: false };
    } catch (err) {
      const doneCount = Math.max(0, initialTotal - remaining);
      const pct = initialTotal > 0 ? Math.min(95, Math.round((doneCount / initialTotal) * 95)) : 20;
      updateTrashPurgeCardProgress(entryId, {
        active: false,
        totalPhotos: initialTotal,
        remainingPhotos: remaining,
        percent: pct,
        label: initialTotal > 0
          ? '已清理 ' + doneCount + ' / ' + initialTotal + ' 張，等待自動續刪'
          : '等待連線繼續刪除紀錄'
      });
      return { completed: false, networkError: isNetworkError(err) || /DRIVE_TRASH_FAILED|PARTIAL_PURGE/i.test(String(err.message || '')) };
    }
  }

  function updateTrashPurgeCardProgress(entryId, info) {
    state.purgeProgressMap[entryId] = info;
    const card = document.querySelector('.trash-card[data-trash-id="' + CSS.escape(entryId) + '"]');
    if (!card) return;
    const textEl = card.querySelector('.card-progress-text');
    const pctEl = card.querySelector('.card-progress-pct');
    const fillEl = card.querySelector('.card-progress-fill');
    const badgeEl = card.querySelector('.purge-badge');
    if (textEl) textEl.textContent = info.label || '';
    if (pctEl) pctEl.textContent = Math.round(info.percent || 0) + '%';
    if (fillEl) {
      fillEl.style.width = Math.max(4, Math.min(100, info.percent || 0)) + '%';
      fillEl.classList.toggle('is-active', Boolean(info.active));
    }
    if (badgeEl) {
      badgeEl.textContent = info.active ? '🗑 正在分批清理雲端相片…' : '⏳ 已保留進度，待自動續刪';
    }
  }

  async function loadOutboxFromCache() {
    if (!window.PhotoCache || !window.PhotoCache.getOutbox) {
      state.outbox = [];
      return;
    }
    state.outbox = await window.PhotoCache.getOutbox();
  }

  async function enqueueOutboxItem(item) {
    const record = Object.assign({
      id: 'outbox_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      createdAt: Date.now()
    }, item);

    if (window.PhotoCache && window.PhotoCache.putOutboxItem) {
      await window.PhotoCache.putOutboxItem(record);
    }
    const existingIdx = state.outbox.findIndex(function (x) { return x.id === record.id; });
    if (existingIdx !== -1) {
      state.outbox[existingIdx] = record;
    } else {
      state.outbox.unshift(record);
    }
    renderOutbox();
    return record;
  }

  function computeOutboxProgress(item) {
    const live = state.outboxProgressMap[item.id];
    if (live) return live;

    const uploadedCount = (item.uploadedPhotos || []).length;
    const remainingCount = (item.remainingPhotos || []).length;
    const totalCount = uploadedCount + remainingCount;

    if (totalCount === 0) {
      return {
        active: state.isFlushingOutbox,
        percent: state.isFlushingOutbox ? 65 : 15,
        label: state.isFlushingOutbox
          ? '正在寫入回憶紀錄至 Google Sheet…'
          : (navigator.onLine ? '等待寫入回憶紀錄…' : '已暫存文字，待有訊號自動發佈')
      };
    }

    const pct = Math.round((uploadedCount / (totalCount + 0.5)) * 100);
    if (remainingCount === 0) {
      return {
        active: state.isFlushingOutbox,
        percent: 92,
        label: state.isFlushingOutbox
          ? '相片已全數上傳，寫入回憶紀錄中…'
          : '已上傳 ' + uploadedCount + ' / ' + totalCount + ' 張，待完成寫入'
      };
    }

    return {
      active: false,
      percent: Math.max(4, pct),
      label: navigator.onLine
        ? '已上傳 ' + uploadedCount + ' / ' + totalCount + ' 張 · 等待續傳'
        : '已上傳 ' + uploadedCount + ' / ' + totalCount + ' 張 · 等待訊號續傳'
    };
  }

  function updateOutboxCardProgress(outboxId, progressInfo) {
    state.outboxProgressMap[outboxId] = progressInfo;
    const card = document.querySelector('.outbox-card[data-outbox-id="' + CSS.escape(outboxId) + '"]');
    if (!card) return;
    const textEl = card.querySelector('.card-progress-text');
    const pctEl = card.querySelector('.card-progress-pct');
    const fillEl = card.querySelector('.card-progress-fill');
    const badgeEl = card.querySelector('.outbox-badge');
    if (textEl) textEl.textContent = progressInfo.label || '';
    if (pctEl) pctEl.textContent = Math.round(progressInfo.percent || 0) + '%';
    if (fillEl) {
      fillEl.style.width = Math.max(4, Math.min(100, progressInfo.percent || 0)) + '%';
      fillEl.classList.toggle('is-active', Boolean(progressInfo.active));
    }
    if (badgeEl && progressInfo.badgeText) {
      badgeEl.textContent = progressInfo.badgeText;
    }
  }

  function renderOutbox() {
    const listEl = $('outbox-list');
    const pillEl = $('settings-outbox-pill');
    const descEl = $('settings-outbox-desc');
    const flushBtn = $('flush-outbox-btn');
    const count = state.outbox.length;

    if (pillEl) {
      pillEl.textContent = count + ' 篇待傳';
    }
    if (descEl) {
      descEl.textContent = count > 0
        ? '目前有 ' + count + ' 篇回憶安全暫存於手機本機，有返訊號或下次開 App 就會自動續傳上雲端。'
        : '發佈回憶前會先安全落盤喺手機，就算無訊號或中途誤閂 App，下次打開亦會自動續傳上雲端。';
    }
    if (flushBtn) {
      flushBtn.classList.toggle('hidden', count === 0);
      flushBtn.disabled = state.isFlushingOutbox || !navigator.onLine;
      flushBtn.textContent = state.isFlushingOutbox ? '⏳ 正在續傳中…' : ('立即續傳 ' + count + ' 篇待發送回憶');
    }

    if (listEl) {
      if (count === 0) {
        listEl.classList.add('hidden');
        listEl.innerHTML = '';
      } else {
        listEl.classList.remove('hidden');
        listEl.innerHTML = state.outbox.map(function (item) {
          const thumbs = [];
          (item.uploadedPhotos || []).forEach(function (p) {
            const src = state.photoDataMap[p.thumbId];
            if (src) thumbs.push(src);
          });
          (item.remainingPhotos || []).forEach(function (p) {
            if (p.thumbDataUrl) thumbs.push(p.thumbDataUrl);
          });
          const uploadedCount = (item.uploadedPhotos || []).length;
          const remainingCount = (item.remainingPhotos || []).length;
          const photoCount = uploadedCount + remainingCount;
          const prog = computeOutboxProgress(item);
          const badgeText = prog.badgeText || (state.isFlushingOutbox
            ? '↻ 正在自動續傳上雲端…'
            : (navigator.onLine
                ? (uploadedCount > 0 && remainingCount > 0 ? '⏳ 已傳 ' + uploadedCount + '/' + photoCount + ' 張，待續傳' : '⏳ 等待重試補發')
                : '⏳ 等待訊號自動發佈'));

          return (
            '<article class="outbox-card" data-outbox-id="' + escapeAttr(item.id) + '">' +
              '<div class="entry-meta" style="margin-bottom:0">' +
                '<span class="outbox-badge">' + escapeHtml(badgeText) + '</span>' +
                '<span class="entry-date">' + escapeHtml(formatDateYmdZh(item.date || '')) +
                  (photoCount > 0 ? ' · 📷 ' + photoCount + ' 張' : '') + '</span>' +
              '</div>' +
              (item.title ? '<h3 class="trash-card-title">' + escapeHtml(item.title) + '</h3>' : '') +
              (item.content ? '<p class="trash-card-excerpt">' + escapeHtml(item.content) + '</p>' : '') +
              (thumbs.length > 0
                ? '<div class="outbox-thumbs">' + thumbs.slice(0, 5).map(function (src) {
                    return '<img src="' + src + '" alt="暫存相片" />';
                  }).join('') + '</div>'
                : '') +
              '<div class="outbox-actions">' +
                '<button type="button" class="btn-sm btn-primary" data-outbox-retry="' + escapeAttr(item.id) + '"' + (state.isFlushingOutbox ? ' disabled' : '') + '>立即續傳</button>' +
                '<button type="button" class="btn-sm btn-ghost" data-outbox-delete="' + escapeAttr(item.id) + '"' + (state.isFlushingOutbox ? ' disabled' : '') + '>刪除草稿</button>' +
              '</div>' +
              '<div class="card-progress-wrap">' +
                '<div class="card-progress-row">' +
                  '<span class="card-progress-text">' + escapeHtml(prog.label) + '</span>' +
                  '<span class="card-progress-pct">' + Math.round(prog.percent) + '%</span>' +
                '</div>' +
                '<div class="card-progress-track">' +
                  '<div class="card-progress-fill' + (prog.active ? ' is-active' : '') + '" style="width:' + Math.max(4, Math.min(100, Math.round(prog.percent))) + '%"></div>' +
                '</div>' +
              '</div>' +
            '</article>'
          );
        }).join('');

        listEl.querySelectorAll('[data-outbox-retry]').forEach(function (btn) {
          btn.addEventListener('click', function () { flushOutbox(true); });
        });
        listEl.querySelectorAll('[data-outbox-delete]').forEach(function (btn) {
          btn.addEventListener('click', function () {
            deleteOutboxEntry(btn.getAttribute('data-outbox-delete'));
          });
        });
      }
    }

    updateNetworkBanner();
  }

  async function deleteOutboxEntry(outboxId) {
    const target = state.outbox.find(function (x) { return x.id === outboxId; });
    if (!window.confirm('確定要刪除這篇尚未發送的離線回憶嗎？（刪除後無法復原，已上傳一半嘅雲端相亦會一併清理）')) return;

    // 收集草稿入面已上傳上 Drive 嘅半截相片 ID，背景安全清理免留孤兒檔案
    const orphanIds = [];
    if (target && !target.editingId && Array.isArray(target.uploadedPhotos)) {
      target.uploadedPhotos.forEach(function (p) {
        if (!p) return;
        if (p.fullId) orphanIds.push(p.fullId);
        if (p.thumbId) orphanIds.push(p.thumbId);
      });
    }

    if (window.PhotoCache && window.PhotoCache.deleteOutboxItem) {
      await window.PhotoCache.deleteOutboxItem(outboxId);
    }
    delete state.outboxProgressMap[outboxId];
    state.outbox = state.outbox.filter(function (x) { return x.id !== outboxId; });
    renderOutbox();

    if (orphanIds.length > 0) {
      await upsertPendingAction({ type: 'delete_orphan_files', fileIds: orphanIds });
      if (navigator.onLine) {
        flushPendingActions(null, { onlyNonLike: true });
      }
      showToast('已刪除離線草稿並背景清理半截雲端相');
    } else {
      showToast('已刪除離線草稿');
    }
  }

  async function flushOutbox(isManual) {
    if (state.isFlushingOutbox || state.isSubmitting || !state.sessionToken) return;
    if (state.outbox.length === 0) {
      if (isManual) showToast('目前沒有待發送的離線回憶');
      return;
    }
    if (!navigator.onLine) {
      if (isManual) showToast('目前仍未連線，有返訊號會自動補發 ✈️');
      return;
    }

    state.isFlushingOutbox = true;
    renderOutbox();

    let sentCount = 0;
    let hadNetErr = false;
    const queue = state.outbox.slice().reverse(); // 先入先出順序續傳

    try {
      for (let q = 0; q < queue.length; q++) {
        const item = queue[q];
        const uploadedPhotos = (item.uploadedPhotos || []).slice();
        const remaining = (item.remainingPhotos || []).slice();
        const totalPhotos = uploadedPhotos.length + remaining.length;

        // 逐張續傳未完成上傳嘅相片，每完成一張即保存進度＋即時推進卡底進度條
        while (remaining.length > 0) {
          const prepared = remaining[0];
          const doneBefore = uploadedPhotos.length;
          const startPct = Math.max(8, Math.round(((doneBefore + 0.25) / (totalPhotos + 0.6)) * 100));
          updateOutboxCardProgress(item.id, {
            active: true,
            percent: startPct,
            badgeText: '↻ 續傳相片中 (' + (doneBefore + 1) + '/' + totalPhotos + ')',
            label: '正在上傳第 ' + (doneBefore + 1) + ' / ' + totalPhotos + ' 張相片…'
          });

          const uploadRes = await apiPost('upload_photo', {
            photoClientId: prepared.photoClientId || (item.id + '_p_' + doneBefore),
            fileName: prepared.fileName,
            mimeType: prepared.mimeType,
            fullBase64: prepared.fullDataUrl,
            thumbBase64: prepared.thumbDataUrl
          });
          if (!uploadRes.ok || !uploadRes.photo) {
            throw new Error(uploadRes.message || '相片補傳失敗');
          }
          uploadedPhotos.push(uploadRes.photo);
          state.photoDataMap[uploadRes.photo.thumbId] = prepared.thumbDataUrl;
          if (window.PhotoCache) {
            window.PhotoCache.set(uploadRes.photo.thumbId, prepared.thumbDataUrl);
          }
          remaining.shift();
          item.uploadedPhotos = uploadedPhotos;
          item.remainingPhotos = remaining;
          if (window.PhotoCache && window.PhotoCache.putOutboxItem) {
            await window.PhotoCache.putOutboxItem(item);
          }

          const doneAfter = uploadedPhotos.length;
          const afterPct = Math.min(92, Math.round((doneAfter / (totalPhotos + 0.6)) * 100));
          updateOutboxCardProgress(item.id, {
            active: true,
            percent: afterPct,
            badgeText: '↻ 已傳 ' + doneAfter + '/' + totalPhotos + ' 張…',
            label: '已完成上傳 ' + doneAfter + ' / ' + totalPhotos + ' 張相片'
          });
        }

        updateOutboxCardProgress(item.id, {
          active: true,
          percent: 94,
          badgeText: '↻ 正在寫入 Google Sheet…',
          label: '正在寫入回憶紀錄至 Google Sheet…'
        });

        const payload = {
          clientRequestId: item.id,
          date: item.date,
          location: item.location || '',
          title: item.title || '',
          content: item.content || '',
          mood: item.mood || '🥰',
          tags: item.tags || [],
          photos: uploadedPhotos
        };

        let saveRes;
        if (item.editingId) {
          payload.id = item.editingId;
          saveRes = await apiPost('update_entry', payload);
        } else {
          saveRes = await apiPost('create_entry', payload);
        }

        if (!saveRes.ok || !saveRes.entry) {
          throw new Error(saveRes.message || '補發紀錄失敗');
        }

        updateOutboxCardProgress(item.id, {
          active: true,
          percent: 100,
          badgeText: '✅ 續傳完成！',
          label: '已同步至雲端 ✨'
        });

        if (window.PhotoCache && window.PhotoCache.deleteOutboxItem) {
          await window.PhotoCache.deleteOutboxItem(item.id);
        }
        delete state.outboxProgressMap[item.id];
        state.outbox = state.outbox.filter(function (x) { return x.id !== item.id; });

        if (item.editingId) {
          const idx = state.entries.findIndex(function (e) { return e.id === item.editingId; });
          if (idx !== -1) state.entries[idx] = saveRes.entry;
        } else if (!state.entries.some(function (e) { return e.id === saveRes.entry.id; })) {
          state.entries.unshift(saveRes.entry);
        }
        sortEntriesDesc();
        saveSnapshotToCache();
        sentCount++;
      }

      if (sentCount > 0) {
        state.retryAttemptCount = 0;
        state.lastRenderedDataSig = '';
        renderAll();
        showToast('✨ 已自動續傳 ' + sentCount + ' 篇回憶上雲端！');
      }
    } catch (err) {
      hadNetErr = isNetworkError(err);
      // 將未完成卡進度切回待續傳狀態
      state.outbox.forEach(function (item) {
        delete state.outboxProgressMap[item.id];
      });
      if (isManual) {
        showToast(hadNetErr ? '訊號仍不穩定，已保留喺佇列稍後自動續傳' : ('補發失敗：' + err.message));
      }
    } finally {
      state.isFlushingOutbox = false;
      renderOutbox();
    }

    if (hadNetErr) {
      scheduleRetryBackoff();
    }
  }

  function sortEntriesDesc() {
    state.entries.sort(function (a, b) {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return (b.createdAt || '').localeCompare(a.createdAt || '');
    });
  }

  /* ==========================================================================
   * Backend API Client (Supports keepalive for Small Mutations)
   * ======================================================================== */

  async function apiPost(action, payload, requireAuth, opts) {
    const body = Object.assign({ action: action }, payload || {});
    if (requireAuth !== false) {
      body.sessionToken = state.sessionToken;
    }

    const bodyStr = JSON.stringify(body);
    const fetchOpts = {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: bodyStr,
      redirect: 'follow'
    };
    // 細型請求（<60KB）啟用 keepalive，即使撳完即刻滑走殺 App 系統網絡層仍會送埋出去
    if (opts && opts.keepalive && bodyStr.length < 60000) {
      fetchOpts.keepalive = true;
    }

    const res = await fetch(cfg.GAS_API_URL, fetchOpts);
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch (e) {
      throw new Error('後端回應格式異常，請確認 Apps Script 已正確部署最新版本。');
    }

    if (requireAuth !== false && !json.ok && (json.error === 'UNAUTHORIZED' || json.error === 'SESSION_EXPIRED' || json.error === 'FORBIDDEN')) {
      await logout();
      showLoginStatus('error', json.message || '登入狀態已失效，請重新登入。');
      throw new Error(json.message || '登入狀態已失效');
    }

    return json;
  }

  function computeDataSignature(entries, trash, meta) {
    try {
      const eSig = (entries || []).map(function (e) {
        return e.id + '|' + (e.updatedAt || '') + '|' + ((e.likedBy || []).length) + '|' + ((e.photos || []).length);
      }).join(',');
      const tSig = (trash || []).map(function (t) {
        return t.id + '|' + (t.updatedAt || '') + '|' + (t.purging ? 'P' : 'T') + '|' + ((t.photos || []).length);
      }).join(',');
      const mSig = [meta.coupleTitle, meta.anniversaryDate, JSON.stringify(meta.users || []), JSON.stringify(meta.customAnniversaries || [])].join('|');
      return eSig + '##' + tSig + '##' + mSig;
    } catch (e) {
      return String(Date.now());
    }
  }

  async function fetchBootstrap(showToastMsg, options) {
    if (state.isSyncing) return;
    const blocking = Boolean(options && options.blocking);
    if (!navigator.onLine) {
      updateNetworkBanner();
      if (showToastMsg) showToast('目前無網絡連線，顯示本機快取回憶 ✈️');
      return;
    }

    state.isSyncing = true;
    const refreshBtn = $('refresh-btn');
    if (refreshBtn) refreshBtn.classList.add('spinning');

    if (blocking) {
      showLoading('正在同步 Google Sheet 資料…', '正從你的私人 Google Sheet 載入最新回憶與設定');
    } else if (showToastMsg) {
      showToast('正在同步最新回憶…');
    } else if (state.entries.length === 0) {
      $('timeline-list').innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-icon">✨</div>' +
          '<div>正在從你的私人 Google Sheet 載入回憶…</div>' +
        '</div>';
    }
    try {
      // 1. 先補傳設定、推播訂閱／偏好、軟刪、還原等非派心動作，確保 get_bootstrap 讀到最新雲端狀態
      const hasPreBootstrapActs = state.pendingActions.some(function (a) {
        return a.type !== 'toggle_like' && a.type !== 'purge_entry';
      });
      if (hasPreBootstrapActs) {
        await flushPendingActions(null, { onlyNonLike: true });
      }

      const res = await apiPost('get_bootstrap', {});
      if (!res.ok) {
        showToast(res.message || '同步失敗');
        return;
      }
      state.user = res.user;
      state.meta = res.meta || state.meta;

      const serverEntries = res.entries || [];
      const serverTrash = Array.isArray(res.trash) ? res.trash : [];

      // 2. 喺覆蓋畫面之前，核對並補傳任何未完成嘅「派心心」動作（冪等零反轉）
      if (state.pendingActions.some(function (a) { return a.type === 'toggle_like'; })) {
        await flushPendingActions(serverEntries, { skipPurge: true });
      }

      state.entries = serverEntries;
      state.trash = serverTrash;

      // 3. 若同步期間用戶剛操作咗未完成嘅樂觀變更，重新疊加免畫面閃回舊值
      applyOptimisticPendingOverlay();

      // 4. 偵測雲端有冇自己上次中斷留低嘅 PURGING 垃圾桶紀錄（只自動續刪自己發佈的紀錄）
      for (let t = 0; t < state.trash.length; t++) {
        const tEntry = state.trash[t];
        if (tEntry.purging && isMyEntry(tEntry) && !state.pendingActions.some(function (a) { return a.type === 'purge_entry' && a.entryId === tEntry.id; })) {
          await upsertPendingAction({
            type: 'purge_entry',
            entryId: tEntry.id,
            totalPhotos: Array.isArray(tEntry.photos) ? tEntry.photos.length : 0
          });
        }
      }

      persistSession();
      saveSnapshotToCache();
      renderHeader();

      const nextSig = computeDataSignature(state.entries, state.trash, state.meta);
      const timelineEmptyDom = !$('timeline-list') || $('timeline-list').children.length === 0 || !!$('timeline-list').querySelector('.empty-state');
      if (nextSig !== state.lastRenderedDataSig || timelineEmptyDom) {
        state.lastRenderedDataSig = nextSig;
        renderAll();
      } else {
        renderTrashBadge();
        renderOutbox();
        loadVisibleThumbnails();
        if (state.activeTab === 'settings') {
          populateSettingsForm();
          renderNextMilestoneBanner();
        }
      }

      // 靜默刷新推播狀態（首次已預載則保持最新）
      refreshPushUi({ silent: true });
      if (blocking) {
        setTimeout(maybeShowPushWelcomePrompt, 280);
      } else {
        maybeShowPushWelcomePrompt();
      }

      // 若有待續刪嘅垃圾桶任務，非阻斷喺背景自動開跑
      if (state.pendingActions.some(function (a) { return a.type === 'purge_entry'; })) {
        setTimeout(function () { flushPendingActions(null); }, 120);
      }

      if (showToastMsg) showToast('已同步最新內容 ✨');
    } catch (err) {
      if (state.sessionToken) {
        if (isNetworkError(err) && state.entries.length > 0 && !showToastMsg) {
          updateNetworkBanner();
        } else {
          showToast('同步失敗：' + err.message);
        }
      }
    } finally {
      state.isSyncing = false;
      if (refreshBtn) refreshBtn.classList.remove('spinning');
      if (blocking) hideLoading();
    }
  }

  /* ==========================================================================
   * Pull-to-Refresh Gesture (Timeline)
   * ======================================================================== */

  function bindPullToRefresh() {
    const panel = $('panel-timeline');
    const indicator = $('ptr-indicator');
    const textEl = $('ptr-text');
    if (!panel || !indicator || !textEl) return;

    function isAnyModalOpen() {
      return (
        state.isScrollLocked ||
        !$('composer-modal').classList.contains('hidden') ||
        !$('anniv-modal').classList.contains('hidden') ||
        !$('lightbox-modal').classList.contains('hidden') ||
        !$('push-prompt-modal').classList.contains('hidden') ||
        !$('loading-overlay').classList.contains('hidden')
      );
    }

    panel.addEventListener('touchstart', function (e) {
      if (state.activeTab !== 'timeline' || isAnyModalOpen() || state.isSyncing) return;
      if (e.touches.length !== 1 || (window.scrollY || window.pageYOffset || 0) > 2) return;
      state.ptrStartY = e.touches[0].clientY;
      state.ptrPullDist = 0;
      state.ptrActive = true;
    }, { passive: true });

    panel.addEventListener('touchmove', function (e) {
      if (!state.ptrActive || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - state.ptrStartY;
      if (dy <= 0) {
        state.ptrPullDist = 0;
        indicator.style.height = '0px';
        return;
      }
      if ((window.scrollY || window.pageYOffset || 0) > 2) {
        state.ptrActive = false;
        indicator.classList.remove('pulling');
        indicator.style.height = '0px';
        return;
      }
      const dist = Math.min(64, Math.round(dy * 0.45));
      state.ptrPullDist = dist;
      indicator.classList.add('pulling');
      indicator.style.height = dist + 'px';
      textEl.textContent = dist >= 48 ? '↑ 放開即時重新同步' : '↓ 下拉重新同步';
    }, { passive: true });

    async function finishPull() {
      if (!state.ptrActive) return;
      const pulled = state.ptrPullDist;
      state.ptrActive = false;
      state.ptrPullDist = 0;
      indicator.classList.remove('pulling');

      if (pulled >= 48) {
        indicator.style.height = '42px';
        textEl.textContent = '↻ 正在同步最新回憶…';
        try {
          if (state.outbox.length > 0 && navigator.onLine) {
            flushOutbox(false);
          }
          await fetchBootstrap(false);
        } finally {
          indicator.style.height = '0px';
          textEl.textContent = '↓ 下拉重新同步';
        }
      } else {
        indicator.style.height = '0px';
      }
    }

    panel.addEventListener('touchend', finishPull, { passive: true });
    panel.addEventListener('touchcancel', finishPull, { passive: true });
  }

  /* ==========================================================================
   * Header & Bottom Tab Bar Navigation (Directional Slide Transitions)
   * ======================================================================== */

  function renderHeader() {
    const title = state.meta.coupleTitle || cfg.FALLBACK_TITLE || 'Our Log Book';
    document.title = title;
    $('header-couple-title').textContent = title;
    $('login-brand-title').textContent = title;

    const daysPill = $('header-days-pill');
    const days = calcDaysTogether(state.meta.anniversaryDate);
    if (days !== null) {
      daysPill.textContent = days + ' Days';
      daysPill.classList.remove('hidden');
    } else {
      daysPill.classList.add('hidden');
    }

    if (state.user) {
      $('header-user-name').textContent = state.user.name || state.user.email;
      const pill = $('header-user-pill');
      const color = state.user.color || '#E57C98';
      pill.style.borderColor = color;
      pill.style.color = color;
    }

    renderTrashBadge();
  }

  function renderTrashBadge() {
    const badge = $('trash-badge');
    const count = state.trash.length;
    if (count > 0) {
      badge.textContent = count > 99 ? '99+' : String(count);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  function calcDaysTogether(dateStr) {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
    const parts = dateStr.split('-').map(Number);
    const start = new Date(parts[0], parts[1] - 1, parts[2]);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const diff = Math.floor((today - start) / (24 * 60 * 60 * 1000)) + 1;
    return diff > 0 ? diff : null;
  }

  function setActiveTab(tab) {
    const prevIdx = TAB_ORDER.indexOf(state.activeTab);
    const nextIdx = TAB_ORDER.indexOf(tab);
    const changed = state.activeTab !== tab;
    state.activeTab = tab;

    TAB_ORDER.forEach(function (t) {
      const panel = $('panel-' + t);
      $('tab-' + t).classList.toggle('active', t === tab);
      panel.classList.remove('panel-enter-right', 'panel-enter-left');
      panel.classList.toggle('hidden', t !== tab);
    });

    if (changed) {
      const activePanel = $('panel-' + tab);
      if (activePanel && prevIdx !== -1 && nextIdx !== -1) {
        void activePanel.offsetWidth;
        activePanel.classList.add(nextIdx > prevIdx ? 'panel-enter-right' : 'panel-enter-left');
      }
      window.scrollTo(0, 0);
    }

    if (tab === 'timeline' || tab === 'gallery') {
      loadVisibleThumbnails();
      if (tab === 'timeline') {
        requestAnimationFrame(syncMilestoneMarquee);
      }
    } else if (tab === 'trash') {
      renderTrash();
    } else if (tab === 'settings') {
      populateSettingsForm();
      renderCustomAnniversariesList();
      renderNextMilestoneBanner();
      renderOutbox();
      refreshPushUi();
      refreshCacheStats();
    }
  }

  function toggleSearchDrawer() {
    const drawer = $('search-drawer');
    const btn = $('toggle-search-btn');
    const willOpen = !drawer.classList.contains('is-open');
    drawer.classList.toggle('is-open', willOpen);
    drawer.setAttribute('aria-hidden', willOpen ? 'false' : 'true');
    btn.classList.toggle('active', willOpen);
    if (willOpen) {
      setTimeout(function () { $('search-input').focus(); }, 180);
    }
  }

  /* ==========================================================================
   * Timeline & Gallery Rendering
   * ======================================================================== */

  function renderAll() {
    renderTrashBadge();
    renderNextMilestoneBanner();
    renderOutbox();
    renderAuthorFilterPills();
    renderTagChips();
    renderTimeline();
    renderGallery();
    renderTrash();
    if (state.activeTab === 'settings') {
      populateSettingsForm();
      renderCustomAnniversariesList();
      refreshPushUi();
      refreshCacheStats();
    }
  }

  function isMyEntry(entry) {
    if (!entry || !state.user || !state.user.email) return false;
    return String(entry.authorEmail || '').trim().toLowerCase() === String(state.user.email).trim().toLowerCase();
  }

  function formatDateYmdZh(ymd) {
    const s = String(ymd || '').trim();
    const m = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/.exec(s);
    if (!m) return s;
    return m[1] + '年' + m[2].padStart(2, '0') + '月' + m[3].padStart(2, '0') + '日';
  }

  function formatGalleryDateBadge(ymd) {
    const s = String(ymd || '').trim();
    const m = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/.exec(s);
    if (!m) return s;
    return Number(m[2]) + '月' + Number(m[3]) + '日';
  }

  function resolveUserDisplay(email, fallbackName) {
    const lower = String(email || '').toLowerCase();
    const match = (state.meta.users || []).find(function (u) {
      return u.email === lower;
    });
    return {
      name: (match && match.name) || fallbackName || '夥伴',
      color: (match && match.color) || '#E57C98'
    };
  }

  function renderAuthorFilterPills() {
    const container = $('author-filter-pills');
    const users = state.meta.users || [];
    const options = [{ email: 'all', name: '全部' }].concat(users);

    container.innerHTML = options.map(function (opt) {
      const active = state.authorFilter === opt.email ? ' active' : '';
      return '<button type="button" class="author-pill' + active + '" data-author="' + escapeAttr(opt.email) + '">' + escapeHtml(opt.name) + '</button>';
    }).join('');

    container.querySelectorAll('.author-pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.authorFilter = btn.getAttribute('data-author');
        renderAuthorFilterPills();
        renderTimeline();
      });
    });
  }

  function renderTagChips() {
    const container = $('tag-chip-strip');
    const tagSet = new Set();
    state.entries.forEach(function (e) {
      (e.tags || []).forEach(function (t) { tagSet.add(t); });
    });
    const tags = ['all'].concat(Array.from(tagSet));
    container.innerHTML = tags.map(function (t) {
      const active = state.tagFilter === t ? ' active' : '';
      const label = t === 'all' ? '全部標籤' : '#' + t;
      return '<button type="button" class="tag-chip' + active + '" data-tag="' + escapeAttr(t) + '">' + escapeHtml(label) + '</button>';
    }).join('');

    container.querySelectorAll('.tag-chip').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.tagFilter = btn.getAttribute('data-tag');
        renderTagChips();
        renderTimeline();
      });
    });
  }

  function getFilteredEntries() {
    return state.entries.filter(function (e) {
      if (state.authorFilter !== 'all' && e.authorEmail !== state.authorFilter) return false;
      if (state.tagFilter !== 'all' && (e.tags || []).indexOf(state.tagFilter) === -1) return false;
      if (state.searchQuery) {
        const author = resolveUserDisplay(e.authorEmail, e.authorName);
        const hay = [e.title, e.content, e.location, (e.tags || []).join(' '), author.name, e.date, formatDateYmdZh(e.date)].join(' ').toLowerCase();
        if (hay.indexOf(state.searchQuery) === -1) return false;
      }
      return true;
    });
  }

  function renderTimeline() {
    const list = $('timeline-list');
    const filtered = getFilteredEntries();
    $('entry-count-label').textContent = '共 ' + filtered.length + ' 篇回憶';

    if (filtered.length === 0) {
      list.innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-icon">🌸</div>' +
          '<div>' + (state.entries.length === 0 ? '仲未有生活紀錄，按底部中間「＋」寫低第一篇啦！' : '搵唔到符合條件嘅回憶，試下清除搜尋或標籤篩選。') + '</div>' +
        '</div>';
      return;
    }

    const myEmail = state.user ? state.user.email.toLowerCase() : '';
    list.innerHTML = filtered.map(function (entry) {
      const author = resolveUserDisplay(entry.authorEmail, entry.authorName);
      const likedBy = entry.likedBy || [];
      const iLiked = likedBy.indexOf(myEmail) !== -1;
      const canModify = isMyEntry(entry);

      const tagsHtml = (entry.tags || []).map(function (t, i) {
        return '<span class="entry-tag ' + (i % 2 === 0 ? 'rose' : 'lavender') + '">#' + escapeHtml(t) + '</span>';
      }).join('');

      return (
        '<article class="entry-card is-clickable" data-entry-id="' + escapeAttr(entry.id) + '">' +
          '<div class="entry-meta">' +
            '<div class="entry-date-loc">' +
              '<span class="entry-date">' + escapeHtml(formatDateYmdZh(entry.date)) + '</span>' +
              (entry.location ? '<span>·</span><span class="entry-loc">' + escapeHtml(entry.location) + '</span>' : '') +
            '</div>' +
            '<div class="entry-author">' +
              '<span class="user-dot" style="background:' + escapeAttr(author.color) + '"></span>' +
              '<span>' + escapeHtml(author.name) + '</span>' +
              '<span>' + escapeHtml(entry.mood || '🥰') + '</span>' +
            '</div>' +
          '</div>' +
          renderEntryPhotosHtml(entry) +
          (entry.title ? '<h2 class="entry-title">' + escapeHtml(entry.title) + '</h2>' : '') +
          (entry.content ? '<p class="entry-content">' + escapeHtml(entry.content) + '</p>' : '') +
          '<div class="entry-footer">' +
            '<div class="entry-tags">' + tagsHtml + '</div>' +
            '<div class="entry-actions">' +
              '<button type="button" class="entry-action-btn' + (iLiked ? ' liked' : '') + '" data-action="like" data-id="' + escapeAttr(entry.id) + '">' +
                (iLiked ? '❤️' : '🤍') + (likedBy.length > 0 ? '<span>' + likedBy.length + '</span>' : '') +
              '</button>' +
              (canModify
                ? '<button type="button" class="entry-action-btn" data-action="edit" data-id="' + escapeAttr(entry.id) + '">編輯</button>' +
                  '<button type="button" class="entry-action-btn danger" data-action="delete" data-id="' + escapeAttr(entry.id) + '">刪除</button>'
                : '') +
            '</div>' +
          '</div>' +
        '</article>'
      );
    }).join('');

    list.querySelectorAll('.entry-card[data-entry-id]').forEach(function (card) {
      card.addEventListener('click', function () {
        openLightbox(card.getAttribute('data-entry-id'), 0);
      });
    });
    list.querySelectorAll('[data-open-lightbox]').forEach(function (el) {
      el.addEventListener('click', function (e) {
        e.stopPropagation();
        openLightbox(el.getAttribute('data-open-lightbox'), Number(el.getAttribute('data-photo-idx')));
      });
    });
    list.querySelectorAll('[data-action="like"]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        toggleLike(btn.getAttribute('data-id'), btn);
      });
    });
    list.querySelectorAll('[data-action="edit"]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        openComposer(btn.getAttribute('data-id'));
      });
    });
    list.querySelectorAll('[data-action="delete"]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        confirmSoftDeleteEntry(btn.getAttribute('data-id'));
      });
    });

    loadVisibleThumbnails();
  }

  function renderEntryPhotosHtml(entry) {
    const photos = entry.photos || [];
    if (photos.length === 0) return '';

    if (photos.length === 1) {
      const p = photos[0];
      return (
        '<div class="photo-single" data-open-lightbox="' + escapeAttr(entry.id) + '" data-photo-idx="0">' +
          renderPrivateImgTag(p.thumbId, entry.title || '相片') +
        '</div>'
      );
    }

    const shown = photos.slice(0, 6);
    const gridClass = shown.length === 3 || shown.length >= 5 ? 'photo-grid cols-3' : 'photo-grid';
    return (
      '<div class="' + gridClass + '">' +
        shown.map(function (p, idx) {
          const more = idx === 5 && photos.length > 6
            ? '<div class="photo-more-overlay">+' + (photos.length - 6) + '</div>'
            : '';
          return (
            '<div class="photo-tile" data-open-lightbox="' + escapeAttr(entry.id) + '" data-photo-idx="' + idx + '">' +
              renderPrivateImgTag(p.thumbId, '相片 ' + (idx + 1)) +
              more +
            '</div>'
          );
        }).join('') +
      '</div>'
    );
  }

  function renderGallery() {
    const container = $('gallery-container');
    const groups = {};
    let totalPhotos = 0;

    state.entries.forEach(function (entry) {
      const monthKey = (entry.date || '').slice(0, 7) || '未分類';
      (entry.photos || []).forEach(function (photo, idx) {
        totalPhotos++;
        if (!groups[monthKey]) groups[monthKey] = [];
        groups[monthKey].push({ entry: entry, photo: photo, idx: idx });
      });
    });

    $('gallery-count-label').textContent = '共 ' + totalPhotos + ' 張相片';

    if (totalPhotos === 0) {
      state.galleryFlatItems = [];
      container.innerHTML = '<div class="empty-state"><div class="empty-icon">📷</div><div>相簿牆仲未有相片，上傳你哋嘅第一張合照啦！</div></div>';
      return;
    }

    const months = Object.keys(groups).sort(function (a, b) { return b.localeCompare(a); });
    const flatItems = [];

    container.innerHTML = months.map(function (m) {
      const items = groups[m];
      const titleLabel = /^\d{4}-\d{2}$/.test(m) ? m.slice(0, 4) + '年' + Number(m.slice(5, 7)) + '月' : m;
      return (
        '<section class="gallery-section">' +
          '<h3 class="gallery-month-title"><span>' + escapeHtml(titleLabel) + '</span><span class="count-label">' + items.length + ' 張</span></h3>' +
          '<div class="gallery-grid">' +
            items.map(function (item) {
              const flatIdx = flatItems.length;
              flatItems.push({ entry: item.entry, photo: item.photo });
              return (
                '<div class="gallery-item" data-gallery-idx="' + flatIdx + '">' +
                  renderPrivateImgTag(item.photo.thumbId, item.entry.title || '相片') +
                  '<span class="gallery-date-badge">' + escapeHtml(formatGalleryDateBadge(item.entry.date)) + '</span>' +
                '</div>'
              );
            }).join('') +
          '</div>' +
        '</section>'
      );
    }).join('');

    state.galleryFlatItems = flatItems;

    container.querySelectorAll('[data-gallery-idx]').forEach(function (el) {
      el.addEventListener('click', function () {
        openGalleryLightbox(Number(el.getAttribute('data-gallery-idx')));
      });
    });

    loadVisibleThumbnails();
  }

  function renderPrivateImgTag(fileId, alt) {
    const cached = state.photoDataMap[fileId];
    if (cached) {
      return '<img class="photo-img" data-private-id="' + escapeAttr(fileId) + '" src="' + cached + '" alt="' + escapeAttr(alt) + '" />';
    }
    // 重要：不可用 display:none (.hidden)，否則 iOS Safari IntersectionObserver 永遠唔會觸發！
    return (
      '<div class="photo-skeleton" data-skeleton-for="' + escapeAttr(fileId) + '">載入中…</div>' +
      '<img class="photo-img is-loading" data-private-id="' + escapeAttr(fileId) + '" alt="' + escapeAttr(alt) + '" />'
    );
  }

  /* ==========================================================================
   * Trash Panel (#7 — Optimistic Restore & Resumable Leak-Free Purge)
   * ======================================================================== */

  function renderTrash() {
    const list = $('trash-list');
    const count = state.trash.length;
    const ownCount = state.trash.filter(isMyEntry).length;
    $('trash-count-label').textContent = '垃圾桶共 ' + count + ' 篇紀錄';
    $('empty-trash-btn').classList.toggle('hidden', ownCount === 0);

    if (count === 0) {
      list.innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-icon">✨</div>' +
          '<div>垃圾桶目前係空嘅！</div>' +
        '</div>';
      return;
    }

    list.innerHTML = state.trash.map(function (entry) {
      const author = resolveUserDisplay(entry.authorEmail, entry.authorName);
      const canModify = isMyEntry(entry);
      const photoCount = (entry.photos || []).length;
      const pendingPurge = state.pendingActions.find(function (a) {
        return a.type === 'purge_entry' && a.entryId === entry.id;
      });
      const isPurging = Boolean(entry.purging || pendingPurge || state.purgeProgressMap[entry.id]);
      const prog = state.purgeProgressMap[entry.id] || (isPurging ? {
        active: state.isFlushingActions && navigator.onLine,
        totalPhotos: pendingPurge ? Math.max(pendingPurge.totalPhotos || 0, photoCount) : photoCount,
        remainingPhotos: photoCount,
        percent: photoCount > 0 ? 12 : 35,
        label: photoCount > 0
          ? (navigator.onLine ? '剩餘 ' + photoCount + ' 張雲端相待續刪…' : '剩餘 ' + photoCount + ' 張相 · 等待訊號自動續刪')
          : '等待清理 Google Sheet 紀錄…'
      } : null);

      const actionsHtml = canModify
        ? ('<div class="trash-card-actions">' +
            (isPurging
              ? '<button type="button" class="btn-md btn-danger-soft" data-trash-resume-purge="' + escapeAttr(entry.id) + '"' + (prog && prog.active ? ' disabled' : '') + '>↻ 立即續刪</button>'
              : ('<button type="button" class="btn-md btn-secondary" data-trash-restore="' + escapeAttr(entry.id) + '">↩ 還原紀錄</button>' +
                 '<button type="button" class="btn-md btn-danger-soft" data-trash-purge="' + escapeAttr(entry.id) + '">🗑 永久刪除</button>')) +
          '</div>')
        : '<span class="trash-owner-note">🔒 對方刪除的紀錄（僅作者可操作）</span>';

      return (
        '<article class="trash-card' + (isPurging ? ' is-purging' : '') + '" data-trash-id="' + escapeAttr(entry.id) + '">' +
          '<div class="entry-meta" style="margin-bottom:0">' +
            (isPurging
              ? '<span class="purge-badge">' + (prog && prog.active ? '🗑 正在分批清理雲端相片…' : '⏳ 已保留進度，待自動續刪') + '</span>'
              : '<span class="entry-date">' + escapeHtml(formatDateYmdZh(entry.date)) + '</span>') +
            '<span class="entry-author">' +
              '<span class="user-dot" style="background:' + escapeAttr(author.color) + '"></span>' +
              '<span>' + escapeHtml(author.name) + '</span>' +
              (photoCount > 0 ? '<span>· 📷 ' + photoCount + ' 張相</span>' : '') +
            '</span>' +
          '</div>' +
          '<h3 class="trash-card-title">' + escapeHtml(entry.title || '（無標題紀錄）') + '</h3>' +
          (entry.content ? '<p class="trash-card-excerpt">' + escapeHtml(entry.content) + '</p>' : '') +
          actionsHtml +
          (isPurging && prog && canModify
            ? '<div class="card-progress-wrap">' +
                '<div class="card-progress-row">' +
                  '<span class="card-progress-text">' + escapeHtml(prog.label) + '</span>' +
                  '<span class="card-progress-pct">' + Math.round(prog.percent || 0) + '%</span>' +
                '</div>' +
                '<div class="card-progress-track">' +
                  '<div class="card-progress-fill danger' + (prog.active ? ' is-active' : '') + '" style="width:' + Math.max(4, Math.min(100, Math.round(prog.percent || 0))) + '%"></div>' +
                '</div>' +
              '</div>'
            : '') +
        '</article>'
      );
    }).join('');

    list.querySelectorAll('[data-trash-restore]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        restoreFromTrash(btn.getAttribute('data-trash-restore'));
      });
    });
    list.querySelectorAll('[data-trash-purge]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        confirmPermanentDelete(btn.getAttribute('data-trash-purge'));
      });
    });
    list.querySelectorAll('[data-trash-resume-purge]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        resumeTrashPurge(btn.getAttribute('data-trash-resume-purge'));
      });
    });
  }

  async function restoreFromTrash(entryId) {
    const entry = state.trash.find(function (e) { return e.id === entryId; });
    if (!entry) return;
    if (!isMyEntry(entry)) {
      showToast('只能還原自己刪除的回憶');
      return;
    }
    if (entry.purging) {
      showToast('此紀錄正在永久清理雲端相片，無法還原');
      return;
    }

    // 樂觀即時還原至時間軸 + 寫入本機待同步佇列（秒閂 App 或離線重開都會自動完成）
    state.trash = state.trash.filter(function (e) { return e.id !== entryId; });
    if (!state.entries.some(function (e) { return e.id === entry.id; })) {
      state.entries.unshift(entry);
    }
    sortEntriesDesc();
    state.lastRenderedDataSig = '';
    saveSnapshotToCache();
    renderAll();

    await upsertPendingAction({ type: 'restore', entryId: entryId });
    if (!navigator.onLine) {
      showToast('📦 已還原至時間軸，有訊號即自動同步');
      return;
    }
    showToast('已還原至時間軸 ✨');
    flushPendingActions(null);
  }

  async function confirmPermanentDelete(entryId) {
    const entry = state.trash.find(function (e) { return e.id === entryId; });
    if (!entry) return;
    if (!isMyEntry(entry)) {
      showToast('只能永久刪除自己發佈的回憶');
      return;
    }
    const photoCount = entry.photos ? entry.photos.length : 0;
    const msg = photoCount > 0
      ? '⚠️ 確定要永久刪除這篇紀錄嗎？\n\n將會分批把 ' + photoCount + ' 張雲端相片（原圖及縮圖）移入 Google Drive 垃圾桶，全部清理完成後才刪除 Google Sheet 紀錄。\n\n即使中途閂 App 或斷線，下次打開都會自動續刪，絕不留殘餘檔案！'
      : '⚠️ 確定要從 Google Sheet 永久刪除這篇紀錄嗎？此動作無法復原。';

    if (!window.confirm(msg)) return;

    entry.purging = true;
    state.purgeProgressMap[entryId] = {
      active: navigator.onLine,
      totalPhotos: photoCount,
      remainingPhotos: photoCount,
      percent: photoCount > 0 ? 8 : 35,
      label: photoCount > 0
        ? (navigator.onLine ? '準備分批清理 ' + photoCount + ' 張雲端相片…' : '已加入續刪佇列，等待訊號清理 ' + photoCount + ' 張相')
        : (navigator.onLine ? '正在刪除 Google Sheet 紀錄…' : '已加入佇列，等待訊號刪除紀錄')
    };

    await upsertPendingAction({
      type: 'purge_entry',
      entryId: entryId,
      totalPhotos: photoCount
    });
    saveSnapshotToCache();
    renderTrash();

    if (!navigator.onLine) {
      showToast('📦 已加入可續刪佇列，有返訊號即時自動清理 ✈️');
      return;
    }
    showToast('🗑 開始分批安全清理雲端相片…');
    flushPendingActions(null);
  }

  async function resumeTrashPurge(entryId) {
    const entry = state.trash.find(function (e) { return e.id === entryId; });
    if (entry && !isMyEntry(entry)) {
      showToast('只能清理自己發佈的回憶');
      return;
    }
    const photoCount = entry && entry.photos ? entry.photos.length : 0;
    if (!state.pendingActions.some(function (a) { return a.type === 'purge_entry' && a.entryId === entryId; })) {
      await upsertPendingAction({ type: 'purge_entry', entryId: entryId, totalPhotos: photoCount });
    }
    if (!navigator.onLine) {
      showToast('目前無網絡連線，有訊號即自動續刪 ✈️');
      return;
    }
    flushPendingActions(null);
  }

  async function confirmEmptyTrash() {
    const myTrash = state.trash.filter(isMyEntry);
    if (myTrash.length === 0) return;
    if (!window.confirm('⚠️ 確定要清空你自己喺垃圾桶嘅紀錄（共 ' + myTrash.length + ' 篇）嗎？\n\n系統會逐篇分批清理所有雲端相片，每篇清晒先刪除 Google Sheet 紀錄，中途閂 App 重開亦會自動續刪！')) {
      return;
    }

    for (let i = 0; i < myTrash.length; i++) {
      const entry = myTrash[i];
      const photoCount = entry.photos ? entry.photos.length : 0;
      entry.purging = true;
      if (!state.purgeProgressMap[entry.id]) {
        state.purgeProgressMap[entry.id] = {
          active: navigator.onLine,
          totalPhotos: photoCount,
          remainingPhotos: photoCount,
          percent: 6,
          label: photoCount > 0 ? '排隊清理 ' + photoCount + ' 張雲端相片…' : '排隊刪除 Google Sheet 紀錄…'
        };
      }
      await upsertPendingAction({
        type: 'purge_entry',
        entryId: entry.id,
        totalPhotos: photoCount
      });
    }

    saveSnapshotToCache();
    renderTrash();

    if (!navigator.onLine) {
      showToast('📦 已全部加入可續刪佇列，有訊號即時自動清理 ✈️');
      return;
    }
    showToast('🗑 開始逐篇安全清理垃圾桶…');
    flushPendingActions(null);
  }

  /* ==========================================================================
   * Settings Panel (#2 Cache Clear & #8 Optimistic Config Sheet Editor)
   * ======================================================================== */

  function renderPresetColors() {
    document.querySelectorAll('.preset-colors').forEach(function (container) {
      const targetId = container.getAttribute('data-target-color');
      container.innerHTML = PRESET_COLORS.map(function (hex) {
        return '<button type="button" class="preset-color-dot" style="background:' + hex + '" data-hex="' + hex + '" aria-label="選取顏色 ' + hex + '"></button>';
      }).join('');
      container.querySelectorAll('.preset-color-dot').forEach(function (btn) {
        btn.addEventListener('click', function () {
          $(targetId).value = btn.getAttribute('data-hex');
          syncColorSwatches();
        });
      });
    });
  }

  function syncColorSwatches() {
    $('settings-u1-swatch').style.backgroundColor = $('settings-u1-color').value;
    $('settings-u2-swatch').style.backgroundColor = $('settings-u2-color').value;
  }

  function populateSettingsForm() {
    $('settings-title').value = state.meta.coupleTitle || '';
    $('settings-anniversary').value = state.meta.anniversaryDate || '';

    const users = state.meta.users || [];
    const u1 = users[0] || { email: '未設定', name: '我', color: '#E57C98' };
    const u2 = users[1] || { email: '未設定', name: 'BB', color: '#9E88DC' };

    $('settings-u1-email').textContent = u1.email || '未設定';
    $('settings-u1-name').value = u1.name || '';
    $('settings-u1-color').value = /^#[0-9a-fA-F]{6}$/.test(u1.color || '') ? u1.color : '#E57C98';

    $('settings-u2-email').textContent = u2.email || '未設定';
    $('settings-u2-name').value = u2.name || '';
    $('settings-u2-color').value = /^#[0-9a-fA-F]{6}$/.test(u2.color || '') ? u2.color : '#9E88DC';

    syncColorSwatches();

    if (state.user) {
      $('settings-account-desc').textContent = '目前登入：' + state.user.name + '（' + state.user.email + '）';
    }

    const hasPendingCfg = state.pendingActions.some(function (a) { return a.type === 'update_config'; });
    if (hasPendingCfg) {
      setConfigSyncPill(navigator.onLine ? 'syncing' : 'queued', navigator.onLine ? '⏳ 同步中…' : '📦 待連線同步');
    }
  }

  async function saveSettingsConfig() {
    const coupleTitle = $('settings-title').value.trim();
    const user1Name = $('settings-u1-name').value.trim();
    const user1Color = $('settings-u1-color').value.trim();
    const user2Name = $('settings-u2-name').value.trim();
    const user2Color = $('settings-u2-color').value.trim();

    if (!coupleTitle) {
      showToast('請填寫 Log Book 標題');
      return;
    }

    // 在一起日期僅可於 Google Sheet Config 分頁修改，網頁端不送出 anniversaryDate
    const payload = {
      coupleTitle: coupleTitle,
      user1Name: user1Name,
      user1Color: user1Color,
      user2Name: user2Name,
      user2Color: user2Color
    };

    // 方案 B 統一升級：0.01 秒即時更新介面＋落盤本機佇列＋keepalive 背景同步
    applyConfigPayloadToLocalState(payload);
    state.lastRenderedDataSig = '';
    persistSession();
    saveSnapshotToCache();
    renderHeader();
    renderAll();
    renderNextMilestoneBanner();

    await upsertPendingAction({ type: 'update_config', payload: payload });

    if (!navigator.onLine) {
      setConfigSyncPill('queued', '📦 待連線同步');
      showToast('已套用設定並暫存，有返訊號即時寫入 Google Sheet ✈️');
      return;
    }

    setConfigSyncPill('syncing', '⏳ 儲存中…');
    showToast('已更新設定 ✨（背景同步至 Google Sheet）');
    flushPendingActions(null);
  }

  /* ==========================================================================
   * Native PWA Web Push & Next Milestone Countdown (Option B Instant Persist)
   * ======================================================================== */

  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return null;
    try {
      const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
      state.swRegistration = reg;
      return reg;
    } catch (err) {
      return null;
    }
  }

  async function maybeShowPushWelcomePrompt() {
    if (state.hasCheckedPushPrompt) return;
    state.hasCheckedPushPrompt = true;

    if (!state.meta.pushEnabled || !state.meta.vapidPublicKey) return;
    if (isIosDevice() && !isStandalonePwa()) return;
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return;
    if (Notification.permission !== 'default') return;
    try {
      if (localStorage.getItem(PUSH_PROMPT_DISMISSED_KEY) === '1') return;
    } catch (e) {}

    try {
      const reg = state.swRegistration || await registerServiceWorker();
      const existing = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
      if (existing) {
        state.pushSubscription = existing;
        return;
      }
      lockBackgroundScroll();
      openAnimatedModal('push-prompt-modal');
    } catch (e) {}
  }

  function closePushPromptModal() {
    closeAnimatedModal('push-prompt-modal', 220, unlockBackgroundScroll);
  }

  function handlePushPromptEnable() {
    // 必須保持同步呼叫 togglePushSubscription，先符合 iOS Safari 用戶點擊手勢要求
    try { localStorage.setItem(PUSH_PROMPT_DISMISSED_KEY, '1'); } catch (e) {}
    closeAnimatedModal('push-prompt-modal', 180);
    togglePushSubscription();
  }

  function handlePushPromptLater() {
    try { localStorage.setItem(PUSH_PROMPT_DISMISSED_KEY, '1'); } catch (e) {}
    closePushPromptModal();
    showToast('日後隨時可到「設定」開啟通知');
  }

  function isIosDevice() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function isStandalonePwa() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }

  function isMilestoneDayClient(days) {
    if (days >= 100 && days <= 1000 && days % 100 === 0) return true;
    if (days > 1000 && days % 500 === 0) return true;
    return SPECIAL_MILESTONE_DAYS.indexOf(days) !== -1;
  }

  function getTodayUtcMs() {
    const now = new Date();
    return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  }

  function isLeapYearClient(y) {
    return (y % 4 === 0 && y % 100 !== 0) || (y % 400 === 0);
  }

  function formatUtcYmdZh(utcMs) {
    const dt = new Date(utcMs);
    return dt.getUTCFullYear() + '年' + String(dt.getUTCMonth() + 1).padStart(2, '0') + '月' + String(dt.getUTCDate()).padStart(2, '0') + '日';
  }

  function computeCustomAnnivOccurrence(item, todayUtc) {
    if (!item || !item.date || !/^\d{4}-\d{2}-\d{2}$/.test(item.date)) return null;
    const parts = item.date.split('-').map(Number);
    const sy = parts[0];
    const sm = parts[1];
    const sd = parts[2];
    const startUtc = Date.UTC(sy, sm - 1, sd);
    const emoji = item.emoji || '💕';
    const isBirthday = /生日|birthday|bday/i.test(item.title || '');

    if (item.repeat === 'once') {
      const diffDays = Math.round((startUtc - todayUtc) / 86400000);
      if (diffDays < 0) {
        return {
          offset: null,
          isPast: true,
          pastDays: -diffDays,
          elapsedDays: null,
          dateLabel: formatUtcYmdZh(startUtc),
          label: item.title,
          emoji: emoji,
          source: 'custom'
        };
      }
      return {
        offset: diffDays,
        isPast: false,
        pastDays: 0,
        elapsedDays: null,
        dateLabel: formatUtcYmdZh(startUtc),
        label: item.title,
        emoji: emoji,
        source: 'custom'
      };
    }

    // annual：每年週年提醒（支援 2/29 閏年降級 2/28）
    const todayDt = new Date(todayUtc);
    const ty = todayDt.getUTCFullYear();
    const elapsedDays = todayUtc >= startUtc ? (Math.round((todayUtc - startUtc) / 86400000) + 1) : null;

    let candYear = Math.max(ty, sy);
    let candMonth = sm;
    let candDay = (sm === 2 && sd === 29 && !isLeapYearClient(candYear)) ? 28 : sd;
    let candUtc = Date.UTC(candYear, candMonth - 1, candDay);

    if (candUtc < todayUtc) {
      candYear++;
      candDay = (sm === 2 && sd === 29 && !isLeapYearClient(candYear)) ? 28 : sd;
      candUtc = Date.UTC(candYear, candMonth - 1, candDay);
    }

    const offset = Math.round((candUtc - todayUtc) / 86400000);
    const years = candYear - sy;
    const label = (years >= 1 && !isBirthday)
      ? (item.title + ' · 第 ' + years + ' 週年')
      : item.title;

    return {
      offset: offset,
      isPast: false,
      pastDays: 0,
      elapsedDays: elapsedDays,
      dateLabel: formatUtcYmdZh(candUtc),
      label: label,
      emoji: emoji,
      source: 'custom'
    };
  }

  function computeNextMilestone(anniversaryDate, customAnniversaries) {
    const todayUtc = getTodayUtcMs();
    const candidates = [];

    // 1. 主「在一起日期」嘅最近週年／百日／特別大日子
    if (anniversaryDate && /^\d{4}-\d{2}-\d{2}$/.test(anniversaryDate)) {
      const parts = anniversaryDate.split('-').map(Number);
      const startUtc = Date.UTC(parts[0], parts[1] - 1, parts[2]);

      for (let offset = 0; offset <= 400; offset++) {
        const checkUtc = todayUtc + offset * 86400000;
        const diffDays = Math.round((checkUtc - startUtc) / 86400000);
        if (diffDays < 0) continue;

        const dt = new Date(checkUtc);
        const cy = dt.getUTCFullYear();
        const cm = dt.getUTCMonth() + 1;
        const cd = dt.getUTCDate();
        const daysTogether = diffDays + 1;
        const years = cy - parts[0];
        const isLeap = isLeapYearClient(cy);
        const dateLabel = cy + '年' + String(cm).padStart(2, '0') + '月' + String(cd).padStart(2, '0') + '日';

        const isAnniv = years >= 1 && (
          (cm === parts[1] && cd === parts[2]) ||
          (parts[1] === 2 && parts[2] === 29 && !isLeap && cm === 2 && cd === 28)
        );
        if (isAnniv) {
          candidates.push({ offset: offset, dateLabel: dateLabel, label: '在一起第 ' + years + ' 週年紀念日', emoji: '💍', source: 'main' });
          break;
        }
        if (isMilestoneDayClient(daysTogether)) {
          candidates.push({ offset: offset, dateLabel: dateLabel, label: '在一起第 ' + daysTogether + ' 日', emoji: '🎉', source: 'main' });
          break;
        }
      }
    }

    // 2. 所有自訂特別日子（每年週年＋一次性倒數）
    const customs = Array.isArray(customAnniversaries) ? customAnniversaries : (state.meta.customAnniversaries || []);
    customs.forEach(function (item) {
      const occ = computeCustomAnnivOccurrence(item, todayUtc);
      if (occ && !occ.isPast && typeof occ.offset === 'number') {
        candidates.push(occ);
      }
    });

    if (candidates.length === 0) return null;
    candidates.sort(function (a, b) {
      if (a.offset !== b.offset) return a.offset - b.offset;
      return a.source === 'main' ? -1 : 1;
    });
    return candidates[0];
  }

  function formatCountdownBadge(offset) {
    if (offset === 0) return '就是今日！💕';
    if (offset === 1) return '聽日就到！';
    return '仲有 ' + offset + ' 天';
  }

  function renderNextMilestoneBanner() {
    const next = computeNextMilestone(state.meta.anniversaryDate, state.meta.customAnniversaries || []);

    // 1. 設定頁推播卡內嘅倒數橫幅
    const settingsEl = $('settings-next-milestone');
    if (settingsEl) {
      if (!next) {
        settingsEl.classList.add('hidden');
      } else {
        const countdown = formatCountdownBadge(next.offset);
        settingsEl.textContent = next.emoji + ' 下一個大日子：' + next.label + '（' + next.dateLabel + ' · ' + countdown + '）';
        settingsEl.classList.remove('hidden');
      }
    }

    // 2. 時間軸頂部輕巧「下一個特別日子倒數」小橫幅（平時顯示純倒數；解鎖進階工具後點擊直跳管理卡）
    const tlBanner = $('timeline-milestone-banner');
    if (tlBanner) {
      if (!next) {
        tlBanner.classList.add('hidden');
      } else {
        $('tmb-emoji').textContent = next.emoji || '🎉';
        const fullTitle = (next.offset === 0 ? '今日大日子：' : '下一個特別日子：') + next.label;
        const titleEl = $('tmb-title');
        titleEl.setAttribute('data-full-title', fullTitle);
        titleEl.textContent = fullTitle;
        $('tmb-sub').textContent = state.devToolsUnlocked
          ? (next.dateLabel + ' · 點擊管理特別日子與紀念日')
          : (next.dateLabel + (next.offset === 0 ? ' · 記得影張相記低今日 💕' : ' · 即將到來'));
        const pillEl = $('tmb-pill');
        pillEl.textContent = formatCountdownBadge(next.offset);
        pillEl.classList.toggle('is-today', next.offset === 0);
        const chev = tlBanner.querySelector('.tmb-chevron');
        if (chev) chev.classList.toggle('hidden', !state.devToolsUnlocked);
        tlBanner.classList.remove('hidden');
        requestAnimationFrame(syncMilestoneMarquee);
      }
    }
  }

  let marqueeResizeBound = false;
  function syncMilestoneMarquee() {
    if (!marqueeResizeBound) {
      marqueeResizeBound = true;
      window.addEventListener('resize', function () {
        syncMilestoneMarquee();
        syncLightboxDetailUi();
      }, { passive: true });
      window.addEventListener('orientationchange', function () {
        setTimeout(function () {
          syncMilestoneMarquee();
          syncLightboxDetailUi();
        }, 120);
      }, { passive: true });
    }

    const wrap = $('tmb-title-wrap');
    const titleEl = $('tmb-title');
    if (!wrap || !titleEl) return;

    const rawText = titleEl.getAttribute('data-full-title') || titleEl.textContent || '';
    if (!rawText) return;

    // 還原為單份文字先量度真實闊度（避免重覆量度失準）
    wrap.classList.remove('is-marquee');
    wrap.style.removeProperty('--tmb-marquee-shift');
    wrap.style.removeProperty('--tmb-marquee-duration');
    titleEl.textContent = rawText;

    const available = wrap.clientWidth;
    if (available <= 0) return;

    const needed = titleEl.scrollWidth;
    if (needed > available + 2) {
      const escaped = escapeHtml(rawText);
      titleEl.innerHTML =
        '<span class="tmb-marquee-copy">' + escaped + '</span>' +
        '<span class="tmb-marquee-copy" aria-hidden="true">' + escaped + '</span>';
      const firstCopy = titleEl.querySelector('.tmb-marquee-copy');
      const shiftPx = firstCopy ? Math.ceil(firstCopy.getBoundingClientRect().width) : needed + 36;
      const durationSec = Math.max(7.5, Math.min(20, +(shiftPx / 32).toFixed(2)));
      wrap.style.setProperty('--tmb-marquee-shift', shiftPx + 'px');
      wrap.style.setProperty('--tmb-marquee-duration', durationSec + 's');
      wrap.classList.add('is-marquee');
    }
  }

  /* ==========================================================================
   * Custom Special Dates & Anniversaries Management (Unlocked via 5-Tap Version)
   * ======================================================================== */

  function syncDevToolsVisibility() {
    const annivCard = $('custom-anniv-card');
    if (annivCard) {
      annivCard.classList.toggle('hidden', !state.devToolsUnlocked);
    }
  }

  function openCustomAnniversariesSection() {
    if (!state.devToolsUnlocked) {
      const next = computeNextMilestone(state.meta.anniversaryDate, state.meta.customAnniversaries || []);
      if (next) {
        showToast(next.emoji + ' ' + next.label + '（' + next.dateLabel + ' · ' + formatCountdownBadge(next.offset) + '）');
      }
      return;
    }
    setActiveTab('settings');
    setTimeout(function () {
      const card = $('custom-anniv-card');
      if (card && card.scrollIntoView) {
        card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 120);
  }

  function renderAnnivEmojiPicker() {
    const row = $('anniv-emoji-row');
    if (!row) return;
    row.innerHTML = ANNIV_EMOJIS.map(function (em) {
      const active = state.draftAnnivEmoji === em ? ' active' : '';
      return '<button type="button" class="anniv-emoji-btn' + active + '" data-anniv-emoji="' + escapeAttr(em) + '">' + em + '</button>';
    }).join('');
    row.querySelectorAll('[data-anniv-emoji]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.draftAnnivEmoji = btn.getAttribute('data-anniv-emoji') || '💕';
        renderAnnivEmojiPicker();
      });
    });
  }

  function renderCustomAnniversariesList() {
    syncDevToolsVisibility();
    const listEl = $('custom-anniv-list');
    if (!listEl) return;

    const list = Array.isArray(state.meta.customAnniversaries) ? state.meta.customAnniversaries : [];
    const hasPendingAnniv = state.pendingActions.some(function (a) {
      return a.type === 'update_config' && a.payload && a.payload.customAnniversaries !== undefined;
    });
    if (hasPendingAnniv) {
      setAnnivSyncPill(navigator.onLine ? 'syncing' : 'queued', navigator.onLine ? '⏳ 同步中…' : '📦 待連線同步');
    }

    if (list.length === 0) {
      listEl.innerHTML =
        '<div class="anniv-empty-hint">' +
          '仲未有自訂特別日子～<br />可以記低「👀 第一次見面」、「🎂 對方生日」或「✈️ 下次旅行」等，時間軸同手機推播都會自動提你哋！' +
        '</div>';
      return;
    }

    const todayUtc = getTodayUtcMs();
    const enriched = list.map(function (item) {
      return { item: item, occ: computeCustomAnnivOccurrence(item, todayUtc) };
    });

    // 排序：即將到嚟嘅放最前（越近越前），已過去嘅一次性日子放最後
    enriched.sort(function (a, b) {
      const aPast = !a.occ || a.occ.isPast;
      const bPast = !b.occ || b.occ.isPast;
      if (aPast !== bPast) return aPast ? 1 : -1;
      if (!aPast && !bPast) return (a.occ.offset || 0) - (b.occ.offset || 0);
      return (a.occ ? a.occ.pastDays : 0) - (b.occ ? b.occ.pastDays : 0);
    });

    listEl.innerHTML = enriched.map(function (entry) {
      const item = entry.item;
      const occ = entry.occ;
      const isOnce = item.repeat === 'once';
      const isPast = Boolean(occ && occ.isPast);
      const notifyIcon = item.notify === false ? '🔕' : '🔔';

      let countdownText = '';
      if (occ) {
        if (isPast) {
          countdownText = '已過去 ' + occ.pastDays + ' 天';
        } else {
          countdownText = formatCountdownBadge(occ.offset);
          if (!isOnce && occ.elapsedDays) {
            countdownText += ' · 已 ' + occ.elapsedDays + ' 天';
          }
        }
      }

      const dateDisplay = formatDateYmdZh(item.date || '');

      return (
        '<div class="anniv-item-card' + (isPast ? ' is-past' : '') + '">' +
          '<div class="anniv-item-main">' +
            '<div class="anniv-item-emoji">' + escapeHtml(item.emoji || '💕') + '</div>' +
            '<div class="anniv-item-info">' +
              '<div class="anniv-item-title-row">' +
                '<span class="anniv-item-title">' + escapeHtml(item.title) + '</span>' +
                '<span class="anniv-mode-tag' + (isOnce ? ' once' : '') + '">' + (isOnce ? '一次性' : '每年週年') + '</span>' +
                '<span title="' + (item.notify === false ? '已靜音' : '已開啟推播提醒') + '">' + notifyIcon + '</span>' +
              '</div>' +
              '<div class="anniv-item-meta">' + escapeHtml(dateDisplay) +
                (occ && !isPast && occ.label !== item.title ? ' · ' + escapeHtml(occ.label) : '') +
              '</div>' +
              (countdownText ? '<div class="anniv-item-countdown">' + escapeHtml(countdownText) + '</div>' : '') +
            '</div>' +
          '</div>' +
          '<div class="anniv-item-actions">' +
            '<button type="button" class="btn-sm btn-ghost" data-anniv-edit="' + escapeAttr(item.id) + '">編輯</button>' +
            '<button type="button" class="btn-sm btn-danger-soft" data-anniv-del="' + escapeAttr(item.id) + '" aria-label="刪除">✕</button>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    listEl.querySelectorAll('[data-anniv-edit]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        openAnnivModal(btn.getAttribute('data-anniv-edit'));
      });
    });
    listEl.querySelectorAll('[data-anniv-del]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        deleteCustomAnniversary(btn.getAttribute('data-anniv-del'));
      });
    });
  }

  function openAnnivModal(annivId) {
    const list = Array.isArray(state.meta.customAnniversaries) ? state.meta.customAnniversaries : [];
    const existing = annivId ? list.find(function (x) { return x.id === annivId; }) : null;

    state.editingAnnivId = existing ? existing.id : null;
    state.draftAnnivEmoji = existing ? (existing.emoji || '💕') : '💕';

    $('anniv-modal-heading').textContent = existing ? '編輯特別日子' : '新增特別日子';
    $('anniv-title-input').value = existing ? existing.title : '';
    $('anniv-date-input').value = existing ? existing.date : todayIsoDate();
    $('anniv-repeat-select').value = existing && existing.repeat === 'once' ? 'once' : 'annual';
    $('anniv-notify-toggle').checked = existing ? existing.notify !== false : true;

    renderAnnivEmojiPicker();
    lockBackgroundScroll();
    openAnimatedModal('anniv-modal');
  }

  function closeAnnivModal() {
    closeAnimatedModal('anniv-modal', 240, unlockBackgroundScroll);
  }

  async function saveAnnivModal() {
    const title = $('anniv-title-input').value.trim();
    const date = $('anniv-date-input').value.trim();
    const repeat = $('anniv-repeat-select').value === 'once' ? 'once' : 'annual';
    const notify = $('anniv-notify-toggle').checked;
    const emoji = state.draftAnnivEmoji || '💕';

    if (!title) {
      showToast('請輸入特別日子名稱（例如：第一次見面）');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      showToast('請選擇有效日期');
      return;
    }

    const current = Array.isArray(state.meta.customAnniversaries)
      ? state.meta.customAnniversaries.map(function (x) { return Object.assign({}, x); })
      : [];

    if (!state.editingAnnivId && current.length >= 30) {
      showToast('最多可儲存 30 個自訂特別日子');
      return;
    }

    const record = {
      id: state.editingAnnivId || ('ann_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
      title: title.slice(0, 40),
      date: date,
      emoji: emoji,
      repeat: repeat,
      notify: notify
    };

    if (state.editingAnnivId) {
      const idx = current.findIndex(function (x) { return x.id === state.editingAnnivId; });
      if (idx !== -1) current[idx] = record;
      else current.push(record);
    } else {
      current.push(record);
    }

    const wasEdit = Boolean(state.editingAnnivId);
    closeAnnivModal();
    await persistCustomAnniversariesChange(current, wasEdit ? '已更新特別日子 ✨' : '已新增特別日子 🎉');
  }

  async function deleteCustomAnniversary(annivId) {
    const current = Array.isArray(state.meta.customAnniversaries) ? state.meta.customAnniversaries : [];
    const target = current.find(function (x) { return x.id === annivId; });
    if (!target) return;
    if (!window.confirm('確定要刪除「' + target.title + '」嗎？')) return;

    const nextList = current.filter(function (x) { return x.id !== annivId; });
    await persistCustomAnniversariesChange(nextList, '已刪除特別日子');
  }

  async function persistCustomAnniversariesChange(nextList, toastMsg) {
    const payload = { customAnniversaries: nextList };
    applyConfigPayloadToLocalState(payload);
    state.lastRenderedDataSig = '';
    persistSession();
    saveSnapshotToCache();
    renderCustomAnniversariesList();
    renderNextMilestoneBanner();

    await upsertPendingAction({ type: 'update_config', payload: payload });

    if (!navigator.onLine) {
      setAnnivSyncPill('queued', '📦 待連線同步');
      showToast('已暫存特別日子，有返訊號即時寫入 Google Sheet ✈️');
      return;
    }

    setAnnivSyncPill('syncing', '⏳ 儲存中…');
    showToast(toastMsg || '已儲存特別日子 ✨');
    flushPendingActions(null, { onlyNonLike: true });
  }

  function applyPushPrefsToUi(prefs) {
    if (!prefs) return;
    $('push-pref-entry').checked = Boolean(prefs.notifyNewEntry);
    $('push-pref-like').checked = Boolean(prefs.notifyLike);
    $('push-pref-anniv').checked = Boolean(prefs.notifyAnniversary);
    $('push-pref-discreet').checked = Boolean(prefs.discreetPreview);
  }

  function savePushStatusCache(data) {
    if (!window.PhotoCache || !window.PhotoCache.setKv) return;
    try {
      window.PhotoCache.setKv(PUSH_STATUS_CACHE_KV_KEY, Object.assign({ updatedAt: Date.now() }, data || {}));
    } catch (e) {}
  }

  function renderPushCardUi(isOn, deviceCount, subtitleOverride) {
    const statusEl = $('push-status-text');
    const prefsGroup = $('push-prefs-group');
    const toggleBtn = $('push-toggle-btn');
    const testBtn = $('push-test-btn');
    if (!statusEl || !prefsGroup || !toggleBtn || !testBtn) return;

    toggleBtn.disabled = false;
    if (isOn) {
      statusEl.textContent = subtitleOverride || ('✅ 本裝置已開啟原生手機通知（帳號共 ' + Math.max(1, deviceCount || 1) + ' 部裝置接收中）。');
      prefsGroup.classList.remove('hidden');
      testBtn.classList.toggle('hidden', !state.devToolsUnlocked);
      toggleBtn.className = 'btn-lg btn-danger-outline';
      toggleBtn.textContent = '關閉本裝置手機通知';
    } else {
      statusEl.textContent = subtitleOverride || '尚未於本裝置開啟通知。開啟後，對方寫新回憶、派心心或紀念日當日／提前 7 日 & 1 日都會直接彈系統通知！';
      prefsGroup.classList.add('hidden');
      testBtn.classList.add('hidden');
      toggleBtn.className = 'btn-lg btn-primary';
      toggleBtn.textContent = '🔔 開啟本裝置手機通知';
    }
  }

  async function refreshPushUi(options) {
    const opts = options || {};
    const statusEl = $('push-status-text');
    const prefsGroup = $('push-prefs-group');
    const toggleBtn = $('push-toggle-btn');
    const testBtn = $('push-test-btn');

    renderNextMilestoneBanner();

    if (isIosDevice() && !isStandalonePwa()) {
      statusEl.textContent = '💡 iPhone 用戶請先由主畫面嘅粉彩心心 Log Book 圖示打開，先可以開啟原生手機推播通知！';
      prefsGroup.classList.add('hidden');
      testBtn.classList.add('hidden');
      toggleBtn.disabled = true;
      toggleBtn.className = 'btn-lg btn-secondary';
      toggleBtn.textContent = '請由主畫面圖示打開以啟用通知';
      return;
    }

    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      statusEl.textContent = '此瀏覽器目前不支援原生網頁推播（iPhone 需 iOS 16.4 以上並從主畫面開啟）。';
      prefsGroup.classList.add('hidden');
      testBtn.classList.add('hidden');
      toggleBtn.disabled = true;
      toggleBtn.className = 'btn-lg btn-secondary';
      toggleBtn.textContent = '此瀏覽器不支援推播';
      return;
    }

    if (!state.meta.pushEnabled || !state.meta.vapidPublicKey) {
      if (!opts.silent) {
        statusEl.textContent = '⚙️ 後端尚未填好 Cloudflare Worker 推播設定，請依照 PUSH_SETUP_GUIDE.md 完成後按右上角 ↻ 同步。';
        prefsGroup.classList.add('hidden');
        testBtn.classList.add('hidden');
        toggleBtn.disabled = true;
        toggleBtn.className = 'btn-lg btn-secondary';
        toggleBtn.textContent = '等待完成推播後端設定';
      }
      return;
    }

    if (state.isRefreshingPush && opts.silent) return;
    state.isRefreshingPush = true;

    try {
      const reg = state.swRegistration || await registerServiceWorker();
      const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
      state.pushSubscription = sub;

      if (Notification.permission === 'denied') {
        state.pushServerSubscribed = false;
        statusEl.textContent = '⛔ 你曾拒絕此網站的通知權限，請到手機「設定 → 通知 → Log Book」重新開啟。';
        prefsGroup.classList.add('hidden');
        testBtn.classList.add('hidden');
        toggleBtn.className = 'btn-lg btn-secondary';
        toggleBtn.textContent = '請於手機系統設定開啟通知權限';
        toggleBtn.disabled = true;
        return;
      }

      // 1. 0 毫秒即時套用本機快取嘅通知狀態與偏好（一入設定頁即睇到，唔使等網路）
      if (window.PhotoCache && window.PhotoCache.getKv) {
        const [cachedStatus, cachedPref] = await Promise.all([
          window.PhotoCache.getKv(PUSH_STATUS_CACHE_KV_KEY),
          window.PhotoCache.getKv(PUSH_PREFS_CACHE_KV_KEY)
        ]);
        if (cachedPref && sub && cachedPref.endpoint === sub.endpoint && cachedPref.prefs) {
          applyPushPrefsToUi(cachedPref.prefs);
        } else if (cachedStatus && cachedStatus.prefs) {
          applyPushPrefsToUi(cachedStatus.prefs);
        }
        if (cachedStatus && typeof cachedStatus.subscribedThisDevice === 'boolean') {
          const cachedOn = Boolean(sub && cachedStatus.subscribedThisDevice && (!cachedStatus.endpoint || cachedStatus.endpoint === sub.endpoint));
          if (state.pushServerSubscribed === null) {
            state.pushServerSubscribed = cachedOn;
            state.pushDeviceCount = cachedStatus.deviceCount || (cachedOn ? 1 : 0);
          }
          renderPushCardUi(Boolean(sub && state.pushServerSubscribed), state.pushDeviceCount);
        }
      }

      // 2. 檢查待同步佇列（push_unsub / push_sub / push_prefs），以本機最新意圖為準
      const pendingUnsub = state.pendingActions.find(function (a) {
        return a.type === 'push_unsub' && (!sub || a.endpoint === sub.endpoint);
      });
      const pendingSub = sub ? state.pendingActions.find(function (a) {
        return a.type === 'push_sub' && a.endpoint === sub.endpoint;
      }) : null;
      const pendingPrefAct = sub ? state.pendingActions.find(function (a) {
        return a.type === 'push_prefs' && a.endpoint === sub.endpoint;
      }) : null;

      if (pendingPrefAct) {
        applyPushPrefsToUi(pendingPrefAct.prefs);
      }

      if (opts.cacheOnly) {
        return;
      }

      if (pendingUnsub) {
        // 若上次關閉通知未完全清走本機訂閱，先完成本機退訂並顯示已關閉
        if (sub) {
          try { await sub.unsubscribe(); } catch (e) {}
          state.pushSubscription = null;
        }
        state.pushServerSubscribed = false;
        renderPushCardUi(false, 0);
        if (navigator.onLine) {
          setPushSyncPill('syncing', '⏳ 補傳關閉中…');
          await flushPendingActions(null, { onlyNonLike: true });
        } else {
          setPushSyncPill('queued', '📦 待連線同步');
        }
        return;
      }

      if (pendingSub) {
        state.pushServerSubscribed = true;
        if (pendingSub.prefs) applyPushPrefsToUi(pendingSub.prefs);
        renderPushCardUi(true, Math.max(1, state.pushDeviceCount || 1));
        if (navigator.onLine) {
          setPushSyncPill('syncing', '⏳ 補傳開啟中…');
          await flushPendingActions(null, { onlyNonLike: true });
        } else {
          setPushSyncPill('queued', '📦 待連線同步');
        }
        return;
      }

      if (pendingPrefAct) {
        if (navigator.onLine) {
          setPushSyncPill('syncing', '⏳ 補傳設定中…');
          await flushPendingActions(null, { onlyNonLike: true });
        } else {
          setPushSyncPill('queued', '📦 待連線同步');
        }
      }

      if (!navigator.onLine) {
        const offlineOn = Boolean(sub && state.pushServerSubscribed !== false);
        renderPushCardUi(
          offlineOn,
          state.pushDeviceCount || 1,
          offlineOn
            ? '✅ 本裝置已開啟原生手機通知（離線顯示本機設定）。'
            : '✈️ 目前無訊號，連上網後即可設定手機通知。'
        );
        return;
      }

      // 關鍵防競態：查詢雲端狀態前，必須先等晒所有進行中嘅寫入佇列真正完成，
      // 並記錄版本號 pushPrefsEpoch，防止遲到嘅舊回覆倒蓋最新開關！
      if (state.flushActionsPromise) {
        try { await state.flushActionsPromise; } catch (e) {}
      }
      if (sub && state.pendingActions.some(function (a) { return a.type === 'push_prefs' && a.endpoint === sub.endpoint; })) {
        await flushPendingActions(null, { onlyNonLike: true });
      }

      const reqEpoch = state.pushPrefsEpoch;
      const res = await apiPost('get_push_status', { endpoint: sub ? sub.endpoint : '' });
      const stillPendingPref = sub && state.pendingActions.some(function (a) {
        return a.type === 'push_prefs' && a.endpoint === sub.endpoint;
      });
      const isFreshRead = reqEpoch === state.pushPrefsEpoch && !stillPendingPref && !state.isFlushingActions;

      if (res.ok && res.prefs && isFreshRead) {
        applyPushPrefsToUi(res.prefs);
        if (sub && window.PhotoCache && window.PhotoCache.setKv) {
          window.PhotoCache.setKv(PUSH_PREFS_CACHE_KV_KEY, {
            endpoint: sub.endpoint,
            prefs: res.prefs,
            updatedAt: Date.now()
          });
        }
      }

      const serverOn = Boolean(sub && res.ok && res.subscribedThisDevice);
      if (reqEpoch === state.pushPrefsEpoch) {
        state.pushServerSubscribed = serverOn;
        state.pushDeviceCount = (res.ok && res.deviceCount) ? res.deviceCount : (serverOn ? 1 : 0);
        state.pushStatusLoaded = true;

        savePushStatusCache({
          endpoint: serverOn && sub ? sub.endpoint : '',
          subscribedThisDevice: serverOn,
          deviceCount: state.pushDeviceCount,
          prefs: (res.ok && res.prefs && isFreshRead) ? res.prefs : readPushPrefsFromUi()
        });

        renderPushCardUi(serverOn, state.pushDeviceCount);
      }
    } catch (err) {
      if (!opts.silent && !state.pushStatusLoaded) {
        statusEl.textContent = '無法讀取推播狀態：' + err.message;
      }
    } finally {
      state.isRefreshingPush = false;
    }
  }

  function handleVersionPillTap() {
    state.versionTapCount++;
    clearTimeout(state.versionTapTimer);
    state.versionTapTimer = setTimeout(function () {
      state.versionTapCount = 0;
    }, 2000);

    if (state.versionTapCount >= 5) {
      state.versionTapCount = 0;
      clearTimeout(state.versionTapTimer);
      state.devToolsUnlocked = !state.devToolsUnlocked;
      syncDevToolsVisibility();
      renderCustomAnniversariesList();
      renderNextMilestoneBanner();
      refreshPushUi();
      showToast(state.devToolsUnlocked
        ? '🛠️ 已解鎖進階工具（特別日子管理＆測試通知，重開 App 會自動隱藏）'
        : '已隱藏特別日子管理與測試通知');
      if (state.devToolsUnlocked) {
        setTimeout(function () {
          const card = $('custom-anniv-card');
          if (card && card.scrollIntoView) {
            card.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        }, 120);
      }
    }
  }

  function readPushPrefsFromUi() {
    return {
      notifyNewEntry: $('push-pref-entry').checked,
      notifyLike: $('push-pref-like').checked,
      notifyAnniversary: $('push-pref-anniv').checked,
      discreetPreview: $('push-pref-discreet').checked
    };
  }

  async function togglePushSubscription() {
    // 重要修復：必須同時以「本機訂閱 + 伺服器實際已訂閱」判斷目前開關狀態，
    // 徹底杜絕上次關閉時秒閂 App 遺留幽靈本機訂閱、導致撳「開啟」誤彈「關閉」嘅 Bug！
    const isEffectivelyOn = Boolean(state.pushSubscription && state.pushServerSubscribed === true);

    if (isEffectivelyOn) {
      state.pushPrefsEpoch++;
      const subToClose = state.pushSubscription;
      const endpoint = subToClose.endpoint;

      // 1. 先落盤待同步退訂任務 + 更新本機快取（即使下一秒即閂 App 都會同步完成）
      clearPushPrefsSyncBackup(endpoint);
      await upsertPendingAction({ type: 'push_unsub', endpoint: endpoint });
      savePushStatusCache({
        endpoint: '',
        subscribedThisDevice: false,
        deviceCount: Math.max(0, (state.pushDeviceCount || 1) - 1),
        prefs: readPushPrefsFromUi()
      });

      // 2. 先解除本機推播訂閱（約 10ms，確保絕唔留幽靈訂閱）
      try {
        await subToClose.unsubscribe();
      } catch (e) {}
      state.pushSubscription = null;
      state.pushServerSubscribed = false;
      state.pushDeviceCount = Math.max(0, (state.pushDeviceCount || 1) - 1);
      renderPushCardUi(false, state.pushDeviceCount);

      // 3. 用 keepalive 背景通知 Google Sheet 移除訂閱
      if (!navigator.onLine) {
        setPushSyncPill('queued', '📦 待連線同步');
        showToast('已關閉本裝置通知（有訊號即同步雲端）');
        return;
      }
      setPushSyncPill('syncing', '⏳ 關閉同步中…');
      showToast('已關閉本裝置手機通知');
      flushPendingActions(null, { onlyNonLike: true });
      return;
    }

    // 開啟訂閱：先請求系統通知權限（保持喺點擊事件同步觸發以符合 iOS Safari 規定）
    showLoading('正在開啟手機通知…', '請在系統彈窗按「允許」');
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        hideLoading();
        await refreshPushUi();
        showToast('未獲授權開啟通知');
        return;
      }

      const reg = state.swRegistration || await registerServiceWorker();
      if (!reg || !reg.pushManager) {
        throw new Error('Service Worker 尚未就緒，請重新整理後再試');
      }

      // 若本機殘留舊幽靈訂閱且格式有效，直接重用並重新寫入 Google Sheet；否則重新訂閱
      let sub = await reg.pushManager.getSubscription();
      const subJson = sub ? sub.toJSON() : null;
      if (!sub || !subJson || !subJson.endpoint || !subJson.keys || !subJson.keys.p256dh || !subJson.keys.auth) {
        if (sub) {
          try { await sub.unsubscribe(); } catch (e) {}
        }
        const appServerKey = urlBase64ToUint8Array(state.meta.vapidPublicKey);
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: appServerKey
        });
      }

      state.pushPrefsEpoch++;
      state.pushSubscription = sub;
      state.pushServerSubscribed = true;
      state.pushDeviceCount = Math.max(1, state.pushDeviceCount || 1);

      const prefs = readPushPrefsFromUi();
      const deviceLabel = isIosDevice() ? 'iPhone / iPad' : (/Android/i.test(navigator.userAgent) ? 'Android 手機' : '電腦瀏覽器');

      // Write-Ahead：先落盤訂閱佇列與本機快取，再背景 keepalive 寫入 Google Sheet
      if (window.PhotoCache && window.PhotoCache.setKv) {
        await window.PhotoCache.setKv(PUSH_PREFS_CACHE_KV_KEY, {
          endpoint: sub.endpoint,
          prefs: prefs,
          updatedAt: Date.now()
        });
      }
      savePushStatusCache({
        endpoint: sub.endpoint,
        subscribedThisDevice: true,
        deviceCount: state.pushDeviceCount,
        prefs: prefs
      });
      await upsertPendingAction({
        type: 'push_sub',
        endpoint: sub.endpoint,
        subscription: sub.toJSON(),
        deviceLabel: deviceLabel,
        prefs: prefs
      });

      hideLoading();
      renderPushCardUi(true, state.pushDeviceCount);

      if (!navigator.onLine) {
        setPushSyncPill('queued', '📦 待連線同步');
        showToast('已開啟本機通知，有返訊號即時同步雲端 ✈️');
        return;
      }

      setPushSyncPill('syncing', '⏳ 開啟同步中…');
      showToast('已成功開啟本裝置手機通知 🔔');
      await flushPendingActions(null, { onlyNonLike: true });
      refreshPushUi({ silent: true });
    } catch (err) {
      hideLoading();
      showToast('開啟通知失敗：' + err.message);
    }
  }

  async function savePushPreferences() {
    if (!state.pushSubscription) return;
    state.pushPrefsEpoch++;
    const endpoint = state.pushSubscription.endpoint;
    const prefs = readPushPrefsFromUi();

    // 0.05ms 同步落盤 localStorage 備份：就算撳完下一毫秒即滑走殺 App 亦 100% 留得住最新開關！
    writePushPrefsSyncBackup(endpoint, prefs);

    // 方案 B：即時寫入本機快取 + 待同步佇列（即閂 App 再開亦絕不打回原形）
    if (window.PhotoCache && window.PhotoCache.setKv) {
      await window.PhotoCache.setKv(PUSH_PREFS_CACHE_KV_KEY, {
        endpoint: endpoint,
        prefs: prefs,
        updatedAt: Date.now()
      });
    }
    savePushStatusCache({
      endpoint: endpoint,
      subscribedThisDevice: state.pushServerSubscribed !== false,
      deviceCount: Math.max(1, state.pushDeviceCount || 1),
      prefs: prefs
    });
    await upsertPendingAction({
      type: 'push_prefs',
      endpoint: endpoint,
      prefs: prefs
    });

    if (!navigator.onLine) {
      setPushSyncPill('queued', '📦 待連線同步');
      showToast('已暫存通知設定，有返訊號即時自動同步 ✈️');
      return;
    }

    setPushSyncPill('syncing', '⏳ 儲存中…');
    // 輕微合併 280ms 內連續撥動嘅多個開關，減少多餘請求（若中途閂 App，pagehide 會即時送出唔等 280ms）
    clearTimeout(state.pushPrefsSyncTimer);
    state.pushPrefsSyncTimer = setTimeout(function () {
      state.pushPrefsSyncTimer = null;
      flushPendingActions(null, { onlyNonLike: true });
    }, 280);
  }

  async function sendTestPushNotification() {
    showLoading('正在發送測試通知…', '幾秒內你的手機就會彈出通知');
    try {
      const endpoint = state.pushSubscription ? state.pushSubscription.endpoint : '';
      const res = await apiPost('send_test_push', { endpoint: endpoint });
      hideLoading();
      if (!res.ok) {
        showToast(res.message || '測試通知發送失敗');
        return;
      }
      showToast('已送出測試通知，請留意手機頂部 🔔');
    } catch (err) {
      hideLoading();
      showToast('發送失敗：' + err.message);
    }
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = window.atob(base64);
    const output = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      output[i] = raw.charCodeAt(i);
    }
    return output;
  }

  async function refreshCacheStats() {
    const el = $('settings-cache-desc');
    if (!window.PhotoCache || !window.PhotoCache.getCount) {
      el.textContent = '目前瀏覽器不支援本機快取統計。';
      return;
    }
    const count = await window.PhotoCache.getCount();
    el.textContent = '目前手機本機已快取 ' + count + ' 個私密相片檔（縮圖／原圖），清除後不影響雲端原圖，亦不會清除未發送的離線回憶或登出。';
  }

  async function clearLocalPhotoCache() {
    if (!window.confirm('確定要清除手機本機的相片快取嗎？（雲端相片及未發送的離線回憶不會受影響，之後瀏覽會自動重新從 Drive 載入）')) {
      return;
    }
    showLoading('正在清除相片快取…', '清空本機相片快取中');
    try {
      state.photoDataMap = {};
      state.inFlightIds.clear();
      if (window.PhotoCache) {
        if (window.PhotoCache.clearPhotosOnly) {
          await window.PhotoCache.clearPhotosOnly();
        } else {
          await window.PhotoCache.clearAll();
        }
      }
      await refreshCacheStats();
      renderTimeline();
      renderGallery();
      hideLoading();
      showToast('已清除所有本機相片快取 🧹');
    } catch (err) {
      hideLoading();
      showToast('清除失敗：' + err.message);
    }
  }

  /* ==========================================================================
   * Cloud Drive Orphan Photo Scanner & Batch Cleaner (v3.2.1)
   * ======================================================================== */

  function collectLocalOutboxDriveIds() {
    const ids = [];
    (state.outbox || []).forEach(function (item) {
      (item.uploadedPhotos || []).forEach(function (p) {
        if (!p) return;
        if (p.fullId) ids.push(p.fullId);
        if (p.thumbId) ids.push(p.thumbId);
      });
    });
    return ids;
  }

  function setOrphanProgressUi(visible, text, percent, active) {
    const wrap = $('orphan-progress-wrap');
    const textEl = $('orphan-progress-text');
    const pctEl = $('orphan-progress-pct');
    const fillEl = $('orphan-progress-fill');
    if (!wrap) return;
    wrap.classList.toggle('hidden', !visible);
    if (!visible) return;
    if (textEl) textEl.textContent = text || '';
    if (pctEl) pctEl.textContent = Math.round(percent || 0) + '%';
    if (fillEl) {
      fillEl.style.width = Math.max(4, Math.min(100, Math.round(percent || 0))) + '%';
      fillEl.classList.toggle('is-active', Boolean(active));
    }
  }

  async function scanOrphanDrivePhotos() {
    if (state.isCleaningOrphans) return;
    if (!navigator.onLine) {
      showToast('目前無網絡連線，連上網後再掃描雲端相片 ✈️');
      return;
    }

    const scanBtn = $('scan-orphan-drive-btn');
    const cleanBtn = $('clean-orphan-drive-btn');
    const descEl = $('settings-orphan-desc');

    scanBtn.disabled = true;
    scanBtn.textContent = '🔍 正在比對 Google Drive 與 Sheet…';
    cleanBtn.classList.add('hidden');
    setOrphanProgressUi(false);

    try {
      const protectedIds = collectLocalOutboxDriveIds();
      const res = await apiPost('scan_orphan_photos', {
        graceMinutes: 2,
        protectedFileIds: protectedIds
      });

      if (!res.ok) {
        if (res.error === 'UNKNOWN_ACTION') {
          descEl.textContent = '⚙️ 需要先喺 Google Apps Script 貼上並部署新版 Code.gs（v3.2.1）先可以使用雲端孤兒相片掃描清理。';
          showToast('請先部署新版 Code.gs (v3.2.1)');
          return;
        }
        throw new Error(res.message || '掃描失敗');
      }

      state.orphanScanResult = res;
      const total = Number(res.totalOrphans || 0);
      const mbStr = res.totalBytes ? (res.totalBytes / (1024 * 1024)).toFixed(2) + ' MB' : '0 MB';
      const recentNote = res.skippedRecentCount > 0
        ? '（已自動保護 ' + res.skippedRecentCount + ' 個最近 2 分鐘內新上傳嘅檔案）'
        : '';

      if (total === 0) {
        descEl.textContent = '✅ 掃描完成！Google Drive 專屬相簿與縮圖資料夾入面完全冇殘留孤兒檔案。' + recentNote;
        cleanBtn.classList.add('hidden');
        showToast('雲端好乾淨，0 個孤兒檔案 ✨');
      } else {
        descEl.textContent =
          '🔍 搵到 ' + total + ' 個無被任何回憶或垃圾桶引用嘅雲端孤兒檔（原圖 ' + (res.mainCount || 0) +
          ' 個 ＋ 縮圖 ' + (res.thumbCount || 0) + ' 個，共約 ' + mbStr + '）。' + recentNote;
        cleanBtn.textContent = '🗑 立即清理這 ' + total + ' 個雲端孤兒檔';
        cleanBtn.disabled = false;
        cleanBtn.classList.remove('hidden');
        showToast('搵到 ' + total + ' 個雲端殘留孤兒檔，可一鍵清理');
      }
    } catch (err) {
      showToast('掃描失敗：' + err.message);
    } finally {
      scanBtn.disabled = false;
      scanBtn.textContent = '🔍 掃描雲端孤兒相片';
    }
  }

  async function cleanOrphanDrivePhotos() {
    const scan = state.orphanScanResult;
    if (state.isCleaningOrphans || !scan || !Array.isArray(scan.orphanIds) || scan.orphanIds.length === 0) {
      return;
    }
    if (!navigator.onLine) {
      showToast('目前無網絡連線，連上網後再清理 ✈️');
      return;
    }

    const total = scan.orphanIds.length;
    if (!window.confirm('確定要將這 ' + total + ' 個無被任何回憶引用的雲端孤兒檔移入 Google Drive 垃圾桶嗎？\n\n（所有現有回憶及垃圾桶內嘅相片都受白名單絕對保護，絕不會受影響。）')) {
      return;
    }

    const scanBtn = $('scan-orphan-drive-btn');
    const cleanBtn = $('clean-orphan-drive-btn');
    const descEl = $('settings-orphan-desc');

    state.isCleaningOrphans = true;
    scanBtn.disabled = true;
    cleanBtn.disabled = true;

    const queue = scan.orphanIds.slice();
    let processed = 0;
    let totalRemoved = 0;

    setOrphanProgressUi(true, '準備分批清理 0 / ' + total + ' 個雲端孤兒檔…', 8, true);

    try {
      while (queue.length > 0) {
        const batch = queue.splice(0, 8);
        const res = await apiPost('cleanup_orphan_photos_step', { fileIds: batch });
        if (!res.ok) {
          throw new Error(res.message || '清理中途出錯');
        }
        totalRemoved += Number(res.removedFiles || 0);
        processed += batch.length;
        const pct = Math.min(100, Math.round((processed / total) * 100));
        setOrphanProgressUi(true, '正在清理雲端孤兒檔 ' + processed + ' / ' + total + '…', pct, processed < total);
      }

      state.orphanScanResult = null;
      cleanBtn.classList.add('hidden');
      setOrphanProgressUi(true, '✅ 已完成清理 ' + totalRemoved + ' 個孤兒檔！', 100, false);
      descEl.textContent = '✨ 已成功將 ' + totalRemoved + ' 個雲端孤兒檔移入 Google Drive 垃圾桶（Drive 亦會於 30 日後自動永久清空）。系統每日朝早 09:00 亦會自動巡檢清理超過 24 小時嘅孤兒檔。';
      showToast('✨ 已清理 ' + totalRemoved + ' 個雲端孤兒檔！');
    } catch (err) {
      // 保留未清理清單，方便一撳即續清
      state.orphanScanResult = Object.assign({}, scan, { orphanIds: queue, totalOrphans: queue.length });
      cleanBtn.disabled = false;
      cleanBtn.textContent = '↻ 繼續清理剩餘 ' + queue.length + ' 個孤兒檔';
      setOrphanProgressUi(true, '已清理 ' + processed + ' / ' + total + '，可隨時續清', Math.round((processed / total) * 100), false);
      showToast('清理中斷：' + err.message);
    } finally {
      state.isCleaningOrphans = false;
      scanBtn.disabled = false;
    }
  }

  /* ==========================================================================
   * Optimized Mode 2: Lazy Private Thumbnail Loader (IntersectionObserver)
   * ======================================================================== */

  function ensureThumbObserver() {
    if (state.thumbObserver || !('IntersectionObserver' in window)) {
      return state.thumbObserver;
    }
    state.thumbObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        const img = entry.target;
        state.thumbObserver.unobserve(img);
        const id = img.getAttribute('data-private-id');
        if (id) {
          queueThumbnailFetch(id);
        }
      });
    }, { rootMargin: '360px 0px' });
    return state.thumbObserver;
  }

  /**
   * 縮圖秒開載入器（v3.2.0）：
   * 1. 已喺記憶體嘅縮圖 0ms 貼圖；
   * 2. 頁面前 24 張縮圖即時並行秒讀本機 IndexedDB（唔使等 IntersectionObserver 或 Google 同步，重開 App <0.05s 出圖）；
   * 3. 本機未快取或更下面嘅縮圖先交由可見布局嘅 IntersectionObserver 懶載入。
   */
  function loadVisibleThumbnails() {
    const scope = state.activeTab === 'gallery'
      ? $('panel-gallery')
      : (state.activeTab === 'timeline' ? $('panel-timeline') : document);
    const imgs = Array.from((scope || document).querySelectorAll('img[data-private-id]'));
    const observer = ensureThumbObserver();

    const missingImgs = [];
    const seenFastIds = new Set();

    imgs.forEach(function (img) {
      const id = img.getAttribute('data-private-id');
      if (!id) return;
      if (state.photoDataMap[id]) {
        applyPhotoToDom(id, state.photoDataMap[id], false);
      } else {
        missingImgs.push({ img: img, id: id });
      }
    });

    if (missingImgs.length === 0) return;

    // 並行從 IndexedDB 秒讀首批縮圖（完全非阻斷，避免重開 App 等 Google Sheet）
    const fastBatch = [];
    for (let i = 0; i < missingImgs.length; i++) {
      const item = missingImgs[i];
      if (fastBatch.length < 24 && !seenFastIds.has(item.id)) {
        seenFastIds.add(item.id);
        fastBatch.push(item);
      } else if (observer) {
        observer.observe(item.img);
      } else {
        queueThumbnailFetch(item.id);
      }
    }

    if (fastBatch.length > 0 && window.PhotoCache && window.PhotoCache.get) {
      Promise.all(fastBatch.map(function (item) {
        return window.PhotoCache.get(item.id).then(function (cached) {
          if (cached) {
            state.photoDataMap[item.id] = cached;
            applyPhotoToDom(item.id, cached, false);
          } else if (observer) {
            observer.observe(item.img);
          } else {
            queueThumbnailFetch(item.id);
          }
        }).catch(function () {
          if (observer) observer.observe(item.img);
          else queueThumbnailFetch(item.id);
        });
      }));
    } else {
      fastBatch.forEach(function (item) {
        if (observer) observer.observe(item.img);
        else queueThumbnailFetch(item.id);
      });
    }
  }

  function queueThumbnailFetch(id) {
    if (!id || state.photoDataMap[id] || state.inFlightIds.has(id)) return;
    state.thumbQueue.add(id);
    clearTimeout(state.thumbFlushTimer);
    state.thumbFlushTimer = setTimeout(flushThumbnailQueue, 30);
  }

  async function flushThumbnailQueue() {
    if (state.thumbQueue.size === 0) return;
    const ids = Array.from(state.thumbQueue);
    state.thumbQueue.clear();

    const toCheck = [];
    ids.forEach(function (id) {
      if (state.photoDataMap[id]) {
        applyPhotoToDom(id, state.photoDataMap[id], false);
      } else if (!state.inFlightIds.has(id)) {
        state.inFlightIds.add(id);
        toCheck.push(id);
      }
    });

    if (toCheck.length === 0) return;

    // 並行查本機 IndexedDB，命中即秒貼圖，未命中先發遠端批次請求
    const needRemote = [];
    if (window.PhotoCache && window.PhotoCache.get) {
      await Promise.all(toCheck.map(function (id) {
        return window.PhotoCache.get(id).then(function (cached) {
          if (cached) {
            state.photoDataMap[id] = cached;
            state.inFlightIds.delete(id);
            applyPhotoToDom(id, cached, true);
          } else {
            needRemote.push(id);
          }
        }).catch(function () {
          needRemote.push(id);
        });
      }));
    } else {
      toCheck.forEach(function (id) { needRemote.push(id); });
    }

    if (needRemote.length === 0) return;
    if (!navigator.onLine) {
      needRemote.forEach(function (id) { state.inFlightIds.delete(id); });
      return;
    }

    for (let start = 0; start < needRemote.length; start += PHOTO_BATCH_SIZE) {
      const batch = needRemote.slice(start, start + PHOTO_BATCH_SIZE);
      try {
        const res = await apiPost('get_photo_batch', { fileIds: batch });
        if (res.ok && res.photos) {
          Object.keys(res.photos).forEach(function (id) {
            const dataUrl = res.photos[id];
            state.photoDataMap[id] = dataUrl;
            applyPhotoToDom(id, dataUrl, true);
            if (window.PhotoCache) {
              window.PhotoCache.set(id, dataUrl);
            }
          });
        }
      } catch (err) {
        // Retry on refresh or next scroll
      } finally {
        batch.forEach(function (id) { state.inFlightIds.delete(id); });
      }
    }
  }

  function applyPhotoToDom(fileId, dataUrl, animateFade) {
    document.querySelectorAll('img[data-private-id="' + CSS.escape(fileId) + '"]').forEach(function (img) {
      if (img.src !== dataUrl) {
        img.src = dataUrl;
      }
      img.classList.remove('hidden', 'is-loading');
      if (animateFade) {
        img.classList.add('loaded');
      }
    });
    document.querySelectorAll('[data-skeleton-for="' + CSS.escape(fileId) + '"]').forEach(function (skel) {
      skel.remove();
    });
  }

  /* ==========================================================================
   * Lightbox Viewer (Gallery All-Photos Swipe + Timeline Per-Post + Live Gestures)
   * ======================================================================== */

  function bindLightboxGestures() {
    const modal = $('lightbox-modal');
    const stage = $('lightbox-stage');
    const imgEl = $('lightbox-img');
    if (!modal || !stage || !imgEl) return;

    stage.addEventListener('touchstart', function (e) {
      if (!state.lightboxItems.length || e.touches.length !== 1) return;
      state.lbTouchStartX = e.touches[0].clientX;
      state.lbTouchStartY = e.touches[0].clientY;
      state.lbTouchActive = true;
      imgEl.classList.remove('lb-slide-right', 'lb-slide-left');
      imgEl.style.transition = 'none';
      modal.style.transition = 'none';
    }, { passive: true });

    stage.addEventListener('touchmove', function (e) {
      if (!state.lbTouchActive || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - state.lbTouchStartX;
      const dy = e.touches[0].clientY - state.lbTouchStartY;
      if (Math.abs(dx) > Math.abs(dy) && state.lightboxItems.length > 1) {
        imgEl.style.transform = 'translateX(' + Math.round(dx * 0.55) + 'px)';
        modal.style.backgroundColor = '';
      } else if (dy > 0) {
        const pull = Math.min(260, dy);
        const scale = Math.max(0.84, 1 - pull / 1200);
        const alpha = Math.max(0.32, 0.95 - (pull / 260) * 0.62);
        imgEl.style.transform = 'translateY(' + Math.round(dy * 0.68) + 'px) scale(' + scale.toFixed(3) + ')';
        modal.style.backgroundColor = 'rgba(25, 19, 24, ' + alpha.toFixed(2) + ')';
      }
    }, { passive: true });

    function finishSwipe(e) {
      if (!state.lbTouchActive) return;
      state.lbTouchActive = false;
      modal.style.transition = '';

      const touch = (e.changedTouches && e.changedTouches[0]) || null;
      if (!touch || !state.lightboxItems.length) {
        imgEl.style.transition = '';
        imgEl.style.transform = '';
        modal.style.backgroundColor = '';
        return;
      }
      const dx = touch.clientX - state.lbTouchStartX;
      const dy = touch.clientY - state.lbTouchStartY;
      const photoCount = state.lightboxItems.length;

      if (photoCount > 1 && Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        imgEl.style.transition = '';
        imgEl.style.transform = '';
        modal.style.backgroundColor = '';
        stepLightbox(dx < 0 ? 1 : -1);
      } else if (dy > 75 && dy > Math.abs(dx) * 1.15) {
        closeLightbox(true);
      } else {
        imgEl.style.transition = 'transform 0.22s cubic-bezier(0.22, 1, 0.36, 1)';
        imgEl.style.transform = '';
        modal.style.backgroundColor = '';
      }
    }

    stage.addEventListener('touchend', finishSwipe, { passive: true });
    stage.addEventListener('touchcancel', function () {
      state.lbTouchActive = false;
      modal.style.transition = '';
      modal.style.backgroundColor = '';
      imgEl.style.transition = 'transform 0.22s cubic-bezier(0.22, 1, 0.36, 1)';
      imgEl.style.transform = '';
    }, { passive: true });
  }

  function syncLightboxTitleMarquee() {
    const modal = $('lightbox-modal');
    const wrap = $('lightbox-title-wrap');
    const titleEl = $('lightbox-title');
    if (!modal || modal.classList.contains('hidden') || !wrap || wrap.classList.contains('hidden') || !titleEl) return;

    const rawText = titleEl.getAttribute('data-full-title') || titleEl.textContent || '';
    if (!rawText) return;

    wrap.classList.remove('is-marquee');
    wrap.style.removeProperty('--lb-marquee-shift');
    wrap.style.removeProperty('--lb-marquee-duration');
    titleEl.textContent = rawText;

    const available = wrap.clientWidth;
    if (available <= 0) return;

    const needed = titleEl.scrollWidth;
    if (needed > available + 2) {
      const escaped = escapeHtml(rawText);
      titleEl.innerHTML =
        '<span class="lb-marquee-copy">' + escaped + '</span>' +
        '<span class="lb-marquee-copy" aria-hidden="true">' + escaped + '</span>';
      const firstCopy = titleEl.querySelector('.lb-marquee-copy');
      const shiftPx = firstCopy ? Math.ceil(firstCopy.getBoundingClientRect().width) : needed + 40;
      const durationSec = Math.max(7.5, Math.min(22, +(shiftPx / 34).toFixed(2)));
      wrap.style.setProperty('--lb-marquee-shift', shiftPx + 'px');
      wrap.style.setProperty('--lb-marquee-duration', durationSec + 's');
      wrap.classList.add('is-marquee');
    }
  }

  function syncLightboxContentFade() {
    const modal = $('lightbox-modal');
    const wrap = $('lightbox-content-wrap');
    const el = $('lightbox-content');
    if (!modal || modal.classList.contains('hidden') || !wrap || wrap.classList.contains('hidden') || !el) {
      if (wrap) wrap.classList.remove('has-more-below');
      return;
    }
    const overflow = el.scrollHeight > el.clientHeight + 4;
    const atBottom = (el.scrollTop + el.clientHeight) >= (el.scrollHeight - 4);
    wrap.classList.toggle('has-more-below', overflow && !atBottom);
  }

  function syncLightboxDetailUi() {
    syncLightboxTitleMarquee();
    syncLightboxContentFade();
  }

  async function openLightbox(entryId, photoIndex) {
    const entry = state.entries.find(function (e) { return e.id === entryId; });
    if (!entry) return;
    const photos = Array.isArray(entry.photos) ? entry.photos : [];
    state.lightboxSource = 'timeline';
    state.lightboxItems = photos.length > 0
      ? photos.map(function (p) { return { entry: entry, photo: p }; })
      : [{ entry: entry, photo: null }];
    state.lightboxIndex = Math.max(0, Math.min(photoIndex || 0, state.lightboxItems.length - 1));
    state.lbSwipeDir = 0;
    const modal = $('lightbox-modal');
    const imgEl = $('lightbox-img');
    modal.style.backgroundColor = '';
    imgEl.style.transition = '';
    imgEl.style.transform = '';
    lockBackgroundScroll();
    openAnimatedModal('lightbox-modal');
    await renderLightboxPhoto();
  }

  async function openGalleryLightbox(flatIndex) {
    if (!state.galleryFlatItems || !state.galleryFlatItems.length) return;
    state.lightboxSource = 'gallery';
    state.lightboxItems = state.galleryFlatItems.slice();
    state.lightboxIndex = Math.max(0, Math.min(flatIndex, state.lightboxItems.length - 1));
    state.lbSwipeDir = 0;
    const modal = $('lightbox-modal');
    const imgEl = $('lightbox-img');
    modal.style.backgroundColor = '';
    imgEl.style.transition = '';
    imgEl.style.transform = '';
    lockBackgroundScroll();
    openAnimatedModal('lightbox-modal');
    await renderLightboxPhoto();
  }

  function stepLightbox(delta) {
    const len = state.lightboxItems.length;
    if (len <= 1) return;
    state.lbSwipeDir = delta > 0 ? 1 : -1;
    state.lightboxIndex = (state.lightboxIndex + delta + len) % len;
    renderLightboxPhoto();
  }

  function preloadLightboxNeighbors() {
    const len = state.lightboxItems.length;
    if (len <= 1) return;
    const prevIdx = (state.lightboxIndex - 1 + len) % len;
    const nextIdx = (state.lightboxIndex + 1) % len;
    [prevIdx, nextIdx].forEach(function (i) {
      const item = state.lightboxItems[i];
      if (item && item.photo && item.photo.thumbId) {
        queueThumbnailFetch(item.photo.thumbId);
      }
    });
  }

  async function renderLightboxPhoto() {
    const current = state.lightboxItems[state.lightboxIndex];
    if (!current) return;
    const entry = current.entry;
    const photo = current.photo;
    const isTextOnly = !photo;
    const totalCount = state.lightboxItems.length;
    const idxSnap = state.lightboxIndex;
    const author = resolveUserDisplay(entry.authorEmail, entry.authorName);

    const modal = $('lightbox-modal');
    modal.classList.toggle('is-text-only', isTextOnly);

    $('lightbox-meta').textContent =
      formatDateYmdZh(entry.date) + ' · ' + author.name +
      (entry.mood ? ' ' + entry.mood : '') +
      (entry.location ? ' · ' + entry.location : '') +
      (!isTextOnly ? ' (' + (state.lightboxIndex + 1) + ' / ' + totalCount + ')' : '');

    // 標題（靠左單行＋過長自動走馬燈）與文字內容（下方完整顯示＋可捲動漸隱）
    const detailBox = $('lightbox-detail-box');
    const titleWrap = $('lightbox-title-wrap');
    const titleEl = $('lightbox-title');
    const contentWrap = $('lightbox-content-wrap');
    const contentEl = $('lightbox-content');
    const titleText = String(entry.title || '').trim();
    const contentText = String(entry.content || '').trim();

    if (titleText) {
      titleEl.setAttribute('data-full-title', titleText);
      titleEl.textContent = titleText;
      titleWrap.classList.remove('hidden', 'is-marquee');
    } else {
      titleEl.removeAttribute('data-full-title');
      titleEl.textContent = '';
      titleWrap.classList.add('hidden');
      titleWrap.classList.remove('is-marquee');
    }

    if (contentText) {
      contentEl.textContent = contentText;
      contentEl.scrollTop = 0;
      contentWrap.classList.remove('hidden', 'has-more-below');
    } else {
      contentEl.textContent = '';
      contentWrap.classList.add('hidden');
      contentWrap.classList.remove('has-more-below');
    }

    detailBox.classList.toggle('hidden', !titleText && !contentText);
    requestAnimationFrame(syncLightboxDetailUi);
    setTimeout(syncLightboxDetailUi, 80);

    const controlsEl = $('lightbox-controls');
    const nav = $('lightbox-nav');
    const imgEl = $('lightbox-img');
    const badgeEl = $('lightbox-hd-badge');
    const loadHdBtn = $('lightbox-load-hd-btn');
    const dlEl = $('lightbox-download');

    if (isTextOnly) {
      if (controlsEl) controlsEl.classList.add('hidden');
      loadHdBtn.classList.add('hidden');
      dlEl.classList.add('hidden');
      nav.innerHTML = '';
      nav.classList.add('hidden');
      imgEl.removeAttribute('src');
      badgeEl.textContent = '';
      return;
    }

    if (controlsEl) controlsEl.classList.remove('hidden');
    nav.classList.toggle('hidden', totalCount <= 1);

    const photoIdSnap = photo.thumbId || photo.fullId;
    const swipeHint = $('lightbox-swipe-hint');
    if (swipeHint) {
      swipeHint.textContent = totalCount > 1
        ? (state.lightboxSource === 'gallery' ? '左右掃瀏覽全相簿 · 向下掃關閉' : '左右掃換相 · 向下掃關閉')
        : '向下掃關閉大圖';
    }

    if (totalCount > 1) {
      nav.innerHTML =
        '<button type="button" class="btn-sm btn-lightbox" id="lb-prev">← 上一張</button>' +
        '<button type="button" class="btn-sm btn-lightbox" id="lb-next">下一張 →</button>';
      $('lb-prev').addEventListener('click', function () { stepLightbox(-1); });
      $('lb-next').addEventListener('click', function () { stepLightbox(1); });
    } else {
      nav.innerHTML = '';
    }

    // 套用左右滑動切換動畫
    imgEl.classList.remove('lb-slide-right', 'lb-slide-left');
    if (state.lbSwipeDir !== 0) {
      void imgEl.offsetWidth;
      imgEl.classList.add(state.lbSwipeDir > 0 ? 'lb-slide-right' : 'lb-slide-left');
      state.lbSwipeDir = 0;
    }

    // 靜默預載前一張及後一張縮圖，跨 Post 掃相零黑屏
    preloadLightboxNeighbors();

    // 先檢查高清原圖是否已在本機快取（如已快取直接顯示原圖，免重下載）
    let fullUrl = state.photoDataMap[photo.fullId];
    if (!fullUrl && window.PhotoCache) {
      fullUrl = await window.PhotoCache.get(photo.fullId);
    }

    if (!state.lightboxItems[idxSnap] || state.lightboxIndex !== idxSnap) return;

    if (fullUrl) {
      state.photoDataMap[photo.fullId] = fullUrl;
      imgEl.src = fullUrl;
      badgeEl.textContent = '🔒 私人高清原圖（已快取）';
      loadHdBtn.classList.add('hidden');
      dlEl.href = fullUrl;
      dlEl.download = photo.name || 'logbook-photo.jpg';
      dlEl.classList.remove('hidden');
      return;
    }

    // 預設先顯示輕量縮圖；若相簿尚未捲到該格而未快取，即刻向雲端補拉這張縮圖
    let thumbUrl = state.photoDataMap[photo.thumbId];
    if (!thumbUrl && window.PhotoCache) {
      thumbUrl = await window.PhotoCache.get(photo.thumbId);
      if (thumbUrl) {
        state.photoDataMap[photo.thumbId] = thumbUrl;
        applyPhotoToDom(photo.thumbId, thumbUrl, false);
      }
    }

    if (!state.lightboxItems[idxSnap] || state.lightboxIndex !== idxSnap) return;

    if (thumbUrl) {
      imgEl.src = thumbUrl;
      badgeEl.textContent = '目前顯示快速縮圖';
    } else {
      imgEl.removeAttribute('src');
      badgeEl.textContent = navigator.onLine ? '正在載入相片縮圖…' : '✈️ 離線中（此相片尚未快取）';
      if (navigator.onLine && photo.thumbId) {
        try {
          const res = await apiPost('get_photo_batch', { fileIds: [photo.thumbId] });
          if (res.ok && res.photos && res.photos[photo.thumbId]) {
            const fetchedUrl = res.photos[photo.thumbId];
            state.photoDataMap[photo.thumbId] = fetchedUrl;
            applyPhotoToDom(photo.thumbId, fetchedUrl, true);
            if (window.PhotoCache) {
              window.PhotoCache.set(photo.thumbId, fetchedUrl);
            }
            const cur = state.lightboxItems[state.lightboxIndex];
            if (cur && cur.photo && (cur.photo.thumbId || cur.photo.fullId) === photoIdSnap) {
              imgEl.src = fetchedUrl;
              badgeEl.textContent = '目前顯示快速縮圖';
            }
          }
        } catch (err) {}
      }
    }

    loadHdBtn.classList.remove('hidden');
    dlEl.classList.add('hidden');
  }

  async function loadCurrentLightboxFullPhoto() {
    const current = state.lightboxItems[state.lightboxIndex];
    if (!current || !current.photo || !current.photo.fullId) return;
    const photo = current.photo;
    const idxSnap = state.lightboxIndex;
    const fullIdSnap = photo.fullId;

    showLoading('正在載入高清原圖…', '🔒 正從你的私人 Google Drive 安全讀取原圖');
    try {
      const res = await apiPost('get_full_photo', { fileId: photo.fullId });
      hideLoading();

      if (!res.ok || !res.dataUrl) {
        showToast(res.message || '無法讀取高清原圖');
        return;
      }

      state.photoDataMap[photo.fullId] = res.dataUrl;
      if (window.PhotoCache) {
        window.PhotoCache.set(photo.fullId, res.dataUrl);
      }

      const active = state.lightboxItems[state.lightboxIndex];
      if (!active || !active.photo || state.lightboxIndex !== idxSnap || active.photo.fullId !== fullIdSnap) {
        return;
      }

      $('lightbox-img').src = res.dataUrl;
      const sizeMb = res.size ? ' (' + (res.size / (1024 * 1024)).toFixed(2) + ' MB)' : '';
      $('lightbox-hd-badge').textContent = '🔒 私人高清原圖' + sizeMb;
      $('lightbox-load-hd-btn').classList.add('hidden');
      const dlEl = $('lightbox-download');
      dlEl.href = res.dataUrl;
      dlEl.download = res.name || photo.name || 'logbook-photo.jpg';
      dlEl.classList.remove('hidden');
    } catch (err) {
      hideLoading();
      showToast('載入高清原圖失敗：' + err.message);
    }
  }

  function closeLightbox(viaSwipeDown) {
    const modal = $('lightbox-modal');
    const imgEl = $('lightbox-img');
    if (viaSwipeDown && imgEl) {
      imgEl.style.transition = 'transform 0.24s ease, opacity 0.22s ease';
      imgEl.style.transform = 'translateY(140px) scale(0.84)';
      imgEl.style.opacity = '0';
    }
    closeAnimatedModal('lightbox-modal', 240, function () {
      state.lightboxItems = [];
      if (modal) {
        modal.style.backgroundColor = '';
        modal.classList.remove('is-text-only');
      }
      if (imgEl) {
        imgEl.style.transition = '';
        imgEl.style.transform = '';
        imgEl.style.opacity = '';
        imgEl.classList.remove('lb-slide-right', 'lb-slide-left');
      }
      unlockBackgroundScroll();
    });
  }

  /* ==========================================================================
   * Composer Modal (Symmetric Slide Sheet + Pull-Down Dismiss + Write-Ahead Outbox)
   * ======================================================================== */

  function bindComposerDragDismiss() {
    const dragZone = $('composer-drag-zone');
    const sheet = $('composer-sheet');
    const backdrop = $('composer-modal');
    if (!dragZone || !sheet || !backdrop) return;

    dragZone.addEventListener('touchstart', function (e) {
      if (state.isSubmitting || e.touches.length !== 1) return;
      if (e.target && e.target.closest && e.target.closest('button')) return;
      state.composerDragStartY = e.touches[0].clientY;
      state.composerDragDist = 0;
      state.composerDragActive = true;
      sheet.style.transition = 'none';
      backdrop.style.transition = 'none';
    }, { passive: true });

    dragZone.addEventListener('touchmove', function (e) {
      if (!state.composerDragActive || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - state.composerDragStartY;
      if (dy <= 0) {
        state.composerDragDist = 0;
        sheet.style.transform = 'translateY(0)';
        backdrop.style.opacity = '1';
        return;
      }
      state.composerDragDist = dy;
      sheet.style.transform = 'translateY(' + Math.round(dy) + 'px)';
      const opacity = Math.max(0.25, 1 - dy / 420);
      backdrop.style.opacity = opacity.toFixed(2);
    }, { passive: true });

    function endDrag() {
      if (!state.composerDragActive) return;
      const dist = state.composerDragDist;
      state.composerDragActive = false;
      state.composerDragDist = 0;
      sheet.style.transition = '';
      backdrop.style.transition = '';

      if (dist > 95) {
        backdrop.style.opacity = '';
        sheet.style.transform = '';
        closeComposer();
      } else {
        sheet.style.transform = '';
        backdrop.style.opacity = '';
      }
    }

    dragZone.addEventListener('touchend', endDrag, { passive: true });
    dragZone.addEventListener('touchcancel', endDrag, { passive: true });
  }

  function openComposer(entryId) {
    if (entryId) {
      const entry = state.entries.find(function (e) { return e.id === entryId; });
      if (!entry) return;
      if (!isMyEntry(entry)) {
        showToast('只能編輯自己發佈的回憶');
        return;
      }
      state.editingId = entryId;
      state.draftNewFiles = [];
      $('composer-submit-btn').disabled = false;
      $('composer-heading').textContent = '編輯生活紀錄';
      $('composer-submit-btn').textContent = '儲存';
      $('composer-date').value = entry.date;
      $('composer-location').value = entry.location || '';
      $('composer-title').value = entry.title || '';
      $('composer-content').value = entry.content || '';
      $('composer-tags').value = (entry.tags || []).join(', ');
      state.draftMood = entry.mood || '🥰';
      state.draftExistingPhotos = (entry.photos || []).slice();
    } else {
      state.editingId = null;
      state.draftNewFiles = [];
      $('composer-submit-btn').disabled = false;
      $('composer-heading').textContent = '新增生活紀錄';
      $('composer-submit-btn').textContent = '發佈';
      state.draftExistingPhotos = [];
      restoreDraftFromStorage();
    }

    const sheet = $('composer-sheet');
    if (sheet) {
      sheet.style.transition = '';
      sheet.style.transform = '';
    }
    $('composer-modal').style.opacity = '';

    updateComposerOfflineHint();
    renderMoodPicker();
    renderComposerPreviews();
    openAnimatedModal('composer-modal');
  }

  function closeComposer() {
    if (state.isSubmitting) return;
    closeAnimatedModal('composer-modal', 300, function () {
      const sheet = $('composer-sheet');
      if (sheet) {
        sheet.style.transition = '';
        sheet.style.transform = '';
      }
      $('composer-modal').style.opacity = '';
    });
  }

  function saveDraftToStorage() {
    if (state.editingId) return;
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({
        date: $('composer-date').value,
        location: $('composer-location').value,
        title: $('composer-title').value,
        content: $('composer-content').value,
        tags: $('composer-tags').value,
        mood: state.draftMood
      }));
    } catch (e) {}
  }

  function restoreDraftFromStorage() {
    const today = todayIsoDate();
    try {
      const draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      if (draft) {
        $('composer-date').value = draft.date || today;
        $('composer-location').value = draft.location || '';
        $('composer-title').value = draft.title || '';
        $('composer-content').value = draft.content || '';
        $('composer-tags').value = draft.tags || '';
        state.draftMood = draft.mood || '🥰';
        return;
      }
    } catch (e) {}
    $('composer-date').value = today;
    $('composer-location').value = '';
    $('composer-title').value = '';
    $('composer-content').value = '';
    $('composer-tags').value = '';
    state.draftMood = '🥰';
  }

  function renderMoodPicker() {
    const row = $('composer-mood-row');
    row.innerHTML = MOODS.map(function (m) {
      const active = state.draftMood === m ? ' active' : '';
      return '<button type="button" class="mood-btn' + active + '" data-mood="' + m + '">' + m + '</button>';
    }).join('');
    row.querySelectorAll('.mood-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.draftMood = btn.getAttribute('data-mood');
        renderMoodPicker();
        saveDraftToStorage();
      });
    });
  }

  function appendQuickTag(tag) {
    const input = $('composer-tags');
    const existing = input.value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    if (existing.indexOf(tag) === -1) {
      existing.push(tag);
      input.value = existing.join(', ');
      saveDraftToStorage();
    }
  }

  function handleFileSelection(event) {
    const files = Array.from(event.target.files || []);
    files.forEach(function (file) {
      const previewUrl = URL.createObjectURL(file);
      state.draftNewFiles.push({ file: file, previewUrl: previewUrl });
    });
    event.target.value = '';
    renderComposerPreviews();
  }

  function renderComposerPreviews() {
    const strip = $('composer-preview-strip');
    const total = state.draftExistingPhotos.length + state.draftNewFiles.length;
    $('composer-photo-count').textContent = total > 0 ? '已選 ' + total + ' 張' : '';

    const htmlParts = [];
    state.draftExistingPhotos.forEach(function (p, idx) {
      const src = state.photoDataMap[p.thumbId] || '';
      htmlParts.push(
        '<div class="preview-thumb">' +
          (src ? '<img src="' + src + '" alt="已上傳相片" />' : '<div class="photo-skeleton">已存</div>') +
          '<button type="button" class="preview-remove" data-rm-existing="' + idx + '">×</button>' +
        '</div>'
      );
    });

    state.draftNewFiles.forEach(function (item, idx) {
      htmlParts.push(
        '<div class="preview-thumb">' +
          '<img src="' + item.previewUrl + '" alt="新選相片" />' +
          '<button type="button" class="preview-remove" data-rm-new="' + idx + '">×</button>' +
        '</div>'
      );
    });

    strip.innerHTML = htmlParts.join('');
    strip.querySelectorAll('[data-rm-existing]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.draftExistingPhotos.splice(Number(btn.getAttribute('data-rm-existing')), 1);
        renderComposerPreviews();
      });
    });
    strip.querySelectorAll('[data-rm-new]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const idx = Number(btn.getAttribute('data-rm-new'));
        URL.revokeObjectURL(state.draftNewFiles[idx].previewUrl);
        state.draftNewFiles.splice(idx, 1);
        renderComposerPreviews();
      });
    });
  }

  async function submitComposer() {
    if (state.isSubmitting) return;

    const date = $('composer-date').value || todayIsoDate();
    const location = $('composer-location').value.trim();
    const title = $('composer-title').value.trim();
    const content = $('composer-content').value.trim();
    const tags = $('composer-tags').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    const qualityMode = $('photo-quality-select').value || 'hd';

    if (!title && !content && state.draftExistingPhotos.length === 0 && state.draftNewFiles.length === 0) {
      showToast('請輸入文字或至少選取一張相片');
      return;
    }

    state.isSubmitting = true;
    $('composer-submit-btn').disabled = true;
    const isEdit = Boolean(state.editingId);
    const editingIdSnap = state.editingId;
    const totalNew = state.draftNewFiles.length;
    const uploadedPhotos = state.draftExistingPhotos.slice();
    const preparedPhotos = [];
    let outboxRecord = null;

    showLoading(
      isEdit ? '正在儲存修改…' : '正在發佈回憶…',
      totalNew > 0
        ? '正在準備 ' + totalNew + ' 張相片…（請勿關閉 App）'
        : '正在先於本機安全備份並寫入 Google Sheet…（請勿關閉 App）',
      totalNew > 0 ? 8 : 45
    );

    try {
      // 1. 先在本機壓縮／準備全部新相片，每張賦予唯一 photoClientId 防止中斷重傳重複上載
      for (let p = 0; p < totalNew; p++) {
        showLoading(
          navigator.onLine ? (isEdit ? '正在儲存修改…' : '正在發佈回憶…') : '正在暫存離線回憶…',
          '正在處理第 ' + (p + 1) + ' / ' + totalNew + ' 張相片…（請勿關閉 App）',
          Math.round(((p + 0.5) / Math.max(1, totalNew)) * 28)
        );
        const prepared = await window.ImageUtils.preparePhotoForUpload(state.draftNewFiles[p].file, qualityMode);
        prepared.photoClientId = 'ph_' + Date.now() + '_' + p + '_' + Math.random().toString(36).slice(2, 7);
        preparedPhotos.push(prepared);
      }

      // 2. Write-Ahead（先落盤、後上傳）：未開始上傳前先安全寫入 IndexedDB Outbox！
      //    即使上傳中途意外殺 App 或冇電，下次開 App 都會接續進度自動續傳，零遺失、零重複。
      outboxRecord = await enqueueOutboxItem({
        editingId: editingIdSnap || null,
        date: date,
        location: location,
        title: title,
        content: content,
        mood: state.draftMood,
        tags: tags,
        uploadedPhotos: uploadedPhotos.slice(),
        remainingPhotos: preparedPhotos.slice()
      });

      if (!navigator.onLine) {
        if (!editingIdSnap) localStorage.removeItem(DRAFT_KEY);
        state.draftNewFiles.forEach(function (f) { URL.revokeObjectURL(f.previewUrl); });
        state.draftNewFiles = [];
        state.isSubmitting = false;
        hideLoading();
        closeComposer();
        setActiveTab('timeline');
        showToast('✈️ 無訊號已安全暫存！有返訊號即時自動補發');
        return;
      }

      // 3. 逐張上傳相片，每成功 1 張即刻更新 Outbox 進度（中斷重開唔會重複上傳）
      while (preparedPhotos.length > 0) {
        const idxDone = totalNew - preparedPhotos.length;
        const prepared = preparedPhotos[0];
        const pctStart = 30 + Math.round(((idxDone + 0.3) / (totalNew + 1)) * 60);
        showLoading(
          isEdit ? '正在儲存修改…' : '正在發佈回憶…',
          '正在私人上傳第 ' + (idxDone + 1) + ' / ' + totalNew + ' 張相片（若意外中斷，下次開 App 會自動續傳）',
          pctStart
        );

        const uploadRes = await apiPost('upload_photo', {
          photoClientId: prepared.photoClientId,
          fileName: prepared.fileName,
          mimeType: prepared.mimeType,
          fullBase64: prepared.fullDataUrl,
          thumbBase64: prepared.thumbDataUrl
        });

        if (!uploadRes.ok || !uploadRes.photo) {
          throw new Error(uploadRes.message || '相片上傳失敗');
        }

        uploadedPhotos.push(uploadRes.photo);
        preparedPhotos.shift();

        // 即時 Checkpoint 更新 Outbox 進度
        outboxRecord.uploadedPhotos = uploadedPhotos.slice();
        outboxRecord.remainingPhotos = preparedPhotos.slice();
        if (window.PhotoCache && window.PhotoCache.putOutboxItem) {
          await window.PhotoCache.putOutboxItem(outboxRecord);
        }

        state.photoDataMap[uploadRes.photo.thumbId] = prepared.thumbDataUrl;
        if (window.PhotoCache) {
          window.PhotoCache.set(uploadRes.photo.thumbId, prepared.thumbDataUrl);
        }

        showLoading(
          isEdit ? '正在儲存修改…' : '正在發佈回憶…',
          '已完成上傳第 ' + (idxDone + 1) + ' / ' + totalNew + ' 張相片',
          30 + Math.round(((idxDone + 1) / (totalNew + 1)) * 60)
        );
      }

      showLoading(
        isEdit ? '正在儲存修改…' : '正在發佈回憶…',
        '正在寫入私人 Google Sheet…',
        94
      );

      const payload = {
        clientRequestId: outboxRecord.id,
        date: date,
        location: location,
        title: title,
        content: content,
        mood: state.draftMood,
        tags: tags,
        photos: uploadedPhotos
      };

      let saveRes;
      if (editingIdSnap) {
        payload.id = editingIdSnap;
        saveRes = await apiPost('update_entry', payload);
      } else {
        saveRes = await apiPost('create_entry', payload);
      }

      if (!saveRes.ok || !saveRes.entry) {
        throw new Error(saveRes.message || '儲存紀錄失敗');
      }

      // 雲端寫入成功，正式清除 Write-Ahead Outbox 紀錄
      if (outboxRecord) {
        if (window.PhotoCache && window.PhotoCache.deleteOutboxItem) {
          await window.PhotoCache.deleteOutboxItem(outboxRecord.id);
        }
        delete state.outboxProgressMap[outboxRecord.id];
        state.outbox = state.outbox.filter(function (x) { return x.id !== outboxRecord.id; });
      }

      if (editingIdSnap) {
        const idx = state.entries.findIndex(function (e) { return e.id === editingIdSnap; });
        if (idx !== -1) state.entries[idx] = saveRes.entry;
      } else if (!state.entries.some(function (e) { return e.id === saveRes.entry.id; })) {
        state.entries.unshift(saveRes.entry);
        localStorage.removeItem(DRAFT_KEY);
      }

      sortEntriesDesc();
      state.lastRenderedDataSig = '';
      saveSnapshotToCache();

      state.draftNewFiles.forEach(function (f) { URL.revokeObjectURL(f.previewUrl); });
      state.draftNewFiles = [];
      state.isSubmitting = false;
      hideLoading();
      closeComposer();
      renderAll();
      showToast(isEdit ? '已儲存修改 ✨' : '已發佈並同步至 Google Sheet 💕');
    } catch (err) {
      // 弱訊號／中途斷線保護：outboxRecord 已包含最新上傳進度，保留於離線佇列即可！
      if (isNetworkError(err) && outboxRecord) {
        if (!editingIdSnap) localStorage.removeItem(DRAFT_KEY);
        state.draftNewFiles.forEach(function (f) { URL.revokeObjectURL(f.previewUrl); });
        state.draftNewFiles = [];
        state.isSubmitting = false;
        hideLoading();
        closeComposer();
        renderOutbox();
        setActiveTab('timeline');
        scheduleRetryBackoff();
        showToast('📶 訊號中斷，已保留進度於手機！有返訊號即時續傳');
        return;
      }

      // 非網絡錯誤（例如後端驗證失敗）：清走暫存的 Write-Ahead Outbox，留在編輯視窗俾用戶修正
      if (outboxRecord) {
        if (window.PhotoCache && window.PhotoCache.deleteOutboxItem) {
          await window.PhotoCache.deleteOutboxItem(outboxRecord.id);
        }
        delete state.outboxProgressMap[outboxRecord.id];
        state.outbox = state.outbox.filter(function (x) { return x.id !== outboxRecord.id; });
        renderOutbox();
      }

      state.isSubmitting = false;
      $('composer-submit-btn').disabled = false;
      hideLoading();
      showToast('發佈失敗：' + err.message);
    }
  }

  /* ==========================================================================
   * In-Place Like Toggle (Heart Pop + keepalive) & Optimistic Soft-Delete
   * ======================================================================== */

  function updateLikeButtonDom(btnEl, entry, animatePop) {
    if (!btnEl || !entry) return;
    const myEmail = state.user ? state.user.email.toLowerCase() : '';
    const likedBy = entry.likedBy || [];
    const iLiked = likedBy.indexOf(myEmail) !== -1;
    btnEl.classList.toggle('liked', iLiked);
    btnEl.innerHTML = (iLiked ? '❤️' : '🤍') + (likedBy.length > 0 ? '<span>' + likedBy.length + '</span>' : '');
    if (animatePop && iLiked) {
      btnEl.classList.remove('heart-pop');
      void btnEl.offsetWidth;
      btnEl.classList.add('heart-pop');
    }
  }

  async function toggleLike(entryId, btnEl) {
    const entry = state.entries.find(function (e) { return e.id === entryId; });
    if (!entry || !state.user) return;
    const targetBtn = btnEl || document.querySelector('[data-action="like"][data-id="' + CSS.escape(entryId) + '"]');

    const myEmail = state.user.email.toLowerCase();
    const prev = (entry.likedBy || []).slice();
    const idx = prev.indexOf(myEmail);
    const desiredLiked = idx === -1;
    entry.likedBy = desiredLiked ? prev.concat([myEmail]) : prev.filter(function (e) { return e !== myEmail; });

    // 先落盤本機快照 + 寫入待同步佇列（即撳心心即閂 App 都唔會甩漏！）
    updateLikeButtonDom(targetBtn, entry, true);
    saveSnapshotToCache();
    const pendingAct = await upsertPendingAction({
      type: 'toggle_like',
      entryId: entryId,
      desiredLiked: desiredLiked
    });

    if (!navigator.onLine) {
      showToast('📦 已記低心心，有返訊號會自動同步');
      return;
    }

    try {
      const res = await apiPost('toggle_like', { id: entryId }, true, { keepalive: true });
      if (res.ok && Array.isArray(res.likedBy)) {
        await removePendingAction(function (a) { return a.id === pendingAct.id; });
        entry.likedBy = res.likedBy;
        updateLikeButtonDom(targetBtn, entry, false);
        saveSnapshotToCache();
      }
    } catch (err) {
      if (isNetworkError(err)) {
        scheduleRetryBackoff();
        showToast('📦 訊號較弱，已記低心心稍後自動同步');
      } else {
        await removePendingAction(function (a) { return a.id === pendingAct.id; });
        entry.likedBy = prev;
        updateLikeButtonDom(targetBtn, entry, false);
        saveSnapshotToCache();
      }
    }
  }

  async function confirmSoftDeleteEntry(entryId) {
    const target = state.entries.find(function (e) { return e.id === entryId; });
    if (!target) return;
    if (!isMyEntry(target)) {
      showToast('只能刪除自己發佈的回憶');
      return;
    }
    if (!window.confirm('確定要將呢篇回憶移入垃圾桶嗎？（之後可於「垃圾桶」分頁還原或永久刪除）')) {
      return;
    }

    // 樂觀即時移入垃圾桶 + 寫入本機待同步佇列 + keepalive 背景送出
    state.entries = state.entries.filter(function (e) { return e.id !== entryId; });
    if (target && !state.trash.some(function (t) { return t.id === target.id; })) {
      state.trash.unshift(target);
    }
    state.lastRenderedDataSig = '';
    saveSnapshotToCache();
    renderAll();

    await upsertPendingAction({ type: 'soft_delete', entryId: entryId });
    if (!navigator.onLine) {
      showToast('📦 已移入垃圾桶，有訊號即自動同步');
      return;
    }
    showToast('已移入垃圾桶，可隨時還原或永久刪除');
    flushPendingActions(null, { onlyNonLike: true });
  }

  /* ==========================================================================
   * Utilities (Smooth Animated Toast)
   * ======================================================================== */

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('is-open');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove('is-open');
    }, 3200);
  }

  function todayIsoDate() {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + day;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function escapeAttr(str) {
    return escapeHtml(str).replace(/'/g, '&#39;');
  }

  document.addEventListener('DOMContentLoaded', init);
})();
