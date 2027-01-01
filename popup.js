const statusDot = document.getElementById('statusDot');
const statusText = document.getElementById('statusText');
const errorBox = document.getElementById('errorBox');
const pitchValue = document.getElementById('pitchValue');
const pitchRatio = document.getElementById('pitchRatio');
const pitchSlider = document.getElementById('pitchSlider');
const volumeSlider = document.getElementById('volumeSlider');
const volumeValue = document.getElementById('volumeValue');
const toggleBtn = document.getElementById('toggleBtn');
const stopBtn = document.getElementById('stopBtn');
const resetPitchBtn = document.getElementById('resetPitchBtn');
const stepButtons = document.querySelectorAll('.btn-chip[data-delta]');
const modeButtons = document.querySelectorAll('.mode-btn[data-mode]');
const vocalOptimizeChk = document.getElementById('vocalOptimizeChk');

let currentTabId = null;
let state = {
  active: false,
  semitones: 0,
  volume: 1.0,
  mode: 'vocal',
  vocalOptimize: true
};
let isRestrictedPage = false;

function formatSemitones(val) {
  const fixed = val.toFixed(1);
  return val > 0 ? `+${fixed}` : fixed;
}

function showError(msg) {
  if (!msg) {
    errorBox.hidden = true;
    errorBox.textContent = '';
    return;
  }
  errorBox.hidden = false;
  errorBox.textContent = msg;
}

function render() {
  const ratio = Math.pow(2, state.semitones / 12);
  pitchValue.textContent = formatSemitones(state.semitones);
  const label = state.semitones === 0 ? '원음' : (state.semitones > 0 ? '높음' : '낮음');
  pitchRatio.textContent = `배율 ×${ratio.toFixed(3)} · ${label}`;

  pitchSlider.value = String(state.semitones);
  const volPercent = Math.round(state.volume * 100);
  volumeSlider.value = String(volPercent);
  volumeValue.textContent = `${volPercent}%`;

  modeButtons.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === state.mode);
  });
  vocalOptimizeChk.checked = Boolean(state.vocalOptimize);

  statusDot.classList.toggle('active', state.active);
  statusText.classList.toggle('active', state.active);
  statusText.textContent = state.active ? '적용 중' : '대기 중';

  toggleBtn.textContent = state.active ? '적용 중' : '이 탭에 적용';
  toggleBtn.disabled = isRestrictedPage || state.active;
  stopBtn.disabled = isRestrictedPage || !state.active;
}

async function applyParams({ autoStart = true } = {}) {
  if (isRestrictedPage || currentTabId === null) return;
  if (!autoStart && !state.active) return;

  showError('');
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'START_OR_UPDATE',
      tabId: currentTabId,
      semitones: state.semitones,
      volume: state.volume,
      mode: state.mode,
      vocalOptimize: state.vocalOptimize
    });
    if (!res || !res.ok) {
      showError(res?.error || '오디오 제어에 실패했습니다.');
      return;
    }
    state = res.state;
    render();
  } catch (err) {
    showError(String(err?.message || err));
  }
}

async function stopCurrentTab() {
  if (currentTabId === null) return;
  showError('');
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'STOP_TAB',
      tabId: currentTabId
    });
    if (res && res.ok) {
      state = res.state;
      render();
    }
  } catch (err) {
    showError(String(err?.message || err));
  }
}

function clampSemitones(val) {
  return Math.max(-12, Math.min(12, Math.round(val * 2) / 2));
}

pitchSlider.addEventListener('input', () => {
  state.semitones = parseFloat(pitchSlider.value);
  render();
  applyParams({ autoStart: true });
});

volumeSlider.addEventListener('input', () => {
  state.volume = parseFloat(volumeSlider.value) / 100;
  render();
  applyParams({ autoStart: false });
});

modeButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    state.mode = btn.dataset.mode;
    render();
    applyParams({ autoStart: false });
  });
});

vocalOptimizeChk.addEventListener('change', () => {
  state.vocalOptimize = vocalOptimizeChk.checked;
  render();
  applyParams({ autoStart: false });
});

stepButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const delta = parseFloat(btn.dataset.delta);
    state.semitones = clampSemitones(state.semitones + delta);
    render();
    applyParams({ autoStart: true });
  });
});

resetPitchBtn.addEventListener('click', () => {
  state.semitones = 0;
  render();
  applyParams({ autoStart: false });
});

toggleBtn.addEventListener('click', () => {
  applyParams({ autoStart: true });
});

stopBtn.addEventListener('click', () => {
  stopCurrentTab();
});

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || typeof tab.id !== 'number') {
    isRestrictedPage = true;
    showError('활성 탭을 찾을 수 없습니다.');
    render();
    return;
  }

  currentTabId = tab.id;
  const url = tab.url || '';
  if (
    url.startsWith('chrome://') ||
    url.startsWith('edge://') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('about:')
  ) {
    isRestrictedPage = true;
    showError('브라우저 내부 페이지에서는 오디오를 캡처할 수 없습니다.');
    render();
    return;
  }

  try {
    const res = await chrome.runtime.sendMessage({
      type: 'GET_STATE',
      tabId: currentTabId
    });
    if (res && res.ok && res.state) {
      state = res.state;
    }
  } catch (_) {}

  render();
}

init();
