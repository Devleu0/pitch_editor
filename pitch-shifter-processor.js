// Real-time pitch shifter AudioWorkletProcessor supporting two modes:
//   mode 0 (Vocal / WSOLA): Waveform-similarity cross-correlation aligned overlap-add.
//                           Aligns each grain splice to the vocal pitch cycle to minimize
//                           metallic comb filtering, phasing, and doubling artifacts.
//   mode 1 (Standard / Hann): Classic dual-tap constant-sum Hann window shifter.

class PitchShifterProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      {
        name: 'pitchRatio',
        defaultValue: 1.0,
        minValue: 0.25,
        maxValue: 4.0,
        automationRate: 'k-rate'
      },
      {
        name: 'mode',
        defaultValue: 0, // 0 = vocal (WSOLA), 1 = standard (Hann)
        minValue: 0,
        maxValue: 1,
        automationRate: 'k-rate'
      }
    ];
  }

  constructor() {
    super();
    this.bufferSize = 32768; // ~682ms at 48kHz
    this.bufferMask = this.bufferSize - 1;
    this.buffers = [];
    this.monoBuffer = new Float32Array(this.bufferSize);
    this.writeIndex = 0;

    // Shared smoothing
    this.currentRatio = 1.0;
    this.wetMix = 0.0;

    // Standard Hann dual-tap state
    this.windowSize = 2048;
    this.minDelay = 64;
    this.phase = 0;

    // Vocal WSOLA (phase-aligned overlap-add) state
    this.hopSize = 1024; // ~21.3ms crossfade hop at 48kHz
    this.corrLen = 256;  // correlation comparison length
    this.searchRange = 512; // ~10.6ms search radius (covers vocal pitch down to ~95Hz)
    this.minSafety = 192;
    this.hopIdx = 0;
    this.posA = 0; // active grain read position (continuous float index)
    this.posB = 0; // incoming aligned grain read position
    this.wsolaInitialized = false;
  }

  ensureChannels(channelCount) {
    while (this.buffers.length < channelCount) {
      this.buffers.push(new Float32Array(this.bufferSize));
    }
  }

  wrapPos(pos) {
    let p = pos % this.bufferSize;
    if (p < 0) p += this.bufferSize;
    return p;
  }

  readInterpolated(buffer, pos) {
    const wrapped = this.wrapPos(pos);
    const i0 = Math.floor(wrapped) & this.bufferMask;
    const i1 = (i0 + 1) & this.bufferMask;
    const frac = wrapped - Math.floor(wrapped);
    return buffer[i0] + (buffer[i1] - buffer[i0]) * frac;
  }

  getDelayFromWrite(readPos) {
    let d = this.writeIndex - readPos;
    while (d < 0) d += this.bufferSize;
    while (d >= this.bufferSize) d -= this.bufferSize;
    return d;
  }

  getNominalDelay(ratio) {
    // Ensure when pitch is shifted UP (ratio > 1), the grain never catches up to writeIndex
    if (ratio > 1.0) {
      const catchUp = Math.ceil((ratio - 1.0) * (this.hopSize * 2));
      return this.minSafety + this.searchRange + catchUp + 128;
    }
    return this.minSafety + this.searchRange + 256;
  }

  // Finds the candidate read position around nominalDelay whose waveform best matches posA.
  findBestMatch(refPos, ratio) {
    const nominalDelay = this.getNominalDelay(ratio);
    const centerPos = this.writeIndex - nominalDelay;
    const refBase = Math.floor(this.wrapPos(refPos));
    const mono = this.monoBuffer;
    const mask = this.bufferMask;
    const corrLen = this.corrLen;
    const search = this.searchRange;

    // Coarse search (step 2 samples) for very low CPU usage
    let bestOffset = 0;
    let bestScore = -1e30;

    for (let off = -search; off <= search; off += 2) {
      const candBase = (Math.floor(this.wrapPos(centerPos + off)));
      let num = 0.0;
      let denA = 0.0;
      let denB = 0.0;

      for (let k = 0; k < corrLen; k += 2) {
        const a = mono[(refBase + k) & mask];
        const b = mono[(candBase + k) & mask];
        num += a * b;
        denA += a * a;
        denB += b * b;
      }

      const energy = denA * denB;
      const score = energy > 1e-10 ? num / Math.sqrt(energy) : 0.0;
      if (score > bestScore) {
        bestScore = score;
        bestOffset = off;
      }
    }

    // Fine refinement (±1 sample around coarse winner)
    let refinedOffset = bestOffset;
    for (let off = bestOffset - 1; off <= bestOffset + 1; off++) {
      if (off < -search || off > search || off === bestOffset) continue;
      const candBase = Math.floor(this.wrapPos(centerPos + off));
      let num = 0.0;
      let denA = 0.0;
      let denB = 0.0;

      for (let k = 0; k < corrLen; k += 2) {
        const a = mono[(refBase + k) & mask];
        const b = mono[(candBase + k) & mask];
        num += a * b;
        denA += a * a;
        denB += b * b;
      }

      const energy = denA * denB;
      const score = energy > 1e-10 ? num / Math.sqrt(energy) : 0.0;
      if (score > bestScore) {
        bestScore = score;
        refinedOffset = off;
      }
    }

    return this.wrapPos(centerPos + refinedOffset);
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0 || !output || output.length === 0) {
      return true;
    }

    const numChannels = Math.min(input.length, output.length);
    const numSamples = output[0].length;
    this.ensureChannels(numChannels);

    const targetRatio = parameters.pitchRatio[0];
    const mode = Math.round(parameters.mode[0]);
    const isBypassTarget = Math.abs(targetRatio - 1.0) < 0.0005;
    const targetWet = isBypassTarget ? 0.0 : 1.0;

    const twoPi = 2.0 * Math.PI;
    const invWindow = 1.0 / this.windowSize;
    const invHop = 1.0 / this.hopSize;
    const mask = this.bufferMask;

    if (!this.wsolaInitialized) {
      const initDelay = this.getNominalDelay(targetRatio);
      this.posA = this.wrapPos(this.writeIndex - initDelay);
      this.posB = this.posA;
      this.hopIdx = 0;
      this.wsolaInitialized = true;
    }

    for (let i = 0; i < numSamples; i++) {
      // Smooth parameter changes to prevent clicks/zipper noise
      this.currentRatio += (targetRatio - this.currentRatio) * 0.0025;
      this.wetMix += (targetWet - this.wetMix) * 0.004;

      // Write input samples to per-channel ring buffers + mono analysis buffer
      let monoSum = 0.0;
      for (let ch = 0; ch < numChannels; ch++) {
        const s = input[ch][i];
        this.buffers[ch][this.writeIndex] = s;
        monoSum += s;
      }
      this.monoBuffer[this.writeIndex] = monoSum / numChannels;

      if (mode === 1) {
        // ---- Standard Hann Dual-Tap Mode ----
        const phaseInc = (1.0 - this.currentRatio) * invWindow;
        this.phase += phaseInc;
        if (this.phase >= 1.0) this.phase -= Math.floor(this.phase);
        if (this.phase < 0.0) this.phase += Math.ceil(-this.phase);

        const p0 = this.phase;
        let p1 = this.phase + 0.5;
        if (p1 >= 1.0) p1 -= 1.0;

        const delay0 = p0 * this.windowSize + this.minDelay;
        const delay1 = p1 * this.windowSize + this.minDelay;
        const w0 = 0.5 * (1.0 - Math.cos(twoPi * p0));
        const w1 = 0.5 * (1.0 - Math.cos(twoPi * p1));

        for (let ch = 0; ch < numChannels; ch++) {
          const inSample = input[ch][i];
          if (this.wetMix < 0.0005) {
            output[ch][i] = inSample;
          } else {
            const buf = this.buffers[ch];
            const s0 = this.readInterpolated(buf, this.writeIndex - delay0);
            const s1 = this.readInterpolated(buf, this.writeIndex - delay1);
            const shifted = s0 * w0 + s1 * w1;
            output[ch][i] = inSample * (1.0 - this.wetMix) + shifted * this.wetMix;
          }
        }
      } else {
        // ---- Vocal WSOLA Mode (Phase-Aligned Overlap-Add) ----
        // Trigger new aligned grain every hopSize samples
        if (this.hopIdx >= this.hopSize) {
          this.hopIdx = 0;
          // Incoming grain B becomes the active outgoing grain A
          this.posA = this.posB;
          // Find a new grain B aligned to posA at the safe nominal delay
          this.posB = this.findBestMatch(this.posA, this.currentRatio);
        }

        // Guard against posA getting too close to writeIndex during sudden ratio jumps
        const dA = this.getDelayFromWrite(this.posA);
        if (dA < 32 || dA > this.bufferSize - 128) {
          this.posA = this.wrapPos(this.writeIndex - this.getNominalDelay(this.currentRatio));
        }

        // Equal-sum raised-cosine crossfade from A -> B
        const fade = 0.5 * (1.0 - Math.cos(Math.PI * (this.hopIdx * invHop)));
        const gainA = 1.0 - fade;
        const gainB = fade;

        for (let ch = 0; ch < numChannels; ch++) {
          const inSample = input[ch][i];
          if (this.wetMix < 0.0005) {
            output[ch][i] = inSample;
          } else {
            const buf = this.buffers[ch];
            const sA = this.readInterpolated(buf, this.posA);
            const sB = this.readInterpolated(buf, this.posB);
            const shifted = sA * gainA + sB * gainB;
            output[ch][i] = inSample * (1.0 - this.wetMix) + shifted * this.wetMix;
          }
        }

        this.posA = this.wrapPos(this.posA + this.currentRatio);
        this.posB = this.wrapPos(this.posB + this.currentRatio);
        this.hopIdx++;
      }

      this.writeIndex = (this.writeIndex + 1) & mask;
    }

    return true;
  }
}

registerProcessor('pitch-shifter-processor', PitchShifterProcessor);
