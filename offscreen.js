// Manages Web Audio pipelines per captured tab inside the MV3 offscreen document.
// This document stays alive as long as audio is playing, making it the source of truth
// even when the MV3 service worker (background.js) goes idle and restarts.

const pipelines = new Map();

function semitonesToRatio(semitones) {
  return Math.pow(2, semitones / 12);
}

function isPipelineAlive(pipeline) {
  if (!pipeline || !pipeline.stream) return false;
  const tracks = pipeline.stream.getAudioTracks();
  return tracks.length > 0 && tracks[0].readyState === 'live' && pipeline.audioCtx.state !== 'closed';
}

// Gentle dynamic EQ compensating for shifted vocal formants:
// - Pitch UP: adds low-mid warmth & tames harsh 3.2kHz "chipmunk" bite
// - Pitch DOWN: trims muddy 260Hz boom & restores 3.2kHz vocal clarity
function applyVocalToneEQ(pipeline, semitones, vocalOptimize, immediate = false) {
  const { audioCtx, lowMidFilter, presenceFilter } = pipeline;
  const now = audioCtx.currentTime;
  const enabled = Boolean(vocalOptimize) && Math.abs(semitones) > 0.05;

  const clamped = Math.max(-12, Math.min(12, semitones));
  const lowMidGain = enabled ? clamped * 0.42 : 0;   // +5.0 dB at +12st, -5.0 dB at -12st
  const presenceGain = enabled ? -clamped * 0.34 : 0; // -4.1 dB at +12st, +4.1 dB at -12st

  if (immediate) {
    lowMidFilter.gain.setValueAtTime(lowMidGain, now);
    presenceFilter.gain.setValueAtTime(presenceGain, now);
  } else {
    lowMidFilter.gain.setTargetAtTime(lowMidGain, now, 0.02);
    presenceFilter.gain.setTargetAtTime(presenceGain, now, 0.02);
  }
}

function getStatus(tabId) {
  const pipeline = pipelines.get(tabId);
  if (!isPipelineAlive(pipeline)) {
    if (pipeline) {
      stopCapture(tabId);
    }
    return {
      ok: true,
      active: false,
      semitones: 0,
      volume: 1.0,
      mode: 'vocal',
      vocalOptimize: true
    };
  }
  return {
    ok: true,
    active: true,
    semitones: pipeline.semitones,
    volume: pipeline.volume,
    mode: pipeline.mode,
    vocalOptimize: pipeline.vocalOptimize
  };
}

async function startCapture({
  tabId,
  streamId,
  semitones = 0,
  volume = 1.0,
  mode = 'vocal',
  vocalOptimize = true
}) {
  await stopCapture(tabId);

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId
      }
    },
    video: false
  });

  const audioCtx = new AudioContext({ latencyHint: 'interactive' });
  await audioCtx.audioWorklet.addModule(
    chrome.runtime.getURL('pitch-shifter-processor.js')
  );

  const source = audioCtx.createMediaStreamSource(stream);
  const pitchNode = new AudioWorkletNode(audioCtx, 'pitch-shifter-processor', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2]
  });

  const lowMidFilter = audioCtx.createBiquadFilter();
  lowMidFilter.type = 'peaking';
  lowMidFilter.frequency.setValueAtTime(260, audioCtx.currentTime);
  lowMidFilter.Q.setValueAtTime(0.85, audioCtx.currentTime);

  const presenceFilter = audioCtx.createBiquadFilter();
  presenceFilter.type = 'peaking';
  presenceFilter.frequency.setValueAtTime(3200, audioCtx.currentTime);
  presenceFilter.Q.setValueAtTime(1.0, audioCtx.currentTime);

  const gainNode = audioCtx.createGain();

  const ratio = semitonesToRatio(semitones);
  const modeValue = mode === 'standard' ? 1 : 0;
  pitchNode.parameters.get('pitchRatio').setValueAtTime(ratio, audioCtx.currentTime);
  pitchNode.parameters.get('mode').setValueAtTime(modeValue, audioCtx.currentTime);
  gainNode.gain.setValueAtTime(volume, audioCtx.currentTime);

  source.connect(pitchNode);
  pitchNode.connect(lowMidFilter);
  lowMidFilter.connect(presenceFilter);
  presenceFilter.connect(gainNode);
  gainNode.connect(audioCtx.destination);

  const [audioTrack] = stream.getAudioTracks();
  if (audioTrack) {
    audioTrack.addEventListener('ended', () => {
      stopCapture(tabId);
      chrome.runtime.sendMessage({ type: 'OFFSCREEN_CAPTURE_ENDED', tabId }).catch(() => {});
    });
  }

  const pipeline = {
    stream,
    audioCtx,
    source,
    pitchNode,
    lowMidFilter,
    presenceFilter,
    gainNode,
    semitones,
    volume,
    mode,
    vocalOptimize
  };
  applyVocalToneEQ(pipeline, semitones, vocalOptimize, true);
  pipelines.set(tabId, pipeline);
}

function updateParams({ tabId, semitones, volume, mode, vocalOptimize }) {
  const pipeline = pipelines.get(tabId);
  if (!isPipelineAlive(pipeline)) {
    if (pipeline) {
      stopCapture(tabId);
    }
    return false;
  }

  const { audioCtx, pitchNode, gainNode } = pipeline;
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  const now = audioCtx.currentTime;

  if (typeof semitones === 'number') {
    pipeline.semitones = semitones;
    const ratio = semitonesToRatio(semitones);
    pitchNode.parameters.get('pitchRatio').setTargetAtTime(ratio, now, 0.015);
  }
  if (typeof volume === 'number') {
    pipeline.volume = volume;
    gainNode.gain.setTargetAtTime(volume, now, 0.015);
  }
  if (mode === 'vocal' || mode === 'standard') {
    pipeline.mode = mode;
    pitchNode.parameters.get('mode').setValueAtTime(mode === 'standard' ? 1 : 0, now);
  }
  if (typeof vocalOptimize === 'boolean') {
    pipeline.vocalOptimize = vocalOptimize;
  }

  applyVocalToneEQ(pipeline, pipeline.semitones, pipeline.vocalOptimize, false);
  return true;
}

async function stopCapture(tabId) {
  const pipeline = pipelines.get(tabId);
  if (!pipeline) return;
  pipelines.delete(tabId);

  try {
    pipeline.source.disconnect();
    pipeline.pitchNode.disconnect();
    pipeline.lowMidFilter.disconnect();
    pipeline.presenceFilter.disconnect();
    pipeline.gainNode.disconnect();
  } catch (_) {}

  try {
    pipeline.stream.getTracks().forEach((track) => track.stop());
  } catch (_) {}

  try {
    if (pipeline.audioCtx.state !== 'closed') {
      await pipeline.audioCtx.close();
    }
  } catch (_) {}
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target !== 'offscreen') return false;

  if (message.type === 'GET_STATUS') {
    sendResponse(getStatus(message.tabId));
    return false;
  }

  if (message.type === 'START_CAPTURE') {
    startCapture(message)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }

  if (message.type === 'UPDATE_PARAMS') {
    const ok = updateParams(message);
    sendResponse({ ok });
    return false;
  }

  if (message.type === 'STOP_CAPTURE') {
    stopCapture(message.tabId)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  return false;
});
