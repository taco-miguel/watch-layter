(() => {
  'use strict';

  const ext = globalThis.browser ?? globalThis.chrome;

  /**
   * Formats seconds as MM:SS or HH:MM:SS.
   * @param {number} totalSeconds
   * @returns {string}
   */
  function formatTime(totalSeconds) {
    if (!Number.isFinite(totalSeconds) || totalSeconds < 0) {
      return '0:00';
    }
    const rounded = Math.floor(totalSeconds);
    const hours = Math.floor(rounded / 3600);
    const minutes = Math.floor((rounded % 3600) / 60);
    const seconds = rounded % 60;

    const ss = String(seconds).padStart(2, '0');
    if (hours > 0) {
      const mm = String(minutes).padStart(2, '0');
      return `${hours}:${mm}:${ss}`;
    }
    return `${minutes}:${ss}`;
  }

  /**
   * Extracts YouTube videoId and canonical URL from a YouTube URL string.
   * @param {string} rawUrl
   * @param {string} baseOrigin
   * @returns {{ videoId: string, isShorts: boolean, canonicalUrl: string } | null}
   */
  function extractVideoInfoFromUrl(rawUrl, baseOrigin = 'https://www.youtube.com') {
    if (!rawUrl || typeof rawUrl !== 'string') return null;

    let parsed;
    try {
      parsed = new URL(rawUrl, baseOrigin);
    } catch {
      return null;
    }

    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    const isYoutubeHost =
      host === 'youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'music.youtube.com' ||
      host === 'youtu.be';

    if (!isYoutubeHost) return null;

    let videoId = '';
    let isShorts = false;

    if (host === 'youtu.be') {
      videoId = parsed.pathname.split('/').filter(Boolean)[0] || '';
    } else if (parsed.pathname === '/watch') {
      videoId = parsed.searchParams.get('v') || '';
    } else if (parsed.pathname.startsWith('/shorts/')) {
      videoId = parsed.pathname.split('/')[2] || '';
      isShorts = true;
    } else if (parsed.pathname.startsWith('/live/')) {
      videoId = parsed.pathname.split('/')[2] || '';
    }

    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
      return null;
    }

    const canonicalUrl = isShorts
      ? `https://www.youtube.com/shorts/${videoId}`
      : `https://www.youtube.com/watch?v=${videoId}`;

    return { videoId, isShorts, canonicalUrl };
  }

  /**
   * Sends a runtime message safely using Promise or callback API.
   * @param {object} message
   * @returns {Promise<any>}
   */
  async function safeSendMessage(message) {
    try {
      if (!ext?.runtime?.id) return null;
      if (globalThis.browser?.runtime?.sendMessage) {
        return (await globalThis.browser.runtime.sendMessage(message)) || null;
      }
      return await new Promise((resolve) => {
        ext.runtime.sendMessage(message, (response) => {
          if (ext.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(response || null);
        });
      });
    } catch {
      return null;
    }
  }

  globalThis.YTWL_UTILS = {
    ext,
    formatTime,
    extractVideoInfoFromUrl,
    safeSendMessage
  };
})();
