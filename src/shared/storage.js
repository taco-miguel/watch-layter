import './utils.js';

export const {
  ext,
  formatTime,
  extractVideoInfoFromUrl,
  safeSendMessage
} = globalThis.YTWL_UTILS;

export const STORAGE_KEYS = {
  ITEMS: 'watchLaterItems',
  PENDING_RESUME: 'pendingResume',
  SETTINGS: 'watchLaterSettings'
};

export const PENDING_RESUME_TTL_MS = 60_000;

export const DEFAULT_SETTINGS = {
  rewindSeconds: 10,
  themeMode: 'dark',
  accentColor: '#e60023',
  language: 'auto'
};

const VALID_THEME_MODES = new Set(['auto', 'dark', 'midnight', 'light']);

/**
 * Normalizes user settings with safe bounds and defaults.
 * @param {object} raw
 * @returns {{ rewindSeconds: number, themeMode: string, accentColor: string, language: string }}
 */
export function normalizeSettings(raw = {}) {
  const rewindNum = Number(raw?.rewindSeconds);
  const rewindSeconds =
    Number.isFinite(rewindNum) && rewindNum >= 0
      ? Math.min(300, Math.round(rewindNum))
      : DEFAULT_SETTINGS.rewindSeconds;

  const themeMode = VALID_THEME_MODES.has(raw?.themeMode)
    ? raw.themeMode
    : DEFAULT_SETTINGS.themeMode;

  const accentColor = /^#[0-9a-fA-F]{6}$/.test(raw?.accentColor || '')
    ? raw.accentColor.toLowerCase()
    : DEFAULT_SETTINGS.accentColor;

  const language =
    typeof raw?.language === 'string' && raw.language.trim()
      ? raw.language.trim()
      : DEFAULT_SETTINGS.language;

  return { rewindSeconds, themeMode, accentColor, language };
}

/**
 * Computes the timestamp (in seconds) to resume playback from,
 * rewinding by rewindSeconds so the user gets context.
 * @param {number} progressSeconds
 * @param {number} rewindSeconds
 * @returns {number}
 */
export function computeResumeSeconds(progressSeconds, rewindSeconds = DEFAULT_SETTINGS.rewindSeconds) {
  if (!Number.isFinite(progressSeconds) || progressSeconds <= 0) {
    return 0;
  }
  const safeRewind = Number.isFinite(rewindSeconds) && rewindSeconds >= 0 ? rewindSeconds : 0;
  return Math.max(0, Math.floor(progressSeconds - safeRewind));
}

/**
 * Builds the URL used to open/resume a saved video.
 * @param {object} item
 * @param {number} rewindSeconds
 * @returns {string}
 */
export function buildWatchUrl(item, rewindSeconds = DEFAULT_SETTINGS.rewindSeconds) {
  const resumeAt = computeResumeSeconds(item.progressSeconds, rewindSeconds);
  if (item.isShorts) {
    return `https://www.youtube.com/shorts/${item.videoId}`;
  }
  if (resumeAt > 0) {
    return `https://www.youtube.com/watch?v=${item.videoId}&t=${resumeAt}s`;
  }
  return `https://www.youtube.com/watch?v=${item.videoId}`;
}

/**
 * Reads all Watch Later items: priority items first, then in insertion order (oldest first).
 * @returns {Promise<Array<object>>}
 */
export async function getWatchLaterItems() {
  const result = await ext.storage.local.get(STORAGE_KEYS.ITEMS);
  const items = Array.isArray(result[STORAGE_KEYS.ITEMS])
    ? result[STORAGE_KEYS.ITEMS]
    : [];
  return [...items].sort((a, b) => {
    const prioDiff = (b.priority ? 1 : 0) - (a.priority ? 1 : 0);
    if (prioDiff !== 0) return prioDiff;
    return (a.addedAt || 0) - (b.addedAt || 0);
  });
}

/**
 * Saves the Watch Later items list.
 * @param {Array<object>} items
 */
export async function saveWatchLaterItems(items) {
  await ext.storage.local.set({
    [STORAGE_KEYS.ITEMS]: items
  });
}

/**
 * Reads normalized extension settings.
 * @returns {Promise<{ rewindSeconds: number, themeMode: string, accentColor: string, language: string }>}
 */
export async function getSettings() {
  const result = await ext.storage.local.get(STORAGE_KEYS.SETTINGS);
  return normalizeSettings(result[STORAGE_KEYS.SETTINGS]);
}

/**
 * Saves updated extension settings.
 * @param {object} nextSettings
 * @returns {Promise<{ rewindSeconds: number, themeMode: string, accentColor: string, language: string }>}
 */
export async function saveSettings(nextSettings) {
  const current = await getSettings();
  const normalized = normalizeSettings({ ...current, ...nextSettings });
  await ext.storage.local.set({
    [STORAGE_KEYS.SETTINGS]: normalized
  });
  return normalized;
}
