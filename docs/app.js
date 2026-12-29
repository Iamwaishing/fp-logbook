/**
 * ============================================================================
 * Couple Log Book v2 — 主應用程式邏輯 (GitHub Pages + 優化版模式二)
 * ============================================================================
 */
(function () {
  const APP_VERSION = '2.2.2';
  const SESSION_KEY = 'couple_logbook_session_v1';
  const DRAFT_KEY = 'couple_logbook_draft_v1';
  const PUSH_PROMPT_DISMISSED_KEY = 'couple_logbook_push_prompt_dismissed_v1';
  const MOODS = ['🥰', '✨', '😋', '☕', '🌿', '🎉', '😴', '🥹'];
  const PRESET_COLORS = ['#E57C98', '#9E88DC', '#F09A7B', '#6DB3A8', '#74A9DF', '#D99B52'];
  const SPECIAL_MILESTONE_DAYS = [520, 521, 1314, 3344];
  const PHOTO_BATCH_SIZE = 6;

  const cfg = window.LOGBOOK_CONFIG || {};

  const state = {
    sessionToken: null,
    user: null,
    meta: { coupleTitle: cfg.FALLBACK_TITLE || 'Our Log Book', anniversaryDate: '', pushEnabled: false, vapidPublicKey: '', users: [] },
    entries: [],
    trash: [],
    activeTab: 'timeline',
    authorFilter: 'all',
    tagFilter: 'all',
    searchQuery: '',
    photoDataMap: {},
    inFlightIds: new Set(),
    // Scroll lock & update checker
    isScrollLocked: false,
    scrollLockY: 0,
    latestVersionInfo: null,
    lastUpdateCheckAt: 0,
    // Hidden test mode (in-memory only; auto-hides on reload)
    devToolsUnlocked: false,
    versionTapCount: 0,
    versionTapTimer: null,
    // Native Push
    swRegistration: null,
    pushSubscription: null,
    hasCheckedPushPrompt: false,
    // Composer
    editingId: null,
    draftMood: '🥰',
    draftExistingPhotos: [],
    draftNewFiles: [],
    isSubmitting: false,
    // Lightbox
    lightboxEntry: null,
    lightboxIndex: 0
  };

  const $ = function (id) { return document.getElementById(id); };

  /* ==========================================================================
   * Initialization
   * ======================================================================== */

  function init() {
    cleanCacheBustUrlParams();
    $('login-brand-title').textContent = cfg.FALLBACK_TITLE || 'Our Log Book';
    $('settings-version-pill').textContent = 'v' + APP_VERSION;
    preventPinchZoom();
    bindEvents();
    renderMoodPicker();
    renderPresetColors();
    registerServiceWorker();

    // 啟動時自動無快取偵測網站有冇新版本
    checkForWebUpdate(false);

    if (!isConfigured()) {
      $('setup-notice').classList.remove('hidden');
      return;
    }

    initGoogleSignInButton();
    tryRestoreSession();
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
    // Tabs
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
    $('refresh-btn').addEventListener('click', function () { fetchBootstrap(true); });
    $('fab-new-entry').addEventListener('click', function () { openComposer(null); });

    // Trash & Settings actions
    $('empty-trash-btn').addEventListener('click', confirmEmptyTrash);
    $('settings-save-btn').addEventListener('click', saveSettingsConfig);
    $('clear-cache-btn').addEventListener('click', clearLocalPhotoCache);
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

    // 由背景切回前景時自動檢查有冇新版本（每 5 分鐘最多一次）
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && Date.now() - state.lastUpdateCheckAt > 5 * 60 * 1000) {
        checkForWebUpdate(false);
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
    $('lightbox-close-btn').addEventListener('click', closeLightbox);
    $('lightbox-load-hd-btn').addEventListener('click', loadCurrentLightboxFullPhoto);
    $('lightbox-modal').addEventListener('click', function (e) {
      if (e.target === $('lightbox-modal')) closeLightbox();
    });
    document.addEventListener('keydown', function (e) {
      if (!$('lightbox-modal').classList.contains('hidden')) {
        if (e.key === 'Escape') closeLightbox();
        if (e.key === 'ArrowLeft') stepLightbox(-1);
        if (e.key === 'ArrowRight') stepLightbox(1);
      }
    });
  }

  /* ==========================================================================
   * Global Loading Pop-up Overlay (with iOS Background Scroll Lock)
   * ======================================================================== */

  function lockBackgroundScroll() {
    if (state.isScrollLocked) return;
    state.scrollLockY = window.scrollY || window.pageYOffset || 0;
    document.body.style.top = '-' + state.scrollLockY + 'px';
    document.body.classList.add('scroll-locked');
    state.isScrollLocked = true;
  }

  function unlockBackgroundScroll() {
    if (!state.isScrollLocked) return;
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
    $('loading-overlay').classList.remove('hidden');
  }

  function hideLoading() {
    $('loading-overlay').classList.add('hidden');
    unlockBackgroundScroll();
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
      await fetchBootstrap(false);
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
      await fetchBootstrap(false);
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

  async function logout() {
    localStorage.removeItem(SESSION_KEY);
    state.sessionToken = null;
    state.user = null;
    state.entries = [];
    state.trash = [];
    state.photoDataMap = {};
    state.inFlightIds.clear();
    if (window.PhotoCache) {
      await window.PhotoCache.clearAll();
    }
    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.google.accounts.id.disableAutoSelect();
    }
    $('app-view').classList.add('hidden');
    $('login-view').classList.remove('hidden');
    showLoginStatus('info', '已安全登出，並清空本機私密相片快取。');
  }

  function enterApp() {
    $('login-view').classList.add('hidden');
    $('app-view').classList.remove('hidden');
    renderHeader();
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
   * Backend API Client
   * ======================================================================== */

  async function apiPost(action, payload, requireAuth) {
    const body = Object.assign({ action: action }, payload || {});
    if (requireAuth !== false) {
      body.sessionToken = state.sessionToken;
    }

    const res = await fetch(cfg.GAS_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
      redirect: 'follow'
    });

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

  async function fetchBootstrap(showToastMsg) {
    if (showToastMsg) {
      showToast('正在同步最新回憶…');
    } else if (state.entries.length === 0) {
      $('timeline-list').innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-icon">✨</div>' +
          '<div>正在從你的私人 Google Sheet 載入回憶…</div>' +
        '</div>';
    }
    try {
      const res = await apiPost('get_bootstrap', {});
      if (!res.ok) {
        showToast(res.message || '同步失敗');
        return;
      }
      state.user = res.user;
      state.meta = res.meta || state.meta;
      state.entries = res.entries || [];
      state.trash = Array.isArray(res.trash) ? res.trash : [];
      persistSession();
      renderHeader();
      renderAll();
      maybeShowPushWelcomePrompt();
      if (showToastMsg) showToast('已同步最新內容 ✨');
    } catch (err) {
      if (state.sessionToken) {
        showToast('同步失敗：' + err.message);
      }
    }
  }

  /* ==========================================================================
   * Header & 4-Tab Navigation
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
    state.activeTab = tab;
    const tabs = ['timeline', 'gallery', 'trash', 'settings'];
    tabs.forEach(function (t) {
      $('tab-' + t).classList.toggle('active', t === tab);
      $('panel-' + t).classList.toggle('hidden', t !== tab);
    });

    // 只在時間軸與相簿牆顯示右下角新增按鈕，避免遮擋設定與垃圾桶按鈕
    const showFab = tab === 'timeline' || tab === 'gallery';
    $('fab-new-entry').classList.toggle('hidden', !showFab);

    if (tab === 'timeline' || tab === 'gallery') {
      loadVisibleThumbnails();
    } else if (tab === 'trash') {
      renderTrash();
    } else if (tab === 'settings') {
      populateSettingsForm();
      renderNextMilestoneBanner();
      refreshPushUi();
      refreshCacheStats();
    }
  }

  function toggleSearchDrawer() {
    const drawer = $('search-drawer');
    const btn = $('toggle-search-btn');
    const willOpen = drawer.classList.contains('hidden');
    drawer.classList.toggle('hidden', !willOpen);
    btn.classList.toggle('active', willOpen);
    if (willOpen) {
      $('search-input').focus();
    }
  }

  /* ==========================================================================
   * Timeline & Gallery Rendering
   * ======================================================================== */

  function renderAll() {
    renderTrashBadge();
    renderAuthorFilterPills();
    renderTagChips();
    renderTimeline();
    renderGallery();
    renderTrash();
    if (state.activeTab === 'settings') {
      populateSettingsForm();
      renderNextMilestoneBanner();
      refreshPushUi();
      refreshCacheStats();
    }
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
        const hay = [e.title, e.content, e.location, (e.tags || []).join(' '), author.name, e.date].join(' ').toLowerCase();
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
          '<div>' + (state.entries.length === 0 ? '仲未有生活紀錄，按右下角「＋ 記錄新回憶」寫低第一篇啦！' : '搵唔到符合條件嘅回憶，試下清除搜尋或標籤篩選。') + '</div>' +
        '</div>';
      return;
    }

    const myEmail = state.user ? state.user.email.toLowerCase() : '';
    list.innerHTML = filtered.map(function (entry) {
      const author = resolveUserDisplay(entry.authorEmail, entry.authorName);
      const likedBy = entry.likedBy || [];
      const iLiked = likedBy.indexOf(myEmail) !== -1;

      const tagsHtml = (entry.tags || []).map(function (t, i) {
        return '<span class="entry-tag ' + (i % 2 === 0 ? 'rose' : 'lavender') + '">#' + escapeHtml(t) + '</span>';
      }).join('');

      return (
        '<article class="entry-card" data-entry-id="' + escapeAttr(entry.id) + '">' +
          '<div class="entry-meta">' +
            '<div class="entry-date-loc">' +
              '<span class="entry-date">' + escapeHtml(entry.date.replace(/-/g, ' / ')) + '</span>' +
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
              '<button type="button" class="entry-action-btn" data-action="edit" data-id="' + escapeAttr(entry.id) + '">編輯</button>' +
              '<button type="button" class="entry-action-btn danger" data-action="delete" data-id="' + escapeAttr(entry.id) + '">刪除</button>' +
            '</div>' +
          '</div>' +
        '</article>'
      );
    }).join('');

    list.querySelectorAll('[data-open-lightbox]').forEach(function (el) {
      el.addEventListener('click', function () {
        openLightbox(el.getAttribute('data-open-lightbox'), Number(el.getAttribute('data-photo-idx')));
      });
    });
    list.querySelectorAll('[data-action="like"]').forEach(function (btn) {
      btn.addEventListener('click', function () { toggleLike(btn.getAttribute('data-id')); });
    });
    list.querySelectorAll('[data-action="edit"]').forEach(function (btn) {
      btn.addEventListener('click', function () { openComposer(btn.getAttribute('data-id')); });
    });
    list.querySelectorAll('[data-action="delete"]').forEach(function (btn) {
      btn.addEventListener('click', function () { confirmSoftDeleteEntry(btn.getAttribute('data-id')); });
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
      container.innerHTML = '<div class="empty-state"><div class="empty-icon">📷</div><div>相簿牆仲未有相片，上傳你哋嘅第一張合照啦！</div></div>';
      return;
    }

    const months = Object.keys(groups).sort(function (a, b) { return b.localeCompare(a); });
    container.innerHTML = months.map(function (m) {
      const items = groups[m];
      const titleLabel = /^\d{4}-\d{2}$/.test(m) ? m.slice(0, 4) + ' 年 ' + Number(m.slice(5, 7)) + ' 月' : m;
      return (
        '<section class="gallery-section">' +
          '<h3 class="gallery-month-title"><span>' + escapeHtml(titleLabel) + '</span><span class="count-label">' + items.length + ' 張</span></h3>' +
          '<div class="gallery-grid">' +
            items.map(function (item) {
              return (
                '<div class="gallery-item" data-open-lightbox="' + escapeAttr(item.entry.id) + '" data-photo-idx="' + item.idx + '">' +
                  renderPrivateImgTag(item.photo.thumbId, item.entry.title || '相片') +
                  '<span class="gallery-date-badge">' + escapeHtml(item.entry.date.slice(5)) + '</span>' +
                '</div>'
              );
            }).join('') +
          '</div>' +
        '</section>'
      );
    }).join('');

    container.querySelectorAll('[data-open-lightbox]').forEach(function (el) {
      el.addEventListener('click', function () {
        openLightbox(el.getAttribute('data-open-lightbox'), Number(el.getAttribute('data-photo-idx')));
      });
    });

    loadVisibleThumbnails();
  }

  function renderPrivateImgTag(fileId, alt) {
    const cached = state.photoDataMap[fileId];
    if (cached) {
      return '<img class="photo-img" data-private-id="' + escapeAttr(fileId) + '" src="' + cached + '" alt="' + escapeAttr(alt) + '" />';
    }
    return (
      '<div class="photo-skeleton" data-skeleton-for="' + escapeAttr(fileId) + '">載入中…</div>' +
      '<img class="photo-img hidden" data-private-id="' + escapeAttr(fileId) + '" alt="' + escapeAttr(alt) + '" />'
    );
  }

  /* ==========================================================================
   * Trash Panel (#7 — Restore & Permanent Delete Sheet + Drive)
   * ======================================================================== */

  function renderTrash() {
    const list = $('trash-list');
    const count = state.trash.length;
    $('trash-count-label').textContent = '垃圾桶共 ' + count + ' 篇紀錄';
    $('empty-trash-btn').classList.toggle('hidden', count === 0);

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
      const photoCount = (entry.photos || []).length;
      return (
        '<article class="trash-card">' +
          '<div class="entry-meta" style="margin-bottom:0">' +
            '<span class="entry-date">' + escapeHtml(entry.date.replace(/-/g, ' / ')) + '</span>' +
            '<span class="entry-author">' +
              '<span class="user-dot" style="background:' + escapeAttr(author.color) + '"></span>' +
              '<span>' + escapeHtml(author.name) + '</span>' +
              (photoCount > 0 ? '<span>· 📷 ' + photoCount + ' 張相</span>' : '') +
            '</span>' +
          '</div>' +
          '<h3 class="trash-card-title">' + escapeHtml(entry.title || '（無標題紀錄）') + '</h3>' +
          (entry.content ? '<p class="trash-card-excerpt">' + escapeHtml(entry.content) + '</p>' : '') +
          '<div class="trash-card-actions">' +
            '<button type="button" class="btn-md btn-secondary" data-trash-restore="' + escapeAttr(entry.id) + '">↩ 還原紀錄</button>' +
            '<button type="button" class="btn-md btn-danger-soft" data-trash-purge="' + escapeAttr(entry.id) + '">🗑 永久刪除</button>' +
          '</div>' +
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
  }

  async function restoreFromTrash(entryId) {
    showLoading('正在還原回憶…', '同步更新 Google Sheet 中');
    try {
      const res = await apiPost('restore_entry', { id: entryId });
      hideLoading();
      if (!res.ok) {
        showToast(res.message || '還原失敗');
        return;
      }
      state.trash = state.trash.filter(function (e) { return e.id !== entryId; });
      if (res.entry) {
        state.entries.unshift(res.entry);
        state.entries.sort(function (a, b) {
          if (a.date !== b.date) return b.date.localeCompare(a.date);
          return (b.createdAt || '').localeCompare(a.createdAt || '');
        });
      }
      renderAll();
      showToast('已還原至時間軸 ✨');
    } catch (err) {
      hideLoading();
      showToast('還原失敗：' + err.message);
    }
  }

  async function confirmPermanentDelete(entryId) {
    const entry = state.trash.find(function (e) { return e.id === entryId; });
    const photoCount = entry && entry.photos ? entry.photos.length : 0;
    const msg = photoCount > 0
      ? '⚠️ 確定要永久刪除這篇紀錄嗎？\n\n將會：\n1. 從 Google Sheet 永久刪除此行紀錄\n2. 將對應的 ' + photoCount + ' 張雲端相片（原圖及縮圖）移入 Google Drive 垃圾桶\n\n此動作無法在網頁內復原。'
      : '⚠️ 確定要從 Google Sheet 永久刪除這篇紀錄嗎？此動作無法復原。';

    if (!window.confirm(msg)) return;

    showLoading('正在永久刪除…', '正在移除 Google Sheet 紀錄與雲端相片');
    try {
      const res = await apiPost('permanent_delete_entry', { id: entryId });
      hideLoading();
      if (!res.ok) {
        showToast(res.message || '永久刪除失敗');
        return;
      }
      if (entry && entry.photos) {
        entry.photos.forEach(function (p) {
          delete state.photoDataMap[p.thumbId];
          delete state.photoDataMap[p.fullId];
        });
      }
      state.trash = state.trash.filter(function (e) { return e.id !== entryId; });
      renderAll();
      showToast('已徹底刪除紀錄與對應雲端相片');
    } catch (err) {
      hideLoading();
      showToast('永久刪除失敗：' + err.message);
    }
  }

  async function confirmEmptyTrash() {
    if (state.trash.length === 0) return;
    if (!window.confirm('⚠️ 確定要清空整個垃圾桶（共 ' + state.trash.length + ' 篇）嗎？\n\n所有垃圾桶內的 Google Sheet 紀錄及對應雲端相片都會被永久刪除！')) {
      return;
    }
    showLoading('正在清空垃圾桶…', '正在清理 Google Sheet 與雲端相片');
    try {
      const res = await apiPost('empty_trash', {});
      hideLoading();
      if (!res.ok) {
        showToast(res.message || '清空失敗');
        return;
      }
      state.trash = [];
      renderAll();
      showToast('已清空垃圾桶（共移除 ' + (res.deletedEntries || 0) + ' 篇紀錄）');
    } catch (err) {
      hideLoading();
      showToast('清空失敗：' + err.message);
    }
  }

  /* ==========================================================================
   * Settings Panel (#2 Cache Clear & #8 Config Sheet Editor)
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
  }

  async function saveSettingsConfig() {
    const coupleTitle = $('settings-title').value.trim();
    const anniversaryDate = $('settings-anniversary').value.trim();
    const user1Name = $('settings-u1-name').value.trim();
    const user1Color = $('settings-u1-color').value.trim();
    const user2Name = $('settings-u2-name').value.trim();
    const user2Color = $('settings-u2-color').value.trim();

    if (!coupleTitle) {
      showToast('請填寫 Log Book 標題');
      return;
    }

    showLoading('正在儲存設定…', '同步寫入 Google Sheet Config 分頁');
    try {
      const res = await apiPost('update_config', {
        coupleTitle: coupleTitle,
        anniversaryDate: anniversaryDate,
        user1Name: user1Name,
        user1Color: user1Color,
        user2Name: user2Name,
        user2Color: user2Color
      });
      hideLoading();
      if (!res.ok) {
        showToast(res.message || '儲存設定失敗');
        return;
      }
      state.user = res.user || state.user;
      state.meta = res.meta || state.meta;
      persistSession();
      renderHeader();
      renderAll();
      renderNextMilestoneBanner();
      showToast('設定已更新並寫入 Google Sheet ✨');
    } catch (err) {
      hideLoading();
      showToast('儲存失敗：' + err.message);
    }
  }

  /* ==========================================================================
   * Native PWA Web Push & Next Milestone Countdown (v2.2.0)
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
      $('push-prompt-modal').classList.remove('hidden');
    } catch (e) {}
  }

  function closePushPromptModal() {
    $('push-prompt-modal').classList.add('hidden');
    unlockBackgroundScroll();
  }

  function handlePushPromptEnable() {
    // 必須保持同步呼叫 togglePushSubscription，先符合 iOS Safari 用戶點擊手勢要求
    try { localStorage.setItem(PUSH_PROMPT_DISMISSED_KEY, '1'); } catch (e) {}
    $('push-prompt-modal').classList.add('hidden');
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

  function computeNextMilestone(anniversaryDate) {
    if (!anniversaryDate || !/^\d{4}-\d{2}-\d{2}$/.test(anniversaryDate)) return null;
    const parts = anniversaryDate.split('-').map(Number);
    const startUtc = Date.UTC(parts[0], parts[1] - 1, parts[2]);
    const now = new Date();
    const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());

    // 往後掃描最多 400 天，找出最近的週年紀念日或大日子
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
      const isLeap = (cy % 4 === 0 && cy % 100 !== 0) || (cy % 400 === 0);
      const dateLabel = cy + '/' + String(cm).padStart(2, '0') + '/' + String(cd).padStart(2, '0');

      const isAnniv = years >= 1 && (
        (cm === parts[1] && cd === parts[2]) ||
        (parts[1] === 2 && parts[2] === 29 && !isLeap && cm === 2 && cd === 28)
      );
      if (isAnniv) {
        return { offset: offset, dateLabel: dateLabel, label: '在一起第 ' + years + ' 週年紀念日', emoji: '💍' };
      }
      if (isMilestoneDayClient(daysTogether)) {
        return { offset: offset, dateLabel: dateLabel, label: '在一起第 ' + daysTogether + ' 日', emoji: '🎉' };
      }
    }
    return null;
  }

  function renderNextMilestoneBanner() {
    const el = $('settings-next-milestone');
    const next = computeNextMilestone(state.meta.anniversaryDate);
    if (!next) {
      el.classList.add('hidden');
      return;
    }
    const countdown = next.offset === 0
      ? '就是今日！💕'
      : (next.offset === 1 ? '聽日就到啦！' : '仲有 ' + next.offset + ' 天');
    el.textContent = next.emoji + ' 下一個大日子：' + next.label + '（' + next.dateLabel + ' · ' + countdown + '）';
    el.classList.remove('hidden');
  }

  async function refreshPushUi() {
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
      statusEl.textContent = '⚙️ 後端尚未填好 Cloudflare Worker 推播設定，請依照 PUSH_SETUP_GUIDE.md 完成後按右上角 ↻ 同步。';
      prefsGroup.classList.add('hidden');
      testBtn.classList.add('hidden');
      toggleBtn.disabled = true;
      toggleBtn.className = 'btn-lg btn-secondary';
      toggleBtn.textContent = '等待完成推播後端設定';
      return;
    }

    toggleBtn.disabled = false;

    try {
      const reg = state.swRegistration || await registerServiceWorker();
      const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
      state.pushSubscription = sub;

      if (Notification.permission === 'denied') {
        statusEl.textContent = '⛔ 你曾拒絕此網站的通知權限，請到手機「設定 → 通知 → Log Book」重新開啟。';
        prefsGroup.classList.add('hidden');
        testBtn.classList.add('hidden');
        toggleBtn.className = 'btn-lg btn-secondary';
        toggleBtn.textContent = '請於手機系統設定開啟通知權限';
        toggleBtn.disabled = true;
        return;
      }

      const res = await apiPost('get_push_status', { endpoint: sub ? sub.endpoint : '' });
      if (res.ok && res.prefs) {
        $('push-pref-entry').checked = Boolean(res.prefs.notifyNewEntry);
        $('push-pref-like').checked = Boolean(res.prefs.notifyLike);
        $('push-pref-anniv').checked = Boolean(res.prefs.notifyAnniversary);
        $('push-pref-discreet').checked = Boolean(res.prefs.discreetPreview);
      }

      if (sub && res.ok && res.subscribedThisDevice) {
        statusEl.textContent = '✅ 本裝置已開啟原生手機通知（帳號共 ' + (res.deviceCount || 1) + ' 部裝置接收中）。';
        prefsGroup.classList.remove('hidden');
        testBtn.classList.toggle('hidden', !state.devToolsUnlocked);
        toggleBtn.className = 'btn-lg btn-danger-outline';
        toggleBtn.textContent = '關閉本裝置手機通知';
      } else {
        statusEl.textContent = '尚未於本裝置開啟通知。開啟後，對方寫新回憶、派心心或紀念日當日／提前 7 日 & 1 日都會直接彈系統通知！';
        prefsGroup.classList.add('hidden');
        testBtn.classList.add('hidden');
        toggleBtn.className = 'btn-lg btn-primary';
        toggleBtn.textContent = '🔔 開啟本裝置手機通知';
      }
    } catch (err) {
      statusEl.textContent = '無法讀取推播狀態：' + err.message;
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
      refreshPushUi();
      showToast(state.devToolsUnlocked
        ? '🛠️ 已解鎖測試通知按鈕（重開 App 會自動隱藏）'
        : '已隱藏測試通知按鈕');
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
    if (state.pushSubscription) {
      // 取消訂閱
      showLoading('正在關閉通知…', '正在移除本裝置的推播訂閱');
      try {
        const endpoint = state.pushSubscription.endpoint;
        await apiPost('delete_push_sub', { endpoint: endpoint });
        await state.pushSubscription.unsubscribe();
        state.pushSubscription = null;
        hideLoading();
        await refreshPushUi();
        showToast('已關閉本裝置手機通知');
      } catch (err) {
        hideLoading();
        showToast('關閉失敗：' + err.message);
      }
      return;
    }

    // 開啟訂閱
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

      const appServerKey = urlBase64ToUint8Array(state.meta.vapidPublicKey);
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey
      });
      state.pushSubscription = sub;

      const deviceLabel = isIosDevice() ? 'iPhone / iPad' : (/Android/i.test(navigator.userAgent) ? 'Android 手機' : '電腦瀏覽器');
      const res = await apiPost('save_push_sub', {
        subscription: sub.toJSON(),
        deviceLabel: deviceLabel,
        prefs: readPushPrefsFromUi()
      });

      hideLoading();
      if (!res.ok) {
        showToast(res.message || '儲存推播訂閱失敗');
        return;
      }
      await refreshPushUi();
      showToast('已成功開啟本裝置手機通知 🔔');
    } catch (err) {
      hideLoading();
      showToast('開啟通知失敗：' + err.message);
    }
  }

  async function savePushPreferences() {
    if (!state.pushSubscription) return;
    try {
      const res = await apiPost('update_push_prefs', {
        endpoint: state.pushSubscription.endpoint,
        prefs: readPushPrefsFromUi()
      });
      if (res.ok) {
        showToast('已更新通知偏好 ✨');
      }
    } catch (err) {
      showToast('更新通知偏好失敗：' + err.message);
    }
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
    el.textContent = '目前手機本機已快取 ' + count + ' 個私密相片檔（縮圖／原圖），清除後不影響雲端原圖，亦不會登出。';
  }

  async function clearLocalPhotoCache() {
    if (!window.confirm('確定要清除手機本機的相片快取嗎？（雲端相片不會受影響，之後瀏覽會自動重新從 Drive 載入）')) {
      return;
    }
    showLoading('正在清除相片快取…', '清空本機 IndexedDB 快取中');
    try {
      state.photoDataMap = {};
      state.inFlightIds.clear();
      if (window.PhotoCache) {
        await window.PhotoCache.clearAll();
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
   * Optimized Mode 2: Private Thumbnail Loader + IndexedDB Cache
   * ======================================================================== */

  async function loadVisibleThumbnails() {
    const imgs = document.querySelectorAll('img[data-private-id]');
    const missingIds = [];

    imgs.forEach(function (img) {
      const id = img.getAttribute('data-private-id');
      if (!id) return;
      if (state.photoDataMap[id]) {
        applyPhotoToDom(id, state.photoDataMap[id]);
      } else if (!state.inFlightIds.has(id) && missingIds.indexOf(id) === -1) {
        missingIds.push(id);
      }
    });

    if (missingIds.length === 0) return;

    const needRemote = [];
    for (let i = 0; i < missingIds.length; i++) {
      const id = missingIds[i];
      state.inFlightIds.add(id);
      const cached = window.PhotoCache ? await window.PhotoCache.get(id) : null;
      if (cached) {
        state.photoDataMap[id] = cached;
        state.inFlightIds.delete(id);
        applyPhotoToDom(id, cached);
      } else {
        needRemote.push(id);
      }
    }

    for (let start = 0; start < needRemote.length; start += PHOTO_BATCH_SIZE) {
      const batch = needRemote.slice(start, start + PHOTO_BATCH_SIZE);
      try {
        const res = await apiPost('get_photo_batch', { fileIds: batch });
        if (res.ok && res.photos) {
          Object.keys(res.photos).forEach(function (id) {
            const dataUrl = res.photos[id];
            state.photoDataMap[id] = dataUrl;
            applyPhotoToDom(id, dataUrl);
            if (window.PhotoCache) {
              window.PhotoCache.set(id, dataUrl);
            }
          });
        }
      } catch (err) {
        // Retry on refresh
      } finally {
        batch.forEach(function (id) { state.inFlightIds.delete(id); });
      }
    }
  }

  function applyPhotoToDom(fileId, dataUrl) {
    document.querySelectorAll('img[data-private-id="' + CSS.escape(fileId) + '"]').forEach(function (img) {
      img.src = dataUrl;
      img.classList.remove('hidden');
    });
    document.querySelectorAll('[data-skeleton-for="' + CSS.escape(fileId) + '"]').forEach(function (skel) {
      skel.remove();
    });
  }

  /* ==========================================================================
   * Lightbox Viewer (#5 Manual HD Original Button + #9 Loading Pop-up)
   * ======================================================================== */

  async function openLightbox(entryId, photoIndex) {
    const entry = state.entries.find(function (e) { return e.id === entryId; });
    if (!entry || !entry.photos || !entry.photos.length) return;
    state.lightboxEntry = entry;
    state.lightboxIndex = Math.max(0, Math.min(photoIndex, entry.photos.length - 1));
    $('lightbox-modal').classList.remove('hidden');
    await renderLightboxPhoto();
  }

  function stepLightbox(delta) {
    if (!state.lightboxEntry) return;
    const len = state.lightboxEntry.photos.length;
    state.lightboxIndex = (state.lightboxIndex + delta + len) % len;
    renderLightboxPhoto();
  }

  async function renderLightboxPhoto() {
    const entry = state.lightboxEntry;
    const photos = entry.photos;
    const photo = photos[state.lightboxIndex];
    const author = resolveUserDisplay(entry.authorEmail, entry.authorName);

    $('lightbox-meta').textContent =
      entry.date.replace(/-/g, ' / ') + ' · ' + author.name +
      (entry.location ? ' · ' + entry.location : '') +
      ' (' + (state.lightboxIndex + 1) + ' / ' + photos.length + ')';

    $('lightbox-caption').textContent = [entry.title, entry.content].filter(Boolean).join(' — ');

    const nav = $('lightbox-nav');
    if (photos.length > 1) {
      nav.innerHTML =
        '<button type="button" class="btn-sm btn-lightbox" id="lb-prev">← 上一張</button>' +
        '<button type="button" class="btn-sm btn-lightbox" id="lb-next">下一張 →</button>';
      $('lb-prev').addEventListener('click', function () { stepLightbox(-1); });
      $('lb-next').addEventListener('click', function () { stepLightbox(1); });
    } else {
      nav.innerHTML = '';
    }

    const imgEl = $('lightbox-img');
    const badgeEl = $('lightbox-hd-badge');
    const loadHdBtn = $('lightbox-load-hd-btn');
    const dlEl = $('lightbox-download');

    // 先檢查高清原圖是否已在本機快取（如已快取直接顯示原圖，免重下載）
    let fullUrl = state.photoDataMap[photo.fullId];
    if (!fullUrl && window.PhotoCache) {
      fullUrl = await window.PhotoCache.get(photo.fullId);
    }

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

    // 預設先顯示輕量縮圖，由用戶按「✨ 載入高清原圖」決定是否下載原圖
    const thumbUrl = state.photoDataMap[photo.thumbId];
    if (thumbUrl) {
      imgEl.src = thumbUrl;
    }
    badgeEl.textContent = '目前顯示快速縮圖';
    loadHdBtn.classList.remove('hidden');
    dlEl.classList.add('hidden');
  }

  async function loadCurrentLightboxFullPhoto() {
    const entry = state.lightboxEntry;
    if (!entry) return;
    const photo = entry.photos[state.lightboxIndex];
    if (!photo || !photo.fullId) return;

    const entryIdSnap = entry.id;
    const idxSnap = state.lightboxIndex;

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

      if (!state.lightboxEntry || state.lightboxEntry.id !== entryIdSnap || state.lightboxIndex !== idxSnap) {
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

  function closeLightbox() {
    state.lightboxEntry = null;
    $('lightbox-modal').classList.add('hidden');
  }

  /* ==========================================================================
   * Composer Modal (#1 Publish Loading Pop-up + #3 Fixed Date Layout)
   * ======================================================================== */

  function openComposer(entryId) {
    state.editingId = entryId;
    state.draftNewFiles = [];
    $('composer-submit-btn').disabled = false;

    if (entryId) {
      const entry = state.entries.find(function (e) { return e.id === entryId; });
      if (!entry) return;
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
      $('composer-heading').textContent = '新增生活紀錄';
      $('composer-submit-btn').textContent = '發佈';
      state.draftExistingPhotos = [];
      restoreDraftFromStorage();
    }

    renderMoodPicker();
    renderComposerPreviews();
    $('composer-modal').classList.remove('hidden');
  }

  function closeComposer() {
    if (state.isSubmitting) return;
    $('composer-modal').classList.add('hidden');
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
    const totalNew = state.draftNewFiles.length;

    showLoading(
      isEdit ? '正在儲存修改…' : '正在發佈回憶…',
      totalNew > 0 ? '準備處理 ' + totalNew + ' 張相片' : '正在寫入私人 Google Sheet…',
      totalNew > 0 ? 8 : 50
    );

    try {
      const uploadedPhotos = state.draftExistingPhotos.slice();

      for (let i = 0; i < totalNew; i++) {
        const item = state.draftNewFiles[i];
        const pctStart = Math.round(((i + 0.3) / (totalNew + 1)) * 100);
        showLoading(
          isEdit ? '正在儲存修改…' : '正在發佈回憶…',
          '正在私人上傳第 ' + (i + 1) + ' / ' + totalNew + ' 張相片至 Google Drive…',
          pctStart
        );

        const prepared = await window.ImageUtils.preparePhotoForUpload(item.file, qualityMode);
        const uploadRes = await apiPost('upload_photo', {
          fileName: prepared.fileName,
          mimeType: prepared.mimeType,
          fullBase64: prepared.fullDataUrl,
          thumbBase64: prepared.thumbDataUrl
        });

        if (!uploadRes.ok || !uploadRes.photo) {
          throw new Error(uploadRes.message || '相片上傳失敗');
        }

        uploadedPhotos.push(uploadRes.photo);

        state.photoDataMap[uploadRes.photo.thumbId] = prepared.thumbDataUrl;
        if (window.PhotoCache) {
          window.PhotoCache.set(uploadRes.photo.thumbId, prepared.thumbDataUrl);
        }

        showLoading(
          isEdit ? '正在儲存修改…' : '正在發佈回憶…',
          '已完成上傳第 ' + (i + 1) + ' / ' + totalNew + ' 張相片',
          Math.round(((i + 1) / (totalNew + 1)) * 100)
        );
      }

      showLoading(
        isEdit ? '正在儲存修改…' : '正在發佈回憶…',
        '正在寫入私人 Google Sheet…',
        92
      );

      const payload = {
        date: date,
        location: location,
        title: title,
        content: content,
        mood: state.draftMood,
        tags: tags,
        photos: uploadedPhotos
      };

      let saveRes;
      if (state.editingId) {
        payload.id = state.editingId;
        saveRes = await apiPost('update_entry', payload);
      } else {
        saveRes = await apiPost('create_entry', payload);
      }

      if (!saveRes.ok || !saveRes.entry) {
        throw new Error(saveRes.message || '儲存紀錄失敗');
      }

      if (state.editingId) {
        const idx = state.entries.findIndex(function (e) { return e.id === state.editingId; });
        if (idx !== -1) state.entries[idx] = saveRes.entry;
      } else {
        state.entries.unshift(saveRes.entry);
        localStorage.removeItem(DRAFT_KEY);
      }

      state.entries.sort(function (a, b) {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        return (b.createdAt || '').localeCompare(a.createdAt || '');
      });

      state.draftNewFiles.forEach(function (f) { URL.revokeObjectURL(f.previewUrl); });
      state.draftNewFiles = [];
      state.isSubmitting = false;
      hideLoading();
      closeComposer();
      renderAll();
      showToast(isEdit ? '已儲存修改 ✨' : '已發佈並同步至 Google Sheet 💕');
    } catch (err) {
      state.isSubmitting = false;
      $('composer-submit-btn').disabled = false;
      hideLoading();
      showToast('發佈失敗：' + err.message);
    }
  }

  /* ==========================================================================
   * Like & Soft-Delete (Move to Trash)
   * ======================================================================== */

  async function toggleLike(entryId) {
    const entry = state.entries.find(function (e) { return e.id === entryId; });
    if (!entry || !state.user) return;

    const myEmail = state.user.email.toLowerCase();
    const prev = (entry.likedBy || []).slice();
    const idx = prev.indexOf(myEmail);
    entry.likedBy = idx === -1 ? prev.concat([myEmail]) : prev.filter(function (e) { return e !== myEmail; });
    renderTimeline();

    try {
      const res = await apiPost('toggle_like', { id: entryId });
      if (res.ok && Array.isArray(res.likedBy)) {
        entry.likedBy = res.likedBy;
        renderTimeline();
      }
    } catch (err) {
      entry.likedBy = prev;
      renderTimeline();
    }
  }

  async function confirmSoftDeleteEntry(entryId) {
    if (!window.confirm('確定要將呢篇回憶移入垃圾桶嗎？（之後可於「垃圾桶」分頁還原或永久刪除）')) {
      return;
    }
    showLoading('正在移入垃圾桶…', '更新 Google Sheet 狀態中');
    try {
      const res = await apiPost('delete_entry', { id: entryId });
      hideLoading();
      if (!res.ok) {
        showToast(res.message || '移入垃圾桶失敗');
        return;
      }
      const target = state.entries.find(function (e) { return e.id === entryId; });
      state.entries = state.entries.filter(function (e) { return e.id !== entryId; });
      if (target) {
        state.trash.unshift(target);
      }
      renderAll();
      showToast('已移入垃圾桶，可隨時還原或永久刪除');
    } catch (err) {
      hideLoading();
      showToast('刪除失敗：' + err.message);
    }
  }

  /* ==========================================================================
   * Utilities
   * ======================================================================== */

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.add('hidden');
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
