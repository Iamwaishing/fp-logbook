/**
 * ============================================================================
 * Couple Log Book — 主應用程式邏輯 (GitHub Pages + 優化版模式二)
 * ============================================================================
 */
(function () {
  const SESSION_KEY = 'couple_logbook_session_v1';
  const DRAFT_KEY = 'couple_logbook_draft_v1';
  const MOODS = ['🥰', '✨', '😋', '☕', '🌿', '🎉', '😴', '🥹'];
  const PHOTO_BATCH_SIZE = 6;

  const cfg = window.LOGBOOK_CONFIG || {};

  // Application State
  const state = {
    sessionToken: null,
    user: null,
    meta: { coupleTitle: cfg.FALLBACK_TITLE || 'Our Log Book', anniversaryDate: '', users: [] },
    entries: [],
    activeTab: 'timeline',
    authorFilter: 'all',
    tagFilter: 'all',
    searchQuery: '',
    photoDataMap: {}, // fileId -> dataUrl (in-memory for current session)
    inFlightIds: new Set(),
    // Composer
    editingId: null,
    draftMood: '🥰',
    draftExistingPhotos: [], // [{ fullId, thumbId, mimeType, name }]
    draftNewFiles: [],       // [{ file, previewUrl }]
    isSubmitting: false,
    // Lightbox
    lightboxEntry: null,
    lightboxIndex: 0
  };

  // DOM Shortcuts
  const $ = function (id) { return document.getElementById(id); };

  /* ==========================================================================
   * Initialization
   * ======================================================================== */

  function init() {
    $('login-brand-title').textContent = cfg.FALLBACK_TITLE || 'Our Log Book';
    bindEvents();
    renderMoodPicker();

    if (!isConfigured()) {
      $('setup-notice').classList.remove('hidden');
      return;
    }

    initGoogleSignInButton();
    tryRestoreSession();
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
    $('tab-timeline').addEventListener('click', function () { setActiveTab('timeline'); });
    $('tab-gallery').addEventListener('click', function () { setActiveTab('gallery'); });
    $('toggle-search-btn').addEventListener('click', toggleSearchDrawer);
    $('search-input').addEventListener('input', function (e) {
      state.searchQuery = e.target.value.trim().toLowerCase();
      renderTimeline();
    });
    $('refresh-btn').addEventListener('click', function () { fetchBootstrap(true); });
    $('logout-btn').addEventListener('click', logout);
    $('fab-new-entry').addEventListener('click', function () { openComposer(null); });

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
   * Backend API Client (CORS-safe text/plain JSON POST for Apps Script)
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
      throw new Error('後端回應格式異常，請確認 Apps Script 已正確部署為「任何人」存取。');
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
      persistSession();
      renderHeader();
      renderAll();
      if (showToastMsg) showToast('已同步最新內容 ✨');
    } catch (err) {
      if (state.sessionToken) {
        showToast('同步失敗：' + err.message);
      }
    }
  }

  /* ==========================================================================
   * Header & Navigation Rendering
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
      $('header-user-dot').style.backgroundColor = state.user.color || '#E57C98';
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
    $('tab-timeline').classList.toggle('active', tab === 'timeline');
    $('tab-gallery').classList.toggle('active', tab === 'gallery');
    $('panel-timeline').classList.toggle('hidden', tab !== 'timeline');
    $('panel-gallery').classList.toggle('hidden', tab !== 'gallery');
    loadVisibleThumbnails();
  }

  function toggleSearchDrawer() {
    const drawer = $('search-drawer');
    drawer.classList.toggle('hidden');
    if (!drawer.classList.contains('hidden')) {
      $('search-input').focus();
    }
  }

  /* ==========================================================================
   * Timeline & Gallery Rendering
   * ======================================================================== */

  function renderAll() {
    renderAuthorFilterPills();
    renderTagChips();
    renderTimeline();
    renderGallery();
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
        const hay = [e.title, e.content, e.location, (e.tags || []).join(' '), e.authorName, e.date].join(' ').toLowerCase();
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
              '<button type="button" class="like-btn" data-action="like" data-id="' + escapeAttr(entry.id) + '">' +
                (iLiked ? '❤️' : '🤍') + (likedBy.length > 0 ? ' <span>' + likedBy.length + '</span>' : '') +
              '</button>' +
              '<button type="button" data-action="edit" data-id="' + escapeAttr(entry.id) + '">編輯</button>' +
              '<button type="button" class="del-btn" data-action="delete" data-id="' + escapeAttr(entry.id) + '">刪除</button>' +
            '</div>' +
          '</div>' +
        '</article>'
      );
    }).join('');

    // Wire up clicks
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
      btn.addEventListener('click', function () { confirmDeleteEntry(btn.getAttribute('data-id')); });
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
   * Optimized Mode 2: Private Thumbnail Batch Loader + IndexedDB Cache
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

    // Step 1: Check IndexedDB local cache first (0ms instant hit)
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

    // Step 2: Fetch remaining private thumbnails in small fast batches from Apps Script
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
        // Silently allow retry on refresh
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
   * Lightbox Viewer (Instant Thumb -> Seamless Private Full-Res Upgrade)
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
        '<button type="button" class="lightbox-btn" id="lb-prev">← 上一張</button>' +
        '<button type="button" class="lightbox-btn" id="lb-next">下一張 →</button>';
      $('lb-prev').addEventListener('click', function () { stepLightbox(-1); });
      $('lb-next').addEventListener('click', function () { stepLightbox(1); });
    } else {
      nav.innerHTML = '';
    }

    const imgEl = $('lightbox-img');
    const badgeEl = $('lightbox-hd-badge');
    const dlEl = $('lightbox-download');
    dlEl.classList.add('hidden');

    // 1. Show cached thumbnail immediately so there is zero blank delay
    const thumbUrl = state.photoDataMap[photo.thumbId];
    if (thumbUrl) {
      imgEl.src = thumbUrl;
    }

    // 2. Check cache or fetch 100% private full-resolution photo from Drive
    const currentIdxSnapshot = state.lightboxIndex;
    const currentEntrySnapshot = entry.id;
    let fullUrl = state.photoDataMap[photo.fullId];
    if (!fullUrl && window.PhotoCache) {
      fullUrl = await window.PhotoCache.get(photo.fullId);
    }

    if (fullUrl) {
      state.photoDataMap[photo.fullId] = fullUrl;
      imgEl.src = fullUrl;
      badgeEl.textContent = '🔒 已載入私人高清原圖';
      dlEl.href = fullUrl;
      dlEl.download = photo.name || 'logbook-photo.jpg';
      dlEl.classList.remove('hidden');
      return;
    }

    badgeEl.textContent = '🔒 正在從你的私人 Google Drive 載入高清原圖…';
    try {
      const res = await apiPost('get_full_photo', { fileId: photo.fullId });
      if (!state.lightboxEntry || state.lightboxEntry.id !== currentEntrySnapshot || state.lightboxIndex !== currentIdxSnapshot) {
        return; // User switched photo or closed lightbox
      }
      if (res.ok && res.dataUrl) {
        state.photoDataMap[photo.fullId] = res.dataUrl;
        if (window.PhotoCache) {
          window.PhotoCache.set(photo.fullId, res.dataUrl);
        }
        imgEl.src = res.dataUrl;
        const sizeMb = res.size ? ' (' + (res.size / (1024 * 1024)).toFixed(2) + ' MB)' : '';
        badgeEl.textContent = '🔒 私人高清原圖' + sizeMb;
        dlEl.href = res.dataUrl;
        dlEl.download = res.name || photo.name || 'logbook-photo.jpg';
        dlEl.classList.remove('hidden');
      } else {
        badgeEl.textContent = '暫時顯示縮圖（無法讀取原圖）';
      }
    } catch (err) {
      badgeEl.textContent = '暫時顯示縮圖';
    }
  }

  function closeLightbox() {
    state.lightboxEntry = null;
    $('lightbox-modal').classList.add('hidden');
  }

  /* ==========================================================================
   * Composer Modal (Create / Edit + Sequential Private Photo Upload)
   * ======================================================================== */

  function openComposer(entryId) {
    state.editingId = entryId;
    state.draftNewFiles = [];
    $('upload-progress-box').classList.add('hidden');
    $('composer-submit-btn').disabled = false;

    if (entryId) {
      const entry = state.entries.find(function (e) { return e.id === entryId; });
      if (!entry) return;
      $('composer-heading').textContent = '編輯生活紀錄';
      $('composer-submit-btn').textContent = '儲存修改';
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
    const progressBox = $('upload-progress-box');
    const progressText = $('upload-progress-text');
    const progressFill = $('upload-progress-fill');
    progressBox.classList.remove('hidden');

    try {
      const uploadedPhotos = state.draftExistingPhotos.slice();
      const totalNew = state.draftNewFiles.length;

      // 逐張處理並私人上傳至 Google Drive，避免單次請求過大
      for (let i = 0; i < totalNew; i++) {
        const item = state.draftNewFiles[i];
        progressText.textContent = '正在處理並私人上傳第 ' + (i + 1) + ' / ' + totalNew + ' 張相片…';
        progressFill.style.width = Math.round(((i + 0.35) / (totalNew + 1)) * 100) + '%';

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

        // 即時將縮圖放入本地快取，發佈後免重新下載秒開
        state.photoDataMap[uploadRes.photo.thumbId] = prepared.thumbDataUrl;
        if (window.PhotoCache) {
          window.PhotoCache.set(uploadRes.photo.thumbId, prepared.thumbDataUrl);
        }

        progressFill.style.width = Math.round(((i + 1) / (totalNew + 1)) * 100) + '%';
      }

      progressText.textContent = '正在寫入私人 Google Sheet…';
      progressFill.style.width = '92%';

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

      progressFill.style.width = '100%';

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
      closeComposer();
      renderAll();
      showToast(state.editingId ? '已儲存修改 ✨' : '已發佈並同步至 Google Sheet 💕');
    } catch (err) {
      state.isSubmitting = false;
      $('composer-submit-btn').disabled = false;
      progressBox.classList.add('hidden');
      showToast('發佈失敗：' + err.message);
    }
  }

  /* ==========================================================================
   * Like & Soft-Delete Actions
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

  async function confirmDeleteEntry(entryId) {
    if (!window.confirm('確定要刪除呢篇回憶嗎？（系統會保留於 Google Sheet 作為軟刪除備份，日後仍可救回）')) {
      return;
    }
    try {
      const res = await apiPost('delete_entry', { id: entryId });
      if (!res.ok) {
        showToast(res.message || '刪除失敗');
        return;
      }
      state.entries = state.entries.filter(function (e) { return e.id !== entryId; });
      renderAll();
      showToast('已隱藏該篇紀錄（Google Sheet 仍保留備份）');
    } catch (err) {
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
