const VOICES = {
  classic: { harmonics: [1, 0.45, 0.2, 0.1, 0.05], cutoff: 5000 },
  pure: { harmonics: [1], cutoff: 8000 },
  cello: { harmonics: [1, 0.7, 0.55, 0.4, 0.3, 0.22, 0.16, 0.12, 0.08], cutoff: 2200 },
};

export class Synth {
  /** Must be constructed inside a click handler, or the browser keeps it silent. */
  constructor(voice = "classic") {
    const ctx = (this.ctx = new AudioContext({ latencyHint: "interactive" }));
    this.osc = ctx.createOscillator();
    this.tone = new BiquadFilterNode(ctx, { type: "lowpass", Q: 0.5 });
    this.level = new GainNode(ctx, { gain: 0 });
    // Effects go between these two nodes: fxIn -> (delay, reverb, ...) -> fxOut.
    this.fxIn = new GainNode(ctx);
    this.fxOut = new GainNode(ctx, { gain: 0.5 });
    const limiter = new DynamicsCompressorNode(ctx, { threshold: -10, ratio: 12 });
    this.meter = new AnalyserNode(ctx, { fftSize: 2048 });
    this.osc.connect(this.tone).connect(this.level).connect(this.fxIn);
    this.fxIn.connect(this.fxOut).connect(limiter).connect(this.meter).connect(ctx.destination);
    this.setVoice(voice);
    this.osc.start();
    ctx.resume();
  }
  setVoice(name) {
    const v = VOICES[name];
    const imag = new Float32Array([0, ...v.harmonics]);
    this.osc.setPeriodicWave(this.ctx.createPeriodicWave(new Float32Array(imag.length), imag));
    this.tone.frequency.setTargetAtTime(v.cutoff, this.ctx.currentTime, 0.02);
  }
  /** volume is 0..1 hand position; squared so it sounds even to the ear */
  play(hz, volume) {
    const t = this.ctx.currentTime;
    this.osc.frequency.setTargetAtTime(hz, t, 0.015);
    this.level.gain.setTargetAtTime(volume * volume, t, 0.025);
  }
  silence() { this.level.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04); }
  close() {
    this.silence();
    return new Promise((r) => setTimeout(() => r(this.ctx.close()), 200));
  }
}
