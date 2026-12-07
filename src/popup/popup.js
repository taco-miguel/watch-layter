import {
  ext,
  STORAGE_KEYS,
  DEFAULT_SETTINGS,
  computeResumeSeconds,
  extractVideoInfoFromUrl,
  formatTime,
  getSettings,
  getWatchLaterItems,
  safeSendMessage as sendMessage,
  saveSettings
} from '../shared/storage.js';

const YT_ORIGINS = ['https://www.youtube.com/*', 'https://m.youtube.com/*'];
const I18N = globalThis.YTWL_I18N;

const backBtn = document.getElementById('back-btn');
const brandIconEl = document.getElementById('brand-icon');
const headerTitleEl = document.getElementById('header-title');
const countLabelEl = document.getElementById('count-label');
const currentActionsEl = document.getElementById('current-actions');
const addPriorityBtn = document.getElementById('add-priority-btn');
const addCurrentBtn = document.getElementById('add-current-btn');
const settingsBtn = document.getElementById('settings-btn');

const listViewEl = document.getElementById('list-view');
const settingsViewEl = document.getElementById('settings-view');
const permBannerEl = document.getElementById('perm-banner');
const permBannerTextEl = document.getElementById('perm-banner-text');
const grantPermBtn = document.getElementById('grant-perm-btn');
const videoListEl = document.getElementById('video-list');
const emptyStateEl = document.getElementById('empty-state');
const emptyTitleEl = document.getElementById('empty-title');
const emptyDescEl = document.getElementById('empty-desc');
const emptyHintEl = document.getElementById('empty-hint');

const undoBarEl = document.getElementById('undo-bar');
const undoTextEl = document.getElementById('undo-text');
const undoBtn = document.getElementById('undo-btn');

// Settings controls
const settingRewindLabelEl = document.getElementById('setting-rewind-label');
const settingRewindHintEl = document.getElementById('setting-rewind-hint');
const rewindPresetsEl = document.getElementById('rewind-presets');
const rewindInputEl = document.getElementById('rewind-input');
const settingThemeLabelEl = document.getElementById('setting-theme-label');
const themeOptionsEl = document.getElementById('theme-options');
const settingAccentLabelEl = document.getElementById('setting-accent-label');
const accentSwatchesEl = document.getElementById('accent-swatches');
const accentColorPickerEl = document.getElementById('accent-color-picker');
const settingLanguageLabelEl = document.getElementById('setting-language-label');
const languageSelectEl = document.getElementById('language-select');
const resetSettingsBtn = document.getElementById('reset-settings-btn');

let currentSettings = { ...DEFAULT_SETTINGS };
let isSettingsOpen = false;
let lastRemovedItem = null;
let undoTimeoutId = null;
let currentTabVideoCandidate = null;
let lastRenderedSignature = '';
let refreshInFlight = false;
let refreshQueued = false;

function getLangCode() {
  return I18N.resolveLanguage(currentSettings.language);
}

function t(key, vars = {}) {
  return I18N.translate(getLangCode(), key, vars);
}

function hexToRgb(hex) {
  const clean = (hex || '#e60023').replace('#', '');
  const num = parseInt(clean, 16);
  if (Number.isNaN(num)) return { r: 230, g: 0, b: 35 };
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255
  };
}

function applyThemeAndDirection() {
  const langCode = getLangCode();
  const isRtl = Boolean(I18N.getLanguageMeta(langCode)?.rtl);
  document.documentElement.setAttribute('lang', langCode);
  document.documentElement.setAttribute('dir', isRtl ? 'rtl' : 'ltr');
  document.documentElement.setAttribute('data-theme', currentSettings.themeMode || 'dark');

  const accent = currentSettings.accentColor || DEFAULT_SETTINGS.accentColor;
  const { r, g, b } = hexToRgb(accent);
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--accent', accent);
  rootStyle.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, 0.16)`);
  rootStyle.setProperty('--accent-border', `rgba(${r}, ${g}, ${b}, 0.45)`);

  // Ensure legible accent text on both dark and light backgrounds
  const isLightEffective =
    currentSettings.themeMode === 'light' ||
    (currentSettings.themeMode === 'auto' &&
      window.matchMedia('(prefers-color-scheme: light)').matches);

  if (isLightEffective) {
    rootStyle.setProperty(
      '--accent-text',
      `rgb(${Math.max(0, Math.round(r * 0.78))}, ${Math.max(0, Math.round(g * 0.78))}, ${Math.max(0, Math.round(b * 0.78))})`
    );
  } else {
    rootStyle.setProperty(
      '--accent-text',
      `rgb(${Math.min(255, Math.round(r + (255 - r) * 0.4))}, ${Math.min(255, Math.round(g + (255 - g) * 0.4))}, ${Math.min(255, Math.round(b + (255 - b) * 0.4))})`
    );
  }
}

function applyTranslationsToStaticUI() {
  headerTitleEl.textContent = isSettingsOpen ? t('settingsTitle') : t('appTitle');
  backBtn.title = t('settingsBackTitle');
  settingsBtn.title = t('settingsOpenTitle');

  permBannerTextEl.textContent = t('permBannerText');
  grantPermBtn.textContent = t('permBannerBtn');

  emptyTitleEl.textContent = t('emptyTitle');
  emptyDescEl.textContent = t('emptyDesc');
  emptyHintEl.textContent = t('emptyHint');
  undoBtn.textContent = t('undoBtn');

  settingRewindLabelEl.textContent = t('settingRewindLabel');
  settingRewindHintEl.textContent = t('settingRewindHint');
  settingThemeLabelEl.textContent = t('settingThemeLabel');
  settingAccentLabelEl.textContent = t('settingAccentLabel');
  settingLanguageLabelEl.textContent = t('settingLanguageLabel');
  resetSettingsBtn.textContent = t('settingResetBtn');

  const themeLabels = {
    auto: t('themeAuto'),
    dark: t('themeDark'),
    midnight: t('themeMidnight'),
    light: t('themeLight')
  };
  themeOptionsEl.querySelectorAll('.theme-chip').forEach((btn) => {
    const mode = btn.dataset.themeMode;
    if (themeLabels[mode]) {
      btn.textContent = themeLabels[mode];
    }
  });

  populateLanguageSelect();
}

function populateLanguageSelect() {
  const detectedCode = I18N.detectAutoLanguage();
  const detectedMeta = I18N.getLanguageMeta(detectedCode);
  const currentSelected = currentSettings.language || 'auto';

  languageSelectEl.replaceChildren();

  const autoOpt = document.createElement('option');
  autoOpt.value = 'auto';
  autoOpt.textContent = t('langAuto', { lang: detectedMeta.nativeName });
  languageSelectEl.appendChild(autoOpt);

  I18N.SUPPORTED_LANGUAGES.forEach((lang) => {
    const opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent = lang.nativeName;
    languageSelectEl.appendChild(opt);
  });

  languageSelectEl.value = currentSelected;
}

function syncSettingsControlsUI() {
  rewindInputEl.value = String(currentSettings.rewindSeconds);
  rewindPresetsEl.querySelectorAll('.chip').forEach((chip) => {
    const val = Number(chip.dataset.rewind);
    chip.classList.toggle('chip--active', val === currentSettings.rewindSeconds);
  });

  themeOptionsEl.querySelectorAll('.theme-chip').forEach((btn) => {
    btn.classList.toggle(
      'theme-chip--active',
      btn.dataset.themeMode === currentSettings.themeMode
    );
  });

  const activeAccent = (currentSettings.accentColor || '').toLowerCase();
  accentSwatchesEl.querySelectorAll('.swatch').forEach((btn) => {
    btn.classList.toggle(
      'swatch--active',
      (btn.dataset.accent || '').toLowerCase() === activeAccent
    );
  });
  accentColorPickerEl.value = activeAccent || DEFAULT_SETTINGS.accentColor;
  languageSelectEl.value = currentSettings.language || 'auto';
}

function setSettingsViewOpen(open) {
  isSettingsOpen = open;
  listViewEl.classList.toggle('hidden', open);
  settingsViewEl.classList.toggle('hidden', !open);
  backBtn.classList.toggle('hidden', !open);
  brandIconEl.classList.toggle('hidden', open);
  countLabelEl.classList.toggle('hidden', open);
  settingsBtn.classList.toggle('hidden', open);
  if (open) {
    currentActionsEl.classList.add('hidden');
  }
  applyTranslationsToStaticUI();
  if (!open) {
    lastRenderedSignature = '';
    refreshUI();
  } else {
    syncSettingsControlsUI();
  }
}

function formatRelativeTime(timestamp) {
  if (!timestamp) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return t('timeJustNow');
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t('timeMinAgo', { n: diffMin });
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return t('timeHourAgo', { n: diffHours });
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return t('timeYesterday');
  if (diffDays < 30) return t('timeDayAgo', { n: diffDays });
  return new Date(timestamp).toLocaleDateString(getLangCode());
}

async function openVideo(videoId, active = true) {
  await sendMessage({
    type: 'OPEN_VIDEO',
    payload: { videoId, active }
  });
  if (active) {
    window.close();
  }
}

function showUndoBar(removedItem) {
  lastRemovedItem = removedItem;
  if (undoTimeoutId) {
    clearTimeout(undoTimeoutId);
  }
  undoTextEl.textContent = t('undoMarked', {
    title: removedItem.title || t('fallbackTitle')
  });
  undoBarEl.classList.remove('hidden');

  undoTimeoutId = setTimeout(() => {
    undoBarEl.classList.add('hidden');
    lastRemovedItem = null;
  }, 5000);
}

async function markWatched(videoId) {
  const res = await sendMessage({
    type: 'REMOVE_VIDEO',
    payload: { videoId }
  });
  if (res?.ok && res.removedItem) {
    showUndoBar(res.removedItem);
  }
  await refreshUI();
}

async function togglePriority(videoId, nextPriority) {
  await sendMessage({
    type: 'SET_PRIORITY',
    payload: { videoId, priority: nextPriority }
  });
  await refreshUI();
}

function createVideoCard(item, index) {
  const isPriority = Boolean(item.priority);
  const li = document.createElement('li');
  li.className = isPriority ? 'video-card video-card--priority' : 'video-card';

  const progress = Math.max(0, Math.floor(item.progressSeconds || 0));
  const duration = Math.max(0, Math.floor(item.durationSeconds || 0));
  const rewindSec = currentSettings.rewindSeconds;
  const resumeAt = computeResumeSeconds(progress, rewindSec);
  const progressPercent =
    duration > 0 ? Math.min(100, Math.round((progress / duration) * 100)) : 0;

  // Thumbnail button
  const thumbBtn = document.createElement('button');
  thumbBtn.type = 'button';
  thumbBtn.className = 'video-card__thumb-wrap';
  thumbBtn.title =
    resumeAt > 0
      ? t('thumbOpenResumeTitle', { resume: formatTime(resumeAt), sec: rewindSec })
      : t('thumbOpenTitle');

  const img = document.createElement('img');
  img.className = 'video-card__thumb';
  img.src = item.thumbnail || `https://i.ytimg.com/vi/${item.videoId}/mqdefault.jpg`;
  img.alt = '';
  img.loading = 'lazy';
  thumbBtn.appendChild(img);

  const orderBadge = document.createElement('span');
  orderBadge.className = isPriority
    ? 'video-card__order video-card__order--priority'
    : 'video-card__order';
  orderBadge.textContent = isPriority ? `★ #${index + 1}` : `#${index + 1}`;
  thumbBtn.appendChild(orderBadge);

  if (duration > 0) {
    const durBadge = document.createElement('span');
    durBadge.className = 'video-card__duration';
    durBadge.textContent = formatTime(duration);
    thumbBtn.appendChild(durBadge);
  }

  if (progressPercent > 0) {
    const track = document.createElement('div');
    track.className = 'video-card__progress-track';
    const fill = document.createElement('div');
    fill.className = 'video-card__progress-fill';
    fill.style.width = `${progressPercent}%`;
    track.appendChild(fill);
    thumbBtn.appendChild(track);
  }

  // Body
  const body = document.createElement('div');
  body.className = 'video-card__body';

  const titleBtn = document.createElement('button');
  titleBtn.type = 'button';
  titleBtn.className = 'video-card__title';
  titleBtn.textContent = item.title || t('fallbackTitle');
  titleBtn.title = item.title || '';

  const meta = document.createElement('div');
  meta.className = 'video-card__meta';
  const channelSpan = document.createElement('span');
  channelSpan.className = 'video-card__channel';
  channelSpan.textContent = item.channel || 'YouTube';
  const dot = document.createElement('span');
  dot.textContent = '•';
  const addedSpan = document.createElement('span');
  addedSpan.textContent = formatRelativeTime(item.addedAt);
  meta.append(channelSpan, dot, addedSpan);

  const footer = document.createElement('div');
  footer.className = 'video-card__footer';

  const resumeBtn = document.createElement('button');
  resumeBtn.type = 'button';
  resumeBtn.className = 'video-card__resume';
  if (progress > 0) {
    const progressText =
      duration > 0
        ? `${formatTime(progress)} / ${formatTime(duration)}`
        : formatTime(progress);
    resumeBtn.textContent = `↺ ${formatTime(resumeAt)} (${progressText})`;
    resumeBtn.title = t('resumeTitle', {
      progress: formatTime(progress),
      resume: formatTime(resumeAt),
      sec: rewindSec
    });
  } else {
    resumeBtn.classList.add('video-card__resume--fresh');
    resumeBtn.textContent = t('resumeFromStart');
    resumeBtn.title = t('resumeFromStartTitle');
  }

  const actionsWrap = document.createElement('div');
  actionsWrap.className = 'video-card__actions';

  const prioBtn = document.createElement('button');
  prioBtn.type = 'button';
  prioBtn.className = isPriority
    ? 'video-card__prio-btn video-card__prio-btn--active'
    : 'video-card__prio-btn';
  prioBtn.textContent = isPriority ? '★' : '☆';
  prioBtn.title = isPriority ? t('prioRemoveTitle') : t('prioSetTitle');
  prioBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePriority(item.videoId, !isPriority);
  });

  const watchedBtn = document.createElement('button');
  watchedBtn.type = 'button';
  watchedBtn.className = 'video-card__watched-btn';
  watchedBtn.textContent = t('watchedBtn');
  watchedBtn.title = t('watchedBtnTitle');

  const handleOpenClick = (e) => {
    e.preventDefault();
    openVideo(item.videoId, true);
  };

  const handleOpenMiddleClick = (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    openVideo(item.videoId, false);
  };

  thumbBtn.addEventListener('click', handleOpenClick);
  thumbBtn.addEventListener('auxclick', handleOpenMiddleClick);
  titleBtn.addEventListener('click', handleOpenClick);
  titleBtn.addEventListener('auxclick', handleOpenMiddleClick);
  resumeBtn.addEventListener('click', handleOpenClick);

  watchedBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    markWatched(item.videoId);
  });

  actionsWrap.append(prioBtn, watchedBtn);
  footer.append(resumeBtn, actionsWrap);
  body.append(titleBtn, meta, footer);
  li.append(thumbBtn, body);

  return li;
}

async function detectActiveTabCandidate(items) {
  currentTabVideoCandidate = null;
  currentActionsEl.classList.add('hidden');
  if (isSettingsOpen) return;

  addCurrentBtn.classList.remove('hidden');
  addPriorityBtn.textContent = t('btnAddPriority');
  addPriorityBtn.title = t('btnAddPriorityTitle');
  addCurrentBtn.textContent = t('btnAddNormal');
  addCurrentBtn.title = t('btnAddNormalTitle');

  try {
    const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url) return;

    const info = extractVideoInfoFromUrl(tab.url);
    if (!info) return;

    const existingItem = items.find((item) => item.videoId === info.videoId);
    if (existingItem) {
      if (existingItem.priority) return;
      currentTabVideoCandidate = { videoId: info.videoId, existing: true };
      addPriorityBtn.textContent = t('btnSetPriorityHeader');
      addCurrentBtn.classList.add('hidden');
      currentActionsEl.classList.remove('hidden');
      return;
    }

    let liveState = null;
    try {
      if (globalThis.browser?.tabs?.sendMessage) {
        liveState = await globalThis.browser.tabs.sendMessage(tab.id, {
          type: 'GET_CURRENT_VIDEO_STATE'
        });
      } else {
        liveState = await new Promise((resolve) => {
          ext.tabs.sendMessage(tab.id, { type: 'GET_CURRENT_VIDEO_STATE' }, (resp) => {
            if (ext.runtime.lastError) {
              resolve(null);
              return;
            }
            resolve(resp || null);
          });
        });
      }
    } catch {
      liveState = null;
    }

    currentTabVideoCandidate = liveState?.ok
      ? liveState
      : {
          videoId: info.videoId,
          url: info.canonicalUrl,
          title: (tab.title || '').replace(/\s*-\s*YouTube$/, '').trim() || t('fallbackTitle'),
          channel: '',
          progressSeconds: 0,
          durationSeconds: 0
        };

    currentActionsEl.classList.remove('hidden');
  } catch {
    // Ignore tab query errors
  }
}

async function checkYoutubeHostPermissions() {
  if (!ext.permissions?.contains) return;
  try {
    const hasPerm = await ext.permissions.contains({ origins: YT_ORIGINS });
    permBannerEl.classList.toggle('hidden', hasPerm);
  } catch {
    permBannerEl.classList.add('hidden');
  }
}

async function updateAndApplySettings(patch) {
  currentSettings = await saveSettings(patch);
  applyThemeAndDirection();
  applyTranslationsToStaticUI();
  syncSettingsControlsUI();
  lastRenderedSignature = '';
}

async function refreshUI() {
  if (refreshInFlight) {
    refreshQueued = true;
    return;
  }
  refreshInFlight = true;

  try {
    currentSettings = await getSettings();
    applyThemeAndDirection();
    applyTranslationsToStaticUI();
    syncSettingsControlsUI();

    await checkYoutubeHostPermissions();
    const items = await getWatchLaterItems();
    await detectActiveTabCandidate(items);

    const signature = JSON.stringify({
      lang: getLangCode(),
      rewind: currentSettings.rewindSeconds,
      items: items.map((item) => [
        item.videoId,
        Boolean(item.priority),
        item.progressSeconds || 0,
        item.durationSeconds || 0,
        item.title || '',
        item.channel || ''
      ])
    });

    countLabelEl.textContent = I18N.formatVideoCount(getLangCode(), items.length);

    if (signature !== lastRenderedSignature) {
      lastRenderedSignature = signature;
      const prevScrollTop = listViewEl.scrollTop;

      if (items.length === 0) {
        videoListEl.replaceChildren();
        emptyStateEl.classList.remove('hidden');
      } else {
        emptyStateEl.classList.add('hidden');
        const fragment = document.createDocumentFragment();
        items.forEach((item, index) => {
          fragment.appendChild(createVideoCard(item, index));
        });
        videoListEl.replaceChildren(fragment);
      }

      listViewEl.scrollTop = prevScrollTop;
    }
  } finally {
    refreshInFlight = false;
    if (refreshQueued) {
      refreshQueued = false;
      refreshUI();
    }
  }
}

// Navigation & action listeners
settingsBtn.addEventListener('click', () => setSettingsViewOpen(true));
backBtn.addEventListener('click', () => setSettingsViewOpen(false));

grantPermBtn.addEventListener('click', async () => {
  if (!ext.permissions?.request) return;
  try {
    const granted = await ext.permissions.request({ origins: YT_ORIGINS });
    if (granted) {
      permBannerEl.classList.add('hidden');
      await refreshUI();
    }
  } catch {
    // User dismissed permission prompt
  }
});

addPriorityBtn.addEventListener('click', async () => {
  if (!currentTabVideoCandidate) return;
  if (currentTabVideoCandidate.existing) {
    await togglePriority(currentTabVideoCandidate.videoId, true);
    return;
  }
  await sendMessage({
    type: 'ADD_VIDEO',
    payload: { ...currentTabVideoCandidate, priority: true }
  });
  await refreshUI();
});

addCurrentBtn.addEventListener('click', async () => {
  if (!currentTabVideoCandidate || currentTabVideoCandidate.existing) return;
  await sendMessage({
    type: 'ADD_VIDEO',
    payload: { ...currentTabVideoCandidate, priority: false }
  });
  await refreshUI();
});

undoBtn.addEventListener('click', async () => {
  if (!lastRemovedItem) return;
  const itemToRestore = lastRemovedItem;
  lastRemovedItem = null;
  if (undoTimeoutId) {
    clearTimeout(undoTimeoutId);
    undoTimeoutId = null;
  }
  undoBarEl.classList.add('hidden');

  await sendMessage({
    type: 'RESTORE_VIDEO',
    payload: { item: itemToRestore }
  });
  await refreshUI();
});

// Settings event listeners
rewindPresetsEl.addEventListener('click', async (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  const sec = Number(chip.dataset.rewind);
  if (Number.isFinite(sec)) {
    await updateAndApplySettings({ rewindSeconds: sec });
  }
});

rewindInputEl.addEventListener('change', async () => {
  const sec = Number(rewindInputEl.value);
  await updateAndApplySettings({
    rewindSeconds: Number.isFinite(sec) ? sec : DEFAULT_SETTINGS.rewindSeconds
  });
});

themeOptionsEl.addEventListener('click', async (e) => {
  const btn = e.target.closest('.theme-chip');
  if (!btn?.dataset.themeMode) return;
  await updateAndApplySettings({ themeMode: btn.dataset.themeMode });
});

accentSwatchesEl.addEventListener('click', async (e) => {
  const btn = e.target.closest('.swatch');
  if (!btn?.dataset.accent) return;
  await updateAndApplySettings({ accentColor: btn.dataset.accent });
});

accentColorPickerEl.addEventListener('input', async () => {
  await updateAndApplySettings({ accentColor: accentColorPickerEl.value });
});

languageSelectEl.addEventListener('change', async () => {
  await updateAndApplySettings({ language: languageSelectEl.value });
});

resetSettingsBtn.addEventListener('click', async () => {
  await updateAndApplySettings(DEFAULT_SETTINGS);
});

ext.storage.onChanged.addListener((changes, areaName) => {
  if (
    areaName === 'local' &&
    (changes[STORAGE_KEYS.ITEMS] || changes[STORAGE_KEYS.SETTINGS])
  ) {
    refreshUI();
  }
});

document.addEventListener('DOMContentLoaded', () => {
  refreshUI();
});
