(() => {
  'use strict';

  const {
    ext,
    formatTime,
    extractVideoInfoFromUrl,
    safeSendMessage
  } = globalThis.YTWL_UTILS;

  const OUTER_CARD_SELECTORS = [
    'ytd-rich-item-renderer',
    'ytd-rich-grid-media',
    'ytd-video-renderer',
    'ytd-compact-video-renderer',
    'ytd-grid-video-renderer',
    'ytd-playlist-video-renderer',
    'ytd-playlist-panel-video-renderer',
    'ytd-reel-item-renderer',
    'yt-lockup-view-model',
    'ytm-shorts-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2',
    'ytm-video-with-context-renderer',
    'ytd-video-preview'
  ].join(', ');

  const CARD_SELECTORS = `${OUTER_CARD_SELECTORS}, ytd-thumbnail`;

  const NON_VIDEO_INTERACTIVE_SELECTORS = [
    'button',
    'yt-icon-button',
    '#menu',
    'ytd-menu-renderer',
    'a[href^="/@"]',
    'a[href^="/channel/"]',
    'a[href^="/c/"]',
    'a[href^="/user/"]',
    'a[href^="/playlist"]'
  ].join(', ');

  const VIDEO_LINK_IN_CARD_SELECTORS = [
    'a#thumbnail[href]',
    'a#media-container-link[href]',
    'a#video-title-link[href]',
    'a#video-title[href]',
    'a.yt-lockup-view-model__content-image[href]',
    'a.yt-lockup-metadata-view-model__title[href]',
    'a[href*="/watch?v="]',
    'a[href*="/shorts/"]',
    'a[href*="/live/"]'
  ].join(', ');

  let suppressMiddleClickUntil = 0;
  let lastHandledGesture = { videoId: '', time: 0 };

  let currentVideoId = '';
  let isCurrentVideoInList = false;
  let isCurrentVideoPriority = false;
  let activePendingResumeSeconds = 0;
  let activePendingRewindSeconds = 10;
  let hasAppliedResumeSeek = false;
  let lastReportedTime = -1;
  let boundVideoElement = null;
  let progressIntervalId = null;
  let resumeCheckIntervalId = null;
  let lastKnownUrl = location.href;

  let currentSettings = {
    rewindSeconds: 10,
    themeMode: 'dark',
    accentColor: '#e60023',
    language: 'auto'
  };

  function getActiveLangCode() {
    const i18n = globalThis.YTWL_I18N;
    if (!i18n) return 'en';
    return i18n.resolveLanguage(currentSettings.language);
  }

  function t(key, vars = {}) {
    const i18n = globalThis.YTWL_I18N;
    if (!i18n) return key;
    return i18n.translate(getActiveLangCode(), key, vars);
  }

  function applySettingsToDom() {
    const i18n = globalThis.YTWL_I18N;
    const langCode = getActiveLangCode();
    const isRtl = Boolean(i18n?.getLanguageMeta(langCode)?.rtl);
    const dir = isRtl ? 'rtl' : 'ltr';

    const container = document.getElementById('yt-wl-toast-container');
    if (container) {
      container.style.setProperty('--yt-wl-accent', currentSettings.accentColor || '#e60023');
      container.setAttribute('dir', dir);
    }
    const bar = document.getElementById('yt-wl-watch-bar');
    if (bar) {
      bar.style.setProperty('--yt-wl-accent', currentSettings.accentColor || '#e60023');
      bar.setAttribute('dir', dir);
    }
  }

  async function loadInitialSettings() {
    try {
      const store = await ext.storage.local.get('watchLaterSettings');
      if (store?.watchLaterSettings) {
        currentSettings = { ...currentSettings, ...store.watchLaterSettings };
      }
    } catch {
      // Ignore storage errors
    }
    applySettingsToDom();
    renderWatchBarState();
  }

  function parseDurationText(text) {
    if (!text) return 0;
    const match = text.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
    if (!match) return 0;
    const hours = Number(match[1] || 0);
    const minutes = Number(match[2] || 0);
    const seconds = Number(match[3] || 0);
    if ([hours, minutes, seconds].some((n) => Number.isNaN(n))) return 0;
    return hours * 3600 + minutes * 60 + seconds;
  }

  function getElementFromEventTarget(target) {
    if (!target) return null;
    if (target instanceof Element) return target;
    if (target.parentElement) return target.parentElement;
    return null;
  }

  function extractTextFromSelectors(root, selectors) {
    if (!root) return '';
    for (const selector of selectors) {
      const el = root.querySelector(selector);
      const txt = el?.textContent?.trim();
      if (txt) return txt;
    }
    return '';
  }

  function extractCardMetadata(anchor, cardRoot) {
    const scope = cardRoot || anchor?.parentElement;

    let title = extractTextFromSelectors(scope, [
      '#video-title',
      '#video-title-link',
      'a.yt-lockup-metadata-view-model__title',
      'a.yt-lockup-metadata-view-model-wiz__title',
      '.yt-lockup-metadata-view-model__heading-reset',
      '.yt-lockup-metadata-view-model-wiz__heading-reset',
      'h3 a',
      'h3 span',
      '.shortsLockupViewModelHostMetadataTitle span'
    ]);

    if (!title && scope) {
      const titledEl = scope.querySelector('#video-title[title], #video-title-link[title], h3[title]');
      title = titledEl?.getAttribute('title')?.trim() || '';
    }

    // Never fall back to aria-label here because YouTube appends duration/author/views text to it.
    // Leaving title empty lets background.js fetch the exact clean title via oEmbed.
    if (!title && anchor) {
      title = anchor.getAttribute('title')?.trim() || '';
    }

    const channel = extractTextFromSelectors(scope, [
      'ytd-channel-name #text',
      'ytd-channel-name a',
      '#channel-name #text',
      '#byline-container #text',
      '.yt-content-metadata-view-model__metadata-row a',
      '.yt-content-metadata-view-model-wiz__metadata-row a',
      'a[href^="/@"]',
      'a[href^="/channel/"]'
    ]);

    const durationText = extractTextFromSelectors(scope, [
      'ytd-thumbnail-overlay-time-status-renderer #text',
      'ytd-thumbnail-overlay-time-status-renderer .badge-shape-wiz__text',
      'yt-thumbnail-badge-view-model .yt-badge-shape__text',
      'yt-thumbnail-badge-view-model .yt-badge-shape-wiz__text',
      'badge-shape .yt-badge-shape__text',
      '.yt-badge-shape__text',
      '.yt-badge-shape-wiz__text',
      '.badge-shape-wiz__text',
      '.ytBadgeShapeText'
    ]);

    return {
      title,
      channel,
      durationSeconds: parseDurationText(durationText)
    };
  }

  /**
   * Resolves a YouTube video link & card metadata from an event target.
   * Returns null if the user clicked outside a video link/card (e.g. channel link or button).
   */
  function findVideoCardTarget(rawTarget) {
    const el = getElementFromEventTarget(rawTarget);
    if (!el) return null;

    // Do not hijack clicks on channel links or menu buttons inside a card
    const nonVideoInteractive = el.closest(NON_VIDEO_INTERACTIVE_SELECTORS);
    if (nonVideoInteractive && !nonVideoInteractive.matches('a#thumbnail, a#video-title-link, a#video-title')) {
      const directAnchor = el.closest('a[href]');
      if (!directAnchor || !extractVideoInfoFromUrl(directAnchor.href)) {
        return null;
      }
    }

    const directAnchor = el.closest('a[href]');
    if (directAnchor) {
      const info = extractVideoInfoFromUrl(directAnchor.href);
      if (info) {
        const cardRoot =
          directAnchor.closest(OUTER_CARD_SELECTORS) ||
          directAnchor.closest(CARD_SELECTORS);
        return {
          ...info,
          ...extractCardMetadata(directAnchor, cardRoot)
        };
      }
    }

    const cardRoot = el.closest(OUTER_CARD_SELECTORS) || el.closest(CARD_SELECTORS);
    if (!cardRoot) return null;

    const candidateAnchors = cardRoot.querySelectorAll(VIDEO_LINK_IN_CARD_SELECTORS);
    for (const anchor of candidateAnchors) {
      const info = extractVideoInfoFromUrl(anchor.href);
      if (info) {
        return {
          ...info,
          ...extractCardMetadata(anchor, cardRoot)
        };
      }
    }

    return null;
  }

  function ensureToastContainer() {
    let container = document.getElementById('yt-wl-toast-container');
    if (!container && document.body) {
      container = document.createElement('div');
      container.id = 'yt-wl-toast-container';
      container.style.setProperty('--yt-wl-accent', currentSettings.accentColor || '#e60023');
      const langCode = getActiveLangCode();
      container.setAttribute('dir', globalThis.YTWL_I18N?.getLanguageMeta(langCode)?.rtl ? 'rtl' : 'ltr');
      document.body.appendChild(container);
    }
    return container;
  }

  function showToast({ status, title, variant = 'success', undoVideoId = '' }) {
    const container = ensureToastContainer();
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `yt-wl-toast yt-wl-toast--${variant}`;

    const badge = document.createElement('div');
    badge.className = 'yt-wl-toast__badge';
    badge.textContent = variant === 'info' ? '↺' : variant === 'muted' ? '•' : '+';

    const body = document.createElement('div');
    body.className = 'yt-wl-toast__body';

    const statusEl = document.createElement('div');
    statusEl.className = 'yt-wl-toast__status';
    statusEl.textContent = status;

    body.appendChild(statusEl);

    if (title) {
      const titleEl = document.createElement('div');
      titleEl.className = 'yt-wl-toast__title';
      titleEl.textContent = title;
      body.appendChild(titleEl);
    }

    toast.appendChild(badge);
    toast.appendChild(body);

    if (undoVideoId) {
      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'yt-wl-toast__undo';
      undoBtn.textContent = t('undoBtn');
      undoBtn.addEventListener('click', async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        await safeSendMessage({
          type: 'REMOVE_VIDEO',
          payload: { videoId: undoVideoId }
        });
        toast.remove();
      });
      toast.appendChild(undoBtn);
    }

    container.appendChild(toast);
    requestAnimationFrame(() => {
      toast.classList.add('yt-wl-toast--visible');
    });

    setTimeout(() => {
      toast.classList.remove('yt-wl-toast--visible');
      setTimeout(() => toast.remove(), 220);
    }, 3200);
  }

  async function addVideoFromCard(videoData) {
    const now = Date.now();
    if (
      lastHandledGesture.videoId === videoData.videoId &&
      now - lastHandledGesture.time < 400
    ) {
      return;
    }
    lastHandledGesture = { videoId: videoData.videoId, time: now };

    const res = await safeSendMessage({
      type: 'ADD_VIDEO',
      payload: {
        url: videoData.canonicalUrl,
        videoId: videoData.videoId,
        title: videoData.title,
        channel: videoData.channel,
        durationSeconds: videoData.durationSeconds
      }
    });

    if (!res || !res.ok) return;

    if (res.alreadyExists) {
      showToast({
        status: t('toastAlreadyInList'),
        title: res.item?.title || videoData.title || t('fallbackTitle'),
        variant: 'muted'
      });
    } else {
      showToast({
        status: t('toastAdded'),
        title: res.item?.title || videoData.title || t('fallbackTitle'),
        variant: 'success',
        undoVideoId: videoData.videoId
      });
    }
  }

  function suppressEvent(e) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  }

  function getEventTargetNode(e) {
    if (typeof e.composedPath === 'function') {
      const path = e.composedPath();
      if (path && path.length > 0) return path[0];
    }
    return e.target;
  }

  // Capture Shift + Middle-click before YouTube or browser opens a tab / starts autoscroll
  window.addEventListener(
    'mousedown',
    (e) => {
      if (e.button !== 1 || !e.shiftKey) return;
      const targetVideo = findVideoCardTarget(getEventTargetNode(e));
      if (!targetVideo) return;

      suppressMiddleClickUntil = Date.now() + 1500;
      suppressEvent(e);
      addVideoFromCard(targetVideo);
    },
    true
  );

  window.addEventListener(
    'mouseup',
    (e) => {
      if (e.button !== 1) return;
      if (Date.now() <= suppressMiddleClickUntil) {
        suppressEvent(e);
      }
    },
    true
  );

  window.addEventListener(
    'auxclick',
    (e) => {
      if (e.button !== 1) return;
      if (Date.now() <= suppressMiddleClickUntil) {
        suppressEvent(e);
        return;
      }
      if (e.shiftKey) {
        const targetVideo = findVideoCardTarget(getEventTargetNode(e));
        if (!targetVideo) return;
        suppressMiddleClickUntil = Date.now() + 300;
        suppressEvent(e);
        addVideoFromCard(targetVideo);
      }
    },
    true
  );

  // Firefox may still dispatch click for middle-click on links in some scenarios
  window.addEventListener(
    'click',
    (e) => {
      if (e.button !== 1) return;
      if (Date.now() <= suppressMiddleClickUntil) {
        suppressEvent(e);
      }
    },
    true
  );

  // --- Playback tracking & -10s resume logic on /watch pages ---

  function getWatchVideoIdFromLocation() {
    if (location.pathname !== '/watch') return '';
    const v = new URLSearchParams(location.search).get('v') || '';
    return /^[A-Za-z0-9_-]{11}$/.test(v) ? v : '';
  }

  function getMainVideoElement() {
    return (
      document.querySelector('video.html5-main-video') ||
      document.querySelector('#movie_player video')
    );
  }

  function isAdPlaying() {
    const player = document.querySelector('#movie_player, .html5-video-player');
    if (!player) return false;
    return (
      player.classList.contains('ad-showing') ||
      player.classList.contains('ad-interrupting') ||
      Boolean(player.querySelector('.ytp-ad-player-overlay-instream-info'))
    );
  }

  function getWatchPageMetadata() {
    const title =
      document.querySelector('ytd-watch-metadata h1 yt-formatted-string')?.textContent?.trim() ||
      document.querySelector('h1.ytd-video-primary-info-renderer')?.textContent?.trim() ||
      document.title.replace(/\s*-\s*YouTube$/, '').trim();

    const channel =
      document.querySelector('ytd-watch-metadata ytd-channel-name #text a')?.textContent?.trim() ||
      document.querySelector('ytd-watch-metadata ytd-channel-name #text')?.textContent?.trim() ||
      '';

    return { title, channel };
  }

  function getCurrentWatchPayload(priority = false) {
    const videoId = getWatchVideoIdFromLocation();
    if (!videoId) return null;
    const video = getMainVideoElement();
    const meta = getWatchPageMetadata();
    const ad = isAdPlaying();
    const progressSeconds =
      video && !ad && Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const durationSeconds =
      video && !ad && Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : 0;

    return {
      videoId,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      title: meta.title,
      channel: meta.channel,
      progressSeconds,
      durationSeconds,
      priority
    };
  }

  function removeWatchBar() {
    document.getElementById('yt-wl-watch-bar')?.remove();
  }

  function createWatchIconSvg(kind) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');

    if (kind === 'star-filled' || kind === 'star-outline') {
      const poly = document.createElementNS(ns, 'polygon');
      poly.setAttribute(
        'points',
        '12 2.6 14.9 8.5 21.4 9.4 16.7 14 17.8 20.5 12 17.4 6.2 20.5 7.3 14 2.6 9.4 9.1 8.5'
      );
      if (kind === 'star-filled') {
        poly.setAttribute('fill', 'currentColor');
        poly.setAttribute('stroke', 'currentColor');
        poly.setAttribute('stroke-width', '1.4');
        poly.setAttribute('stroke-linejoin', 'round');
      } else {
        poly.setAttribute('fill', 'none');
        poly.setAttribute('stroke', 'currentColor');
        poly.setAttribute('stroke-width', '1.9');
        poly.setAttribute('stroke-linejoin', 'round');
      }
      svg.appendChild(poly);
      return svg;
    }

    const path = document.createElementNS(ns, 'path');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2.2');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');

    if (kind === 'plus') {
      path.setAttribute('d', 'M12 5v14M5 12h14');
    } else {
      path.setAttribute('d', 'M5 13l4 4L19 7');
    }

    svg.appendChild(path);
    return svg;
  }

  function renderWatchBarState() {
    const bar = document.getElementById('yt-wl-watch-bar');
    if (!bar) return;

    const langCode = getActiveLangCode();
    bar.setAttribute('dir', globalThis.YTWL_I18N?.getLanguageMeta(langCode)?.rtl ? 'rtl' : 'ltr');
    bar.style.setProperty('--yt-wl-accent', currentSettings.accentColor || '#e60023');

    bar.replaceChildren();
    if (!currentVideoId) return;

    if (!isCurrentVideoInList) {
      const priorityBtn = document.createElement('button');
      priorityBtn.type = 'button';
      priorityBtn.className = 'yt-wl-watch-btn yt-wl-watch-btn--star';
      priorityBtn.title = t('watchBarAddPriorityTitle');
      priorityBtn.setAttribute('aria-label', t('watchBarAddPriority'));
      priorityBtn.appendChild(createWatchIconSvg('star-filled'));
      priorityBtn.addEventListener('click', async () => {
        const payload = getCurrentWatchPayload(true);
        if (!payload) return;
        const res = await safeSendMessage({ type: 'ADD_VIDEO', payload });
        if (res?.ok) {
          isCurrentVideoInList = true;
          isCurrentVideoPriority = true;
          renderWatchBarState();
          showToast({
            status: t('toastAddedPriority'),
            title: res.item?.title || payload.title,
            variant: 'success',
            undoVideoId: payload.videoId
          });
        }
      });

      const normalBtn = document.createElement('button');
      normalBtn.type = 'button';
      normalBtn.className = 'yt-wl-watch-btn';
      normalBtn.title = t('watchBarAddNormalTitle');
      normalBtn.setAttribute('aria-label', t('watchBarAddNormal'));
      normalBtn.appendChild(createWatchIconSvg('plus'));
      normalBtn.addEventListener('click', async () => {
        const payload = getCurrentWatchPayload(false);
        if (!payload) return;
        const res = await safeSendMessage({ type: 'ADD_VIDEO', payload });
        if (res?.ok) {
          isCurrentVideoInList = true;
          isCurrentVideoPriority = Boolean(res.item?.priority);
          renderWatchBarState();
          showToast({
            status: t('toastAdded'),
            title: res.item?.title || payload.title,
            variant: 'success',
            undoVideoId: payload.videoId
          });
        }
      });

      bar.append(priorityBtn, normalBtn);
      return;
    }

    const togglePriorityBtn = document.createElement('button');
    togglePriorityBtn.type = 'button';
    togglePriorityBtn.className = isCurrentVideoPriority
      ? 'yt-wl-watch-btn yt-wl-watch-btn--star-active'
      : 'yt-wl-watch-btn';
    togglePriorityBtn.title = t('watchBarPrioToggleTitle');
    togglePriorityBtn.setAttribute(
      'aria-label',
      isCurrentVideoPriority ? t('watchBarPrioActive') : t('watchBarPrioSet')
    );
    togglePriorityBtn.appendChild(
      createWatchIconSvg(isCurrentVideoPriority ? 'star-filled' : 'star-outline')
    );
    togglePriorityBtn.addEventListener('click', async () => {
      const nextPriority = !isCurrentVideoPriority;
      const res = await safeSendMessage({
        type: 'SET_PRIORITY',
        payload: { videoId: currentVideoId, priority: nextPriority }
      });
      if (res?.ok) {
        isCurrentVideoPriority = Boolean(res.item?.priority);
        renderWatchBarState();
        showToast({
          status: isCurrentVideoPriority ? t('toastPrioOn') : t('toastPrioOff'),
          title: getWatchPageMetadata().title,
          variant: 'info'
        });
      }
    });

    const watchedBtn = document.createElement('button');
    watchedBtn.type = 'button';
    watchedBtn.className = 'yt-wl-watch-btn yt-wl-watch-btn--watched';
    watchedBtn.title = t('watchedBtnTitle');
    watchedBtn.setAttribute('aria-label', t('watchedBtn'));
    watchedBtn.appendChild(createWatchIconSvg('check'));
    watchedBtn.addEventListener('click', async () => {
      const res = await safeSendMessage({
        type: 'REMOVE_VIDEO',
        payload: { videoId: currentVideoId }
      });
      if (res?.ok) {
        isCurrentVideoInList = false;
        isCurrentVideoPriority = false;
        renderWatchBarState();
        showToast({
          status: t('toastRemoved'),
          title: getWatchPageMetadata().title,
          variant: 'muted'
        });
      }
    });

    bar.append(togglePriorityBtn, watchedBtn);
  }

  function ensureWatchBarMounted() {
    if (!currentVideoId || getWatchVideoIdFromLocation() !== currentVideoId) {
      removeWatchBar();
      return false;
    }

    const actionsContainer =
      document.querySelector('ytd-watch-metadata #above-the-fold #top-row #actions #top-level-buttons-computed') ||
      document.querySelector('ytd-watch-metadata #actions #top-level-buttons-computed') ||
      document.querySelector('.slim-video-action-bar-actions');

    if (!actionsContainer) return false;

    const existingBar = document.getElementById('yt-wl-watch-bar');
    if (existingBar) {
      if (
        existingBar.parentElement !== actionsContainer ||
        actionsContainer.firstElementChild !== existingBar
      ) {
        actionsContainer.insertAdjacentElement('afterbegin', existingBar);
      }
      renderWatchBarState();
      return true;
    }

    const bar = document.createElement('div');
    bar.id = 'yt-wl-watch-bar';
    actionsContainer.insertAdjacentElement('afterbegin', bar);
    renderWatchBarState();
    return true;
  }

  function tryApplyPendingResumeSeek() {
    if (!currentVideoId || activePendingResumeSeconds <= 0 || hasAppliedResumeSeek) {
      return false;
    }

    if (isAdPlaying()) return false;

    const video = getMainVideoElement();
    if (!video || video.readyState < 1 || !Number.isFinite(video.duration) || video.duration <= 0) {
      return false;
    }

    const safeTarget = Math.min(activePendingResumeSeconds, Math.max(0, video.duration - 1));
    if (Math.abs(video.currentTime - safeTarget) > 2.5) {
      video.currentTime = safeTarget;
    }

    hasAppliedResumeSeek = true;
    const usedRewind = activePendingRewindSeconds;
    activePendingResumeSeconds = 0;

    showToast({
      status: t('toastResumed', { time: formatTime(safeTarget), sec: usedRewind }),
      title: getWatchPageMetadata().title,
      variant: 'info'
    });

    return true;
  }

  async function reportProgress(force = false) {
    if (!currentVideoId || !isCurrentVideoInList) return;
    if (getWatchVideoIdFromLocation() !== currentVideoId) return;
    if (activePendingResumeSeconds > 0 && !hasAppliedResumeSeek) return;
    if (isAdPlaying()) return;

    const video = getMainVideoElement();
    if (!video) return;

    const currentTime = video.currentTime;
    const duration = video.duration;
    if (!Number.isFinite(currentTime) || !Number.isFinite(duration) || duration <= 0) {
      return;
    }

    // Avoid overwriting saved progress with 0 before playback meaningfully starts
    if (currentTime < 1 && !force) return;
    if (currentTime < 1 && lastReportedTime <= 0) return;

    if (!force && Math.abs(currentTime - lastReportedTime) < 2) {
      return;
    }

    lastReportedTime = currentTime;
    const meta = getWatchPageMetadata();

    await safeSendMessage({
      type: 'UPDATE_PROGRESS',
      payload: {
        videoId: currentVideoId,
        progressSeconds: currentTime,
        durationSeconds: duration,
        title: meta.title,
        channel: meta.channel
      }
    });
  }

  function unbindVideoListeners() {
    if (progressIntervalId) {
      clearInterval(progressIntervalId);
      progressIntervalId = null;
    }
    if (resumeCheckIntervalId) {
      clearInterval(resumeCheckIntervalId);
      resumeCheckIntervalId = null;
    }
    if (boundVideoElement) {
      boundVideoElement.removeEventListener('pause', onVideoPause);
      boundVideoElement.removeEventListener('seeked', onVideoSeeked);
      boundVideoElement.removeEventListener('ended', onVideoEnded);
      boundVideoElement.removeEventListener('loadedmetadata', onVideoReady);
      boundVideoElement.removeEventListener('playing', onVideoReady);
      boundVideoElement = null;
    }
  }

  function onVideoReady() {
    tryApplyPendingResumeSeek();
  }

  function onVideoPause() {
    reportProgress(true);
  }

  function onVideoSeeked() {
    reportProgress(true);
  }

  function onVideoEnded() {
    reportProgress(true);
  }

  function bindVideoElementIfAvailable() {
    const video = getMainVideoElement();
    if (!video || video === boundVideoElement) return Boolean(video);

    unbindVideoListeners();
    boundVideoElement = video;
    video.addEventListener('pause', onVideoPause);
    video.addEventListener('seeked', onVideoSeeked);
    video.addEventListener('ended', onVideoEnded);
    video.addEventListener('loadedmetadata', onVideoReady);
    video.addEventListener('playing', onVideoReady);

    progressIntervalId = setInterval(() => {
      const activeVideo = getMainVideoElement();
      if (activeVideo && !activeVideo.paused && !activeVideo.ended) {
        reportProgress(false);
      }
    }, 3000);

    tryApplyPendingResumeSeek();
    return true;
  }

  async function initWatchSession() {
    const videoId = getWatchVideoIdFromLocation();

    if (videoId === currentVideoId && currentVideoId) {
      bindVideoElementIfAvailable();
      ensureWatchBarMounted();
      return;
    }

    // Flush previous video's progress before switching context
    if (currentVideoId && isCurrentVideoInList) {
      await reportProgress(true);
    }

    unbindVideoListeners();
    currentVideoId = videoId;
    isCurrentVideoInList = false;
    isCurrentVideoPriority = false;
    activePendingResumeSeconds = 0;
    hasAppliedResumeSeek = false;
    lastReportedTime = -1;

    if (!videoId) {
      removeWatchBar();
      return;
    }

    const [listStatus, pendingStatus] = await Promise.all([
      safeSendMessage({ type: 'CHECK_VIDEO_IN_LIST', payload: { videoId } }),
      safeSendMessage({ type: 'CONSUME_PENDING_RESUME', payload: { videoId } })
    ]);

    // Ensure user hasn't already navigated away while awaiting
    if (getWatchVideoIdFromLocation() !== videoId) return;

    isCurrentVideoInList = Boolean(listStatus?.inList);
    isCurrentVideoPriority = Boolean(listStatus?.item?.priority);
    activePendingResumeSeconds = Number(pendingStatus?.targetSeconds || 0);
    activePendingRewindSeconds = Number.isFinite(pendingStatus?.rewindSeconds)
      ? Number(pendingStatus.rewindSeconds)
      : currentSettings.rewindSeconds;
    ensureWatchBarMounted();

    // Poll briefly until YouTube mounts <video> element and exits any pre-roll ad
    let attempts = 0;
    resumeCheckIntervalId = setInterval(() => {
      attempts += 1;
      bindVideoElementIfAvailable();
      ensureWatchBarMounted();
      const applied = tryApplyPendingResumeSeek();
      if (
        (applied || activePendingResumeSeconds <= 0) &&
        boundVideoElement &&
        document.getElementById('yt-wl-watch-bar') &&
        attempts > 5
      ) {
        clearInterval(resumeCheckIntervalId);
        resumeCheckIntervalId = null;
      } else if (attempts >= 120) {
        // Stop waiting after 60s
        activePendingResumeSeconds = 0;
        clearInterval(resumeCheckIntervalId);
        resumeCheckIntervalId = null;
      }
    }, 500);

    bindVideoElementIfAvailable();
  }

  // Keep tracking and settings reactive if user edits list or settings via popup
  if (ext?.storage?.onChanged) {
    ext.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;

      if (changes.watchLaterSettings?.newValue) {
        currentSettings = { ...currentSettings, ...changes.watchLaterSettings.newValue };
        applySettingsToDom();
        renderWatchBarState();
      }

      if (!changes.watchLaterItems || !currentVideoId) return;
      const nextItems = Array.isArray(changes.watchLaterItems.newValue)
        ? changes.watchLaterItems.newValue
        : [];
      const foundItem = nextItems.find((item) => item.videoId === currentVideoId);
      const wasInList = isCurrentVideoInList;
      const wasPriority = isCurrentVideoPriority;

      isCurrentVideoInList = Boolean(foundItem);
      isCurrentVideoPriority = Boolean(foundItem?.priority);

      if (wasInList !== isCurrentVideoInList || wasPriority !== isCurrentVideoPriority) {
        renderWatchBarState();
      }
      if (!wasInList && isCurrentVideoInList) {
        bindVideoElementIfAvailable();
        reportProgress(true);
      }
    });
  }

  window.addEventListener('yt-navigate-start', () => {
    reportProgress(true);
  });

  window.addEventListener('yt-navigate-finish', () => {
    lastKnownUrl = location.href;
    initWatchSession();
  });

  window.addEventListener('yt-page-data-updated', () => {
    initWatchSession();
  });

  window.addEventListener('popstate', () => {
    lastKnownUrl = location.href;
    initWatchSession();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      reportProgress(true);
    } else if (location.href !== lastKnownUrl) {
      lastKnownUrl = location.href;
      initWatchSession();
    }
  });

  window.addEventListener('pagehide', () => {
    reportProgress(true);
  });

  if (ext?.runtime?.onMessage) {
    ext.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type !== 'GET_CURRENT_VIDEO_STATE') return;
      const payload = getCurrentWatchPayload(false);
      if (!payload) {
        sendResponse({ ok: false });
        return;
      }
      sendResponse({ ok: true, ...payload });
    });
  }

  // Fallback SPA URL watcher in case YouTube navigates without firing expected events
  setInterval(() => {
    if (document.hidden) return;
    if (location.href !== lastKnownUrl) {
      lastKnownUrl = location.href;
      initWatchSession();
    } else if (currentVideoId) {
      if (isCurrentVideoInList && !boundVideoElement) {
        bindVideoElementIfAvailable();
      }
      if (!document.getElementById('yt-wl-watch-bar')) {
        ensureWatchBarMounted();
      }
    }
  }, 1000);

  loadInitialSettings();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initWatchSession(), { once: true });
  } else {
    initWatchSession();
  }
})();
