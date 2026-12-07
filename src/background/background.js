import {
  ext,
  STORAGE_KEYS,
  DEFAULT_SETTINGS,
  PENDING_RESUME_TTL_MS,
  buildWatchUrl,
  computeResumeSeconds,
  extractVideoInfoFromUrl,
  getSettings,
  getWatchLaterItems,
  saveSettings,
  saveWatchLaterItems
} from '../shared/storage.js';

let writeQueue = Promise.resolve();

function isPlaceholderTitle(title) {
  return !title || title === 'Film YouTube' || title === 'YouTube Video';
}

/**
 * Serializes read-modify-write operations on local storage
 * to prevent race conditions between progress updates and list edits.
 * @param {() => Promise<any>} task
 */
function enqueueWrite(task) {
  const next = writeQueue.then(task, task);
  writeQueue = next.catch(() => {});
  return next;
}

/**
 * Updates the toolbar badge with the current number of saved videos.
 */
async function updateBadge() {
  try {
    const [items, settings] = await Promise.all([
      getWatchLaterItems(),
      getSettings()
    ]);
    const count = items.length;
    await ext.action.setBadgeText({
      text: count > 0 ? String(count) : ''
    });
    await ext.action.setBadgeBackgroundColor({
      color: settings.accentColor || DEFAULT_SETTINGS.accentColor
    });
    if (typeof ext.action.setBadgeTextColor === 'function') {
      await ext.action.setBadgeTextColor({
        color: '#ffffff'
      });
    }
  } catch (err) {
    console.warn('[Watch LaYTer] Badge update failed:', err);
  }
}

/**
 * Fetches title and channel name via YouTube oEmbed when DOM extraction missed them.
 * @param {string} videoId
 */
async function enrichVideoMetadata(videoId) {
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`
    )}&format=json`;
    const response = await fetch(oembedUrl);
    if (!response.ok) return;
    const data = await response.json();
    if (!data || (!data.title && !data.author_name)) return;

    await enqueueWrite(async () => {
      const items = await getWatchLaterItems();
      const idx = items.findIndex((item) => item.videoId === videoId);
      if (idx === -1) return;

      const current = items[idx];
      let changed = false;

      if (data.title && isPlaceholderTitle(current.title)) {
        current.title = data.title;
        changed = true;
      }
      if (data.author_name && !current.channel) {
        current.channel = data.author_name;
        changed = true;
      }

      if (changed) {
        await saveWatchLaterItems(items);
      }
    });
  } catch {
    // Best-effort enrichment; ignore network failures.
  }
}

async function handleAddVideo(payload) {
  const parsed = extractVideoInfoFromUrl(
    payload?.url || `https://www.youtube.com/watch?v=${payload?.videoId || ''}`
  );
  if (!parsed) {
    return { ok: false, error: 'Invalid YouTube video URL.' };
  }

  const { videoId, isShorts, canonicalUrl } = parsed;
  const cleanTitle = (payload?.title || '').trim();
  const cleanChannel = (payload?.channel || '').trim();
  const durationSeconds =
    Number.isFinite(payload?.durationSeconds) && payload.durationSeconds > 0
      ? Math.floor(payload.durationSeconds)
      : 0;
  const progressSeconds =
    Number.isFinite(payload?.progressSeconds) && payload.progressSeconds > 0
      ? Math.floor(payload.progressSeconds)
      : 0;
  const priority = Boolean(payload?.priority);

  const shouldEnrich = isPlaceholderTitle(cleanTitle) || !cleanChannel;

  const result = await enqueueWrite(async () => {
    const items = await getWatchLaterItems();
    const existing = items.find((item) => item.videoId === videoId);
    if (existing) {
      let changed = false;
      let upgradedPriority = false;
      if (priority && !existing.priority) {
        existing.priority = true;
        upgradedPriority = true;
        changed = true;
      }
      if (progressSeconds > (existing.progressSeconds || 0)) {
        existing.progressSeconds = progressSeconds;
        existing.lastWatchedAt = Date.now();
        changed = true;
      }
      if (changed) {
        await saveWatchLaterItems(items);
      }
      return {
        ok: true,
        added: false,
        alreadyExists: true,
        upgradedPriority,
        item: existing
      };
    }

    const newItem = {
      videoId,
      url: canonicalUrl,
      title: cleanTitle,
      channel: cleanChannel,
      thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
      durationSeconds,
      progressSeconds,
      priority,
      addedAt: Date.now(),
      lastWatchedAt: progressSeconds > 0 ? Date.now() : null,
      isShorts
    };

    items.push(newItem);
    await saveWatchLaterItems(items);
    return {
      ok: true,
      added: true,
      alreadyExists: false,
      upgradedPriority: false,
      item: newItem
    };
  });

  if (result.added && shouldEnrich) {
    enrichVideoMetadata(videoId);
  }

  return result;
}

async function handleRemoveVideo(videoId) {
  if (!videoId) return { ok: false, error: 'Missing videoId.' };

  return enqueueWrite(async () => {
    const items = await getWatchLaterItems();
    const idx = items.findIndex((item) => item.videoId === videoId);
    if (idx === -1) {
      return { ok: false, error: 'Video not found in list.' };
    }
    const [removedItem] = items.splice(idx, 1);
    await saveWatchLaterItems(items);
    return { ok: true, removedItem };
  });
}

async function handleRestoreVideo(item) {
  if (!item || !item.videoId) return { ok: false };

  return enqueueWrite(async () => {
    const items = await getWatchLaterItems();
    if (items.some((existing) => existing.videoId === item.videoId)) {
      return { ok: true, alreadyExists: true };
    }
    items.push(item);
    items.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
    await saveWatchLaterItems(items);
    return { ok: true };
  });
}

async function handleUpdateProgress(payload) {
  const { videoId, progressSeconds, durationSeconds, title, channel } = payload || {};
  if (!videoId || !Number.isFinite(progressSeconds) || progressSeconds < 0) {
    return { ok: false };
  }

  return enqueueWrite(async () => {
    const items = await getWatchLaterItems();
    const idx = items.findIndex((item) => item.videoId === videoId);
    if (idx === -1) {
      return { ok: true, inList: false };
    }

    const item = items[idx];
    const cleanProgress = Math.floor(progressSeconds);
    const cleanDuration =
      Number.isFinite(durationSeconds) && durationSeconds > 0
        ? Math.floor(durationSeconds)
        : item.durationSeconds || 0;
    const nextProgress = cleanDuration > 0
      ? Math.min(cleanProgress, cleanDuration)
      : cleanProgress;

    let changed = false;
    if (nextProgress !== item.progressSeconds) {
      item.progressSeconds = nextProgress;
      changed = true;
    }
    if (cleanDuration > 0 && cleanDuration !== item.durationSeconds) {
      item.durationSeconds = cleanDuration;
      changed = true;
    }
    if (title && isPlaceholderTitle(item.title)) {
      item.title = title.trim();
      changed = true;
    }
    if (channel && !item.channel) {
      item.channel = channel.trim();
      changed = true;
    }

    if (changed) {
      item.lastWatchedAt = Date.now();
      await saveWatchLaterItems(items);
    }
    return { ok: true, inList: true, item };
  });
}

async function handleOpenVideo(payload) {
  const { videoId, active = true } = payload || {};
  if (!videoId) return { ok: false };

  const [items, settings] = await Promise.all([
    getWatchLaterItems(),
    getSettings()
  ]);
  const item = items.find((entry) => entry.videoId === videoId);
  if (!item) return { ok: false };

  const rewindSeconds = settings.rewindSeconds;
  const targetSeconds = computeResumeSeconds(item.progressSeconds, rewindSeconds);
  if (targetSeconds > 0 && !item.isShorts) {
    await enqueueWrite(async () => {
      const store = await ext.storage.local.get(STORAGE_KEYS.PENDING_RESUME);
      const pending = store[STORAGE_KEYS.PENDING_RESUME] || {};
      const now = Date.now();

      for (const key of Object.keys(pending)) {
        if (now - (pending[key]?.requestedAt || 0) > PENDING_RESUME_TTL_MS) {
          delete pending[key];
        }
      }

      pending[videoId] = {
        targetSeconds,
        rewindSeconds,
        requestedAt: now
      };
      await ext.storage.local.set({ [STORAGE_KEYS.PENDING_RESUME]: pending });
    });
  }

  const targetUrl = buildWatchUrl(item, rewindSeconds);
  await ext.tabs.create({ url: targetUrl, active });
  return { ok: true, url: targetUrl, targetSeconds, rewindSeconds };
}

async function handleConsumePendingResume(videoId) {
  if (!videoId) return { ok: true, targetSeconds: 0, rewindSeconds: DEFAULT_SETTINGS.rewindSeconds };

  return enqueueWrite(async () => {
    const store = await ext.storage.local.get(STORAGE_KEYS.PENDING_RESUME);
    const pending = store[STORAGE_KEYS.PENDING_RESUME] || {};
    const entry = pending[videoId];
    const now = Date.now();

    let targetSeconds = 0;
    let rewindSeconds = DEFAULT_SETTINGS.rewindSeconds;
    if (entry && now - (entry.requestedAt || 0) <= PENDING_RESUME_TTL_MS) {
      targetSeconds = entry.targetSeconds || 0;
      if (Number.isFinite(entry.rewindSeconds)) {
        rewindSeconds = entry.rewindSeconds;
      }
    }

    if (entry) {
      delete pending[videoId];
      await ext.storage.local.set({ [STORAGE_KEYS.PENDING_RESUME]: pending });
    }

    return { ok: true, targetSeconds, rewindSeconds };
  });
}

async function handleCheckVideoInList(videoId) {
  if (!videoId) return { ok: true, inList: false };
  const items = await getWatchLaterItems();
  const item = items.find((entry) => entry.videoId === videoId);
  return {
    ok: true,
    inList: Boolean(item),
    item: item || null
  };
}

async function handleSetPriority(payload) {
  const { videoId, priority } = payload || {};
  if (!videoId) return { ok: false };

  return enqueueWrite(async () => {
    const items = await getWatchLaterItems();
    const item = items.find((entry) => entry.videoId === videoId);
    if (!item) return { ok: false, error: 'Video not found in list.' };

    item.priority = typeof priority === 'boolean' ? priority : !item.priority;
    await saveWatchLaterItems(items);
    return { ok: true, item };
  });
}

ext.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const type = message?.type;
  const payload = message?.payload;

  const handler = async () => {
    switch (type) {
      case 'ADD_VIDEO':
        return handleAddVideo(payload);
      case 'REMOVE_VIDEO':
        return handleRemoveVideo(payload?.videoId);
      case 'RESTORE_VIDEO':
        return handleRestoreVideo(payload?.item);
      case 'SET_PRIORITY':
        return handleSetPriority(payload);
      case 'UPDATE_PROGRESS':
        return handleUpdateProgress(payload);
      case 'OPEN_VIDEO':
        return handleOpenVideo(payload);
      case 'CONSUME_PENDING_RESUME':
        return handleConsumePendingResume(payload?.videoId);
      case 'CHECK_VIDEO_IN_LIST':
        return handleCheckVideoInList(payload?.videoId);
      case 'GET_ITEMS': {
        const items = await getWatchLaterItems();
        return { ok: true, items };
      }
      case 'GET_SETTINGS': {
        const settings = await getSettings();
        return { ok: true, settings };
      }
      case 'SAVE_SETTINGS': {
        const settings = await saveSettings(payload);
        return { ok: true, settings };
      }
      case 'RESET_SETTINGS': {
        const settings = await saveSettings(DEFAULT_SETTINGS);
        return { ok: true, settings };
      }
      default:
        return { ok: false, error: `Unknown message type: ${type}` };
    }
  };

  handler()
    .then(sendResponse)
    .catch((err) => {
      console.error('[Watch LaYTer] Message handler error:', err);
      sendResponse({ ok: false, error: err?.message || 'Unexpected error' });
    });

  return true;
});

ext.storage.onChanged.addListener((changes, areaName) => {
  if (
    areaName === 'local' &&
    (changes[STORAGE_KEYS.ITEMS] || changes[STORAGE_KEYS.SETTINGS])
  ) {
    updateBadge();
  }
});

ext.runtime.onInstalled.addListener(() => {
  updateBadge();
});

ext.runtime.onStartup.addListener(() => {
  updateBadge();
});

updateBadge();
