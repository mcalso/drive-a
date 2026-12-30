/**
 * Procedural WebAudio 3.5" Floppy Drive Stepper Motor & PC Speaker Synthesizer.
 * Produces authentic mechanical clunks, track-seeking stepper ticks, and erase buzzes
 * with zero external audio assets.
 */

export class FloppyAudio {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.lastCylinder = 0;
    this.lastStepAt = 0;
  }

  _ensureCtx() {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  unlock() {
    this._ensureCtx();
  }

  setEnabled(on) {
    this.enabled = Boolean(on);
    if (this.enabled) this._ensureCtx();
  }

  /** Mechanical plastic insertion CLUNK + track 0 calibration rattle. */
  playInsert() {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    // Heavy latch thud
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.09);
    gain.gain.setValueAtTime(0.32, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.12);

    // Track 0 head seek burst (6 rapid stepper ticks)
    for (let i = 0; i < 6; i++) {
      this._scheduleTick(ctx, now + 0.14 + i * 0.028, 125 + i * 9, 0.09, 'sawtooth');
    }
  }

  /** Spring-loaded mechanical eject KA-CHUNK. */
  playEject() {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    this._scheduleTick(ctx, now, 220, 0.16, 'square');
    this._scheduleTick(ctx, now + 0.06, 95, 0.22, 'triangle');
  }

  /** Authentic stepper-motor seek click whenever magnetic head touches sectors. */
  playHeadSeek(cylinder, op = 'READ') {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const nowMs = performance.now();
    if (nowMs - this.lastStepAt < 38) return;
    this.lastStepAt = nowMs;

    const now = ctx.currentTime;
    const delta = Math.min(8, Math.max(1, Math.abs(cylinder - this.lastCylinder)));
    this.lastCylinder = cylinder;

    const baseFreq = op === 'ERASE' ? 92 : op === 'WRITE' ? 148 : op === 'ROT' ? 68 : 185;
    const type = op === 'ERASE' ? 'sawtooth' : 'square';
    const steps = Math.min(4, delta);

    for (let i = 0; i < steps; i++) {
      const freq = baseFreq + (cylinder % 16) * 3.5 + i * 6;
      this._scheduleTick(ctx, now + i * 0.022, freq, op === 'ERASE' ? 0.11 : 0.065, type);
    }
  }

  /** Classic PC-speaker alert beep (FORMAT /U warning or countdown). */
  playBeep(freq = 880, duration = 0.09) {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.01);
  }

  _scheduleTick(ctx, startAt, freq, vol, wave = 'square') {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = wave;
    osc.frequency.setValueAtTime(freq, startAt);
    osc.frequency.exponentialRampToValueAtTime(Math.max(38, freq * 0.52), startAt + 0.018);

    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(900, startAt);
    filter.Q.setValueAtTime(1.8, startAt);

    gain.gain.setValueAtTime(vol, startAt);
    gain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.022);

    osc.connect(filter).connect(gain).connect(ctx.destination);
    osc.start(startAt);
    osc.stop(startAt + 0.026);
  }
}
