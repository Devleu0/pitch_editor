// Service worker coordinating per-tab pitch state, tabCapture stream IDs, and offscreen document.

const tabStates = new Map();
const pendingStarts = new Map();
const desiredParams = new Map();
let creatingOffscreen = null;

function getDefaultState() {
  return {
    active: false,
    semitones: 0,
    volume: 1.0,
    mode: 'vocal',
    vocalOptimize: true
  };
}

function getCachedState(tabId) {
  return tabStates.get(tabId) || getDefaultState();
}

function updateBadge(tabId, state) {
  if (!state || !state.active) {
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    return;
  }
  const s = state.semitones;
  const text = s === 0 ? 'ON' : (s > 0 ? `+${s}` : `${s}`);
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({
    tabId,
    color: s === 0 ? '#64748b' : '#6366f1'
  }).catch(() => {});
}

async function hasOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL('offscreen.html');
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl]
    });
    return contexts.length > 0;
  }
  return false;
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) return;

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = chrome.offscreen
    .createDocument({
      url: 'offscreen.html',
      reasons: ['USER_MEDIA'],
      justification: 'Capture and pitch-shift tab audio in real time via Web Audio API.'
    })
    .catch((err) => {
      if (!String(err?.message || err).includes('Only a single offscreen')) {
        throw err;
      }
    })
    .finally(() => {
      creatingOffscreen = null;
    });

  await creatingOffscreen;
}

// Always query offscreen as the source of truth because MV3 service workers can sleep and lose RAM state.
async function getLiveTabState(tabId) {
  if (await hasOffscreenDocument()) {
    try {
      const res = await chrome.runtime.sendMessage({
        target: 'offscreen',
        type: 'GET_STATUS',
        tabId
      });
      if (res && res.ok) {
        if (res.active) {
          const live = {
            active: true,
            semitones: res.semitones,
            volume: res.volume,
            mode: res.mode || 'vocal',
            vocalOptimize: typeof res.vocalOptimize === 'boolean' ? res.vocalOptimize : true
          };
          tabStates.set(tabId, live);
          updateBadge(tabId, live);
          return live;
        }
        tabStates.delete(tabId);
        updateBadge(tabId, null);
        return getDefaultState();
      }
    } catch (_) {}
  }

  const cached = getCachedState(tabId);
  if (cached.active) {
    tabStates.delete(tabId);
    updateBadge(tabId, null);
  }
  return getDefaultState();
}

async function tryUpdateExisting(tabId, params) {
  if (!(await hasOffscreenDocument())) return false;
  try {
    const res = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'UPDATE_PARAMS',
      tabId,
      semitones: params.semitones,
      volume: params.volume,
      mode: params.mode,
      vocalOptimize: params.vocalOptimize
    });
    return Boolean(res && res.ok);
  } catch (_) {
    return false;
  }
}

async function startOrUpdateTab({ tabId, semitones, volume, mode, vocalOptimize }) {
  const prev = getCachedState(tabId);
  const next = {
    active: true,
    semitones: typeof semitones === 'number' ? semitones : prev.semitones,
    volume: typeof volume === 'number' ? volume : prev.volume,
    mode: mode === 'vocal' || mode === 'standard' ? mode : prev.mode,
    vocalOptimize: typeof vocalOptimize === 'boolean' ? vocalOptimize : prev.vocalOptimize
  };

  desiredParams.set(tabId, {
    semitones: next.semitones,
    volume: next.volume,
    mode: next.mode,
    vocalOptimize: next.vocalOptimize
  });

  if (pendingStarts.has(tabId)) {
    await pendingStarts.get(tabId);
    const latest = desiredParams.get(tabId) || next;
    if (await tryUpdateExisting(tabId, latest)) {
      const updated = { active: true, ...latest };
      tabStates.set(tabId, updated);
      updateBadge(tabId, updated);
      return { ok: true, state: updated };
    }
  }

  const startPromise = (async () => {
    // Always attempt to update an already-live offscreen pipeline FIRST.
    const latestBeforeStart = desiredParams.get(tabId) || next;
    if (await tryUpdateExisting(tabId, latestBeforeStart)) {
      const updated = { active: true, ...latestBeforeStart };
      tabStates.set(tabId, updated);
      updateBadge(tabId, updated);
      return { ok: true, state: updated };
    }

    await ensureOffscreenDocument();

    let streamId;
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    } catch (err) {
      const msg = String(err?.message || err);
      if (msg.includes('active stream')) {
        const retryLatest = desiredParams.get(tabId) || next;
        if (await tryUpdateExisting(tabId, retryLatest)) {
          const updated = { active: true, ...retryLatest };
          tabStates.set(tabId, updated);
          updateBadge(tabId, updated);
          return { ok: true, state: updated };
        }
      }
      throw err;
    }

    const latest = desiredParams.get(tabId) || next;
    const res = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'START_CAPTURE',
      tabId,
      streamId,
      semitones: latest.semitones,
      volume: latest.volume,
      mode: latest.mode,
      vocalOptimize: latest.vocalOptimize
    });

    if (!res || !res.ok) {
      throw new Error(res?.error || '오디오 캡처를 시작하지 못했습니다.');
    }

    const updated = { active: true, ...latest };
    tabStates.set(tabId, updated);
    updateBadge(tabId, updated);
    return { ok: true, state: updated };
  })();

  pendingStarts.set(tabId, startPromise);
  try {
    return await startPromise;
  } finally {
    if (pendingStarts.get(tabId) === startPromise) {
      pendingStarts.delete(tabId);
    }
  }
}

async function stopTab(tabId) {
  tabStates.delete(tabId);
  desiredParams.delete(tabId);
  updateBadge(tabId, null);

  if (await hasOffscreenDocument()) {
    try {
      await chrome.runtime.sendMessage({
        target: 'offscreen',
        type: 'STOP_CAPTURE',
        tabId
      });
    } catch (_) {}
  }

  return { ok: true, state: getDefaultState() };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target === 'offscreen') return false;

  if (message.type === 'GET_STATE') {
    getLiveTabState(message.tabId)
      .then((state) => sendResponse({ ok: true, state }))
      .catch(() => sendResponse({ ok: true, state: getDefaultState() }));
    return true;
  }

  if (message.type === 'START_OR_UPDATE') {
    startOrUpdateTab(message)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }

  if (message.type === 'STOP_TAB') {
    stopTab(message.tabId)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === 'OFFSCREEN_CAPTURE_ENDED') {
    tabStates.delete(message.tabId);
    desiredParams.delete(message.tabId);
    updateBadge(message.tabId, null);
    return false;
  }

  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  stopTab(tabId);
});
