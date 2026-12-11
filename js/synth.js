const series = (n, amp) => Array.from({ length: n }, (_, i) => amp(i + 1));

/**
 * harmonics: strength of the fundamental, 2nd harmonic, ...    cutoff: brightness, Hz
 * gain: evens out loudness between sounds
 * Optional: detune (cents, a second oscillator for thickness), vibrato (cents),
 * breath (0..1 of air noise), formants ([Hz, dB] vocal-tract peaks).
 */
export const VOICES = {
  classic: { label: "Classic theremin", harmonics: [1, 0.45, 0.2, 0.1, 0.05], cutoff: 5000, gain: 1 },
  pure: { label: "Pure", harmonics: [1], cutoff: 8000, gain: 0.88 },
  cello: { label: "Cello", harmonics: [1, 0.7, 0.55, 0.4, 0.3, 0.22, 0.16, 0.12, 0.08], cutoff: 2200, gain: 1.33 },
  strings: { label: "Strings", harmonics: series(24, (n) => 1 / n), cutoff: 3200, gain: 1.1, detune: 14, vibrato: 7 },
  flute: { label: "Flute", harmonics: [1, 0.3, 0.12, 0.04], cutoff: 4000, gain: 0.93, vibrato: 6, breath: 0.12 },
  choir: { label: "Choir", harmonics: series(24, (n) => 1 / n ** 1.2), cutoff: 4000, gain: 0.63, detune: 10, vibrato: 12,
    formants: [[750, 12], [1150, 9], [2800, 10]] },
  organ: { label: "Organ", harmonics: [1, 0.8, 0.6, 0.5, 0, 0.35, 0, 0.4], cutoff: 6000, gain: 1.27 },
  glass: { label: "Glass", harmonics: [1, 0, 0.12, 0.5, 0, 0, 0, 0, 0.2, 0, 0, 0.08], cutoff: 9000, gain: 0.95, detune: 5 },
  lead: { label: "Synth lead", harmonics: series(32, (n) => 1 / n), cutoff: 7000, gain: 1.1, detune: 20 },
  retro: { label: "Retro game", harmonics: series(31, (n) => (n % 2 ? 1 / n : 0)), cutoff: 9000, gain: 0.7 },
};

function noise(ctx, seconds) {
  const buffer = ctx.createBuffer(1, Math.round(seconds * ctx.sampleRate), ctx.sampleRate);
  buffer.getChannelData(0).forEach((_, i, data) => { data[i] = Math.random() * 2 - 1; });
  return buffer;
}
/** A made-up room: noise that dies away over a few seconds. */
function roomEcho(ctx, seconds = 3, preDelay = 0.015) {
  const rate = ctx.sampleRate, n = Math.round(seconds * rate), start = Math.round(preDelay * rate);
  const buffer = ctx.createBuffer(2, n, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = start, dull = 0; i < n; i++) {
      const age = i / n;
      dull += (1 - 0.85 * age) * (Math.random() * 2 - 1 - dull); // highs fade first
      data[i] = dull * Math.exp(-6 * age);
    }
  }
  return buffer;
}
const SATURATE = Float32Array.from({ length: 1025 }, (_, i) => Math.tanh(3 * (i / 512 - 1)) / Math.tanh(3));

const VOICE_COUNT = 5; // the root plus four finger notes

export class Synth {
  /** Must be constructed inside a click handler, or the browser keeps it silent. */
  constructor(voice = "classic") {
    const ctx = (this.ctx = new AudioContext({ latencyHint: "interactive" }));
    this.tone = new BiquadFilterNode(ctx, { type: "lowpass", Q: 0.5 });
    this.level = new GainNode(ctx, { gain: 0 });
    // Tone-shaping effects sit before the volume control, so moving the volume
    // hand doesn't change their character:
    //   voiceOut -> clean or drive+saturate -> crushIn -> bitcrusher -> level
    // Space effects go between fxIn and fxOut, so they ring on after the note.
    this.clean = new GainNode(ctx);
    this.drive = new GainNode(ctx);
    const saturate = new WaveShaperNode(ctx, { curve: SATURATE, oversample: "4x" });
    this.dirty = new GainNode(ctx, { gain: 0 });
    const crushIn = new GainNode(ctx, { channelCount: 1, channelCountMode: "explicit" });
    this.reverbSend = new GainNode(ctx, { gain: 0 });
    this.delaySend = new GainNode(ctx, { gain: 0 });
    const delay = new DelayNode(ctx, { delayTime: 0.36, maxDelayTime: 1 });
    const darken = new BiquadFilterNode(ctx, { type: "lowpass", frequency: 2800 });
    const feedback = new GainNode(ctx, { gain: 0.5 }); // each echo is half as loud as the last
    const reverb = new ConvolverNode(ctx, { buffer: roomEcho(ctx) });
    this.fxIn = new GainNode(ctx);
    this.fxOut = new GainNode(ctx, { gain: 0.5 });
    const limiter = new DynamicsCompressorNode(ctx, { threshold: -10, ratio: 12 });
    this.meter = new AnalyserNode(ctx, { fftSize: 2048 });
    this.fxIn.connect(this.delaySend).connect(delay).connect(this.fxOut);
    delay.connect(darken).connect(feedback).connect(delay);
    this.fxIn.connect(this.reverbSend).connect(reverb).connect(this.fxOut);
    ctx.audioWorklet.addModule(new URL("./bitcrusher.js", import.meta.url)).then(() => {
      this.crusher = new AudioWorkletNode(ctx, "bitcrusher", { numberOfInputs: 1, outputChannelCount: [1] });
      crushIn.disconnect();
      crushIn.connect(this.crusher).connect(this.level);
    }).catch((e) => { if (ctx.state !== "closed") console.warn("Bitcrusher unavailable:", e); });
    const vibrato = new OscillatorNode(ctx, { frequency: 5.5 });
    this.vibrato = new GainNode(ctx, { gain: 0 });
    vibrato.connect(this.vibrato);
    vibrato.start();
    this.voices = Array.from({ length: VOICE_COUNT }, (_, i) => {
      const gain = new GainNode(ctx, { gain: i ? 0 : 1 });
      const osc = new OscillatorNode(ctx), osc2 = new OscillatorNode(ctx);
      const mix2 = new GainNode(ctx, { gain: 0 }); // the thickening oscillator
      osc.connect(gain).connect(this.tone);
      osc2.connect(mix2).connect(gain);
      for (const o of [osc, osc2]) { this.vibrato.connect(o.detune); o.start(); }
      return { osc, osc2, mix2, gain };
    });

    // tone -> three formant peaks (flat unless the sound uses them) -> voiceOut
    this.voiceOut = new GainNode(ctx);
    this.formants = [1, 2, 3].map(() => new BiquadFilterNode(ctx, { type: "peaking", Q: 5, gain: 0 }));
    [this.tone, ...this.formants, this.voiceOut].reduce((a, b) => a.connect(b));

    // breath: air noise around the note
    const air = new AudioBufferSourceNode(ctx, { buffer: noise(ctx, 2), loop: true });
    this.airBand = new BiquadFilterNode(ctx, { type: "bandpass", Q: 1.5 });
    this.breath = new GainNode(ctx, { gain: 0 });
    air.connect(this.airBand).connect(this.breath).connect(this.voiceOut);
    air.start();

    this.voiceOut.connect(this.clean).connect(crushIn);
    this.voiceOut.connect(this.drive).connect(saturate).connect(this.dirty).connect(crushIn);
    crushIn.connect(this.level).connect(this.fxIn);
    this.fxIn.connect(this.fxOut).connect(limiter).connect(this.meter).connect(ctx.destination);
    this.setVoice(voice);
    ctx.resume();
  }
  setVoice(name) {
    const v = VOICES[name], t = this.ctx.currentTime;
    const ramp = (param, value) => param.setTargetAtTime(value, t, 0.02);
    const imag = new Float32Array([0, ...v.harmonics]);
    const wave = this.ctx.createPeriodicWave(new Float32Array(imag.length), imag);
    const tuning = v.detune ?? 0;
    for (const { osc, osc2, mix2 } of this.voices) {
      osc.setPeriodicWave(wave);
      osc2.setPeriodicWave(wave);
      ramp(osc.detune, -tuning / 2);
      ramp(osc2.detune, tuning / 2);
      ramp(mix2.gain, tuning ? 0.5 : 0); // equal levels would beat down to silence
    }
    this.formants.forEach((f, i) => {
      const [hz, dB] = v.formants?.[i] ?? [1000, 0];
      ramp(f.frequency, hz);
      ramp(f.gain, dB);
    });
    ramp(this.vibrato.gain, v.vibrato ?? 0);
    ramp(this.breath.gain, v.breath ?? 0);
    ramp(this.voiceOut.gain, v.gain);
    this.cutoff = v.cutoff;
    ramp(this.tone.frequency, v.cutoff);
    this.trim = v.harmonics.length > 1 ? 0.65 : 0; // a pure tone has no overtones to boost
  }
  /**
   * notes: up to 5 of { hz, on }. Silent ones still glide along, so a finger
   *   note fades in at its own pitch instead of swooping up to it.
   * volume: 0..1 hand position; squared so it sounds even to the ear
   * effects: levels 0..1 by name
   */
  play(notes, volume, { resonance = 0, reverb = 0, delay = 0, distortion = 0, bitcrusher = 0 } = {}) {
    const t = this.ctx.currentTime;
    const each = 1 / Math.sqrt(notes.filter((n) => n.on).length || 1); // chords about as loud as one note
    notes.forEach(({ hz, on }, i) => {
      this.voices[i].osc.frequency.setTargetAtTime(hz, t, 0.015);
      this.voices[i].osc2.frequency.setTargetAtTime(hz, t, 0.015);
      this.voices[i].gain.gain.setTargetAtTime(on ? each : 0, t, 0.03);
    });
    // Resonance: a filter peak on the root's third harmonic, following the pitch.
    const cutoff = resonance ? Math.min(this.cutoff, notes[0].hz * 3) : this.cutoff;
    this.tone.frequency.setTargetAtTime(cutoff, t, 0.03);
    this.tone.Q.setTargetAtTime(0.5 + 23.5 * resonance, t, 0.04); // dB
    this.clean.gain.setTargetAtTime(distortion ? 0 : 1, t, 0.03);
    this.dirty.gain.setTargetAtTime(distortion ? 0.85 - 0.15 * distortion : 0, t, 0.03);
    this.drive.gain.setTargetAtTime(0.5 * 24 ** distortion, t, 0.03);
    this.crusher?.parameters.get("amount").setTargetAtTime(bitcrusher, t, 0.02);
    this.delaySend.gain.setTargetAtTime(0.8 * delay, t, 0.04);
    this.reverbSend.gain.setTargetAtTime(1.8 * reverb, t, 0.04);
    const trim = 1 - (distortion ? 0 : this.trim * resonance); // the peak is loud, unless distortion flattens it
    this.airBand.frequency.setTargetAtTime(Math.min(6000, notes[0].hz * 2), t, 0.02);
    this.level.gain.setTargetAtTime(volume * volume * trim, t, 0.025);
  }
  silence() { this.level.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04); }
  close() {
    this.silence();
    this.fxOut.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    return new Promise((r) => setTimeout(() => r(this.ctx.close()), 200));
  }
}
