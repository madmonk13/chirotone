const series = (n, amp) => Array.from({ length: n }, (_, i) => amp(i + 1));

/**
 * harmonics: strength of the fundamental, 2nd harmonic, ...    cutoff: brightness, Hz
 * gain: evens out loudness between sounds
 * Optional: detune (cents, a second oscillator for thickness), vibrato (cents),
 * shift (cents, e.g. -1200 plays an octave down), breath (0..1 of air noise), formants ([Hz, dB] vocal-tract peaks).
 */
export const VOICES = {
  classic: { label: "Theremin", harmonics: [1, 0.45, 0.2, 0.1, 0.05], cutoff: 5000, gain: 1 },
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
  clarinet: { label: "Clarinet", harmonics: [1, 0.04, 0.6, 0.06, 0.35, 0.08, 0.2, 0.06, 0.1, 0.04, 0.06], cutoff: 3500, gain: 1, vibrato: 2, breath: 0.03 },
  sax: { label: "Saxophone", harmonics: [1, 0.8, 0.65, 0.5, 0.35, 0.3, 0.22, 0.16, 0.12, 0.1, 0.07, 0.05], cutoff: 3500, gain: 0.9, vibrato: 14, breath: 0.06,
    formants: [[620, 7], [1450, 6], [2500, 4]] },
  trumpet: { label: "Trumpet", harmonics: [0.6, 0.8, 1, 0.9, 0.7, 0.55, 0.4, 0.3, 0.2, 0.14, 0.1, 0.07], cutoff: 6000, gain: 1, vibrato: 5,
    formants: [[1200, 5], [2400, 4], [3500, 0]] },
  harmonica: { label: "Harmonica", harmonics: [1, 0.5, 0.75, 0.35, 0.5, 0.25, 0.35, 0.18, 0.2, 0.12, 0.1], cutoff: 5500, gain: 1, vibrato: 9, breath: 0.04,
    formants: [[1000, 4], [2800, 6], [4200, 3]] },
  accordion: { label: "Accordion", harmonics: [1, 0.85, 0.6, 0.55, 0.4, 0.4, 0.25, 0.25, 0.15, 0.15, 0.1, 0.1], cutoff: 5000, gain: 1, detune: 26 },
  saw: { label: "Musical saw", harmonics: [1, 0.06, 0.02], cutoff: 7000, gain: 1.1, vibrato: 32 },
  pad: { label: "Dream pad", harmonics: [1, 0.5, 0.1, 0.3, 0.03, 0.06, 0, 0.1], cutoff: 2500, gain: 0.82, detune: 24, vibrato: 4, breath: 0.05 },
  bass: { label: "Synth bass", harmonics: series(24, (n) => 1 / n), cutoff: 1100, gain: 1.15, detune: 10, shift: -1200 },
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

export const VOICE_SLOTS = ["thumb", "index", "middle", "ringPinky", "pinky"]; // one voice each

export class Synth {
  /** Must be constructed inside a click handler, or the browser keeps it silent. */
  constructor(voice = "classic") {
    const ctx = (this.ctx = new AudioContext({ latencyHint: "interactive" }));
    this.tone = new BiquadFilterNode(ctx, { type: "lowpass", Q: 0.5 });
    this.level = new GainNode(ctx, { gain: 0 });
    // Tone-shaping effects sit before the volume control, so moving the volume
    // hand doesn't change their character:
    //   voiceOut -> clean or drive+saturate -> crushIn -> bitcrusher
    //     -> ring modulator -> tremolo -> filter -> level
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
    const lfo = (frequency) => {
      const osc = new OscillatorNode(ctx, { frequency });
      osc.start();
      return osc;
    };
    const into = (source, gain, param) => {
      const depth = new GainNode(ctx, { gain });
      source.connect(depth).connect(param);
      return depth;
    };
    // Chorus and flanger: copies whose delay sways, mixed with the original.
    this.chorusSend = new GainNode(ctx, { gain: 0 });
    for (const [seconds, sway, rate] of [[0.017, 0.004, 0.7], [0.025, -0.005, 0.9]]) {
      const copy = new DelayNode(ctx, { delayTime: seconds });
      into(lfo(rate), sway, copy.delayTime);
      this.fxIn.connect(this.chorusSend).connect(copy).connect(this.fxOut);
    }
    this.flangerSend = new GainNode(ctx, { gain: 0 });
    const sweep = new DelayNode(ctx, { delayTime: 0.0065 }); // a feedback loop can't go below 3 ms
    const swirl = new GainNode(ctx, { gain: 0.6 });
    into(lfo(0.3), 0.0033, sweep.delayTime);
    this.fxIn.connect(this.flangerSend).connect(sweep).connect(this.fxOut);
    sweep.connect(swirl).connect(sweep);
    // Ring modulator and tremolo: the volume itself is swung, very fast or slowly.
    this.ring = new GainNode(ctx);
    this.carrier = lfo(440);
    this.ringDepth = into(this.carrier, 0, this.ring.gain);
    this.tremolo = new GainNode(ctx);
    this.tremoloDepth = into(lfo(6), 0, this.tremolo.gain);
    this.filter = new BiquadFilterNode(ctx, { type: "lowpass", frequency: 20000 });
    this.ring.connect(this.tremolo).connect(this.filter).connect(this.level);
    ctx.audioWorklet.addModule(new URL("./bitcrusher.js", import.meta.url)).then(() => {
      this.crusher = new AudioWorkletNode(ctx, "bitcrusher", { numberOfInputs: 1, outputChannelCount: [1] });
      crushIn.disconnect();
      crushIn.connect(this.crusher).connect(this.ring);
    }).catch((e) => { if (ctx.state !== "closed") console.warn("Bitcrusher unavailable:", e); });
    const vibrato = new OscillatorNode(ctx, { frequency: 5.5 });
    this.vibrato = new GainNode(ctx, { gain: 0 });
    vibrato.connect(this.vibrato);
    vibrato.start();
    this.voices = VOICE_SLOTS.map((_, i) => {
      const gain = new GainNode(ctx, { gain: i ? 0 : 1 });
      const osc = new OscillatorNode(ctx), osc2 = new OscillatorNode(ctx), sub = new OscillatorNode(ctx);
      const mix2 = new GainNode(ctx, { gain: 0 }); // the thickening oscillator
      const subMix = new GainNode(ctx, { gain: 0 }); // the octave below
      osc.connect(gain).connect(this.tone);
      osc2.connect(mix2).connect(gain);
      sub.connect(subMix).connect(gain);
      for (const o of [osc, osc2, sub]) { this.vibrato.connect(o.detune); o.start(); }
      return { osc, osc2, sub, subMix, mix2, gain };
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
    crushIn.connect(this.ring);
    this.level.connect(this.fxIn);
    this.streamDest = ctx.createMediaStreamDestination();
    this.fxIn.connect(this.fxOut).connect(limiter).connect(this.meter).connect(ctx.destination);
    this.meter.connect(this.streamDest);
    this.setVoice(voice);
    ctx.resume();
  }
  setVoice(name) {
    const v = VOICES[name], t = this.ctx.currentTime;
    const ramp = (param, value) => param.setTargetAtTime(value, t, 0.02);
    const imag = new Float32Array([0, ...v.harmonics]);
    const wave = this.ctx.createPeriodicWave(new Float32Array(imag.length), imag);
    const tuning = v.detune ?? 0, shift = v.shift ?? 0;
    for (const { osc, osc2, sub, mix2 } of this.voices) {
      osc.setPeriodicWave(wave);
      osc2.setPeriodicWave(wave);
      sub.setPeriodicWave(wave);
      ramp(sub.detune, shift - 1200);
      ramp(osc.detune, shift - tuning / 2);
      ramp(osc2.detune, shift + tuning / 2);
      ramp(mix2.gain, tuning ? 0.5 : 0); // equal levels would beat down to silence
    }
    this.formants.forEach((f, i) => {
      const [hz, dB] = v.formants?.[i] ?? [1000, 0];
      ramp(f.frequency, hz);
      ramp(f.gain, dB);
    });
    this.ownVibrato = v.vibrato ?? 0;
    ramp(this.vibrato.gain, this.ownVibrato);
    ramp(this.breath.gain, v.breath ?? 0);
    ramp(this.voiceOut.gain, v.gain);
    this.cutoff = v.cutoff;
    ramp(this.tone.frequency, v.cutoff);
    this.trim = v.harmonics.length > 1 ? 0.65 : 0; // a pure tone has no overtones to boost
  }
  /**
   * voices: [{ id, hz, volume }], id from VOICE_SLOTS; the hand is moving the last one
   * volume: 0..1 hand position; squared so it sounds even to the ear
   * effects: levels 0..1 by name
   */
  play(voices, { resonance = 0, reverb = 0, delay = 0, distortion = 0, bitcrusher = 0, chorus = 0,
    flanger = 0, tremolo = 0, vibrato = 0, filter = 0, ringmod = 0, octave = 0 } = {}) {
    const t = this.ctx.currentTime;
    const ramp = (param, value, seconds) => param.setTargetAtTime(value, t, seconds);
    const lead = voices.at(-1);

    // The loudest voice sets the level after the effects, so turning down doesn't
    // thin out distortion. The voices' balance, and headroom for chords, go before.
    const loud = voices.map((v) => v.volume ** 2);
    const peak = Math.max(...loud);
    const share = loud.map((l) => (peak ? l / peak : 1));
    const headroom = 1 / Math.sqrt(share.reduce((sum, x) => sum + x * x, 0));
    const prevActive = this._prevActive ?? new Set();
    VOICE_SLOTS.forEach((id, i) => {
      const k = voices.findIndex((v) => v.id === id);
      const { osc, osc2, sub, subMix, gain } = this.voices[i];
      // idle voices shadow the moving one, so they start on pitch instead of swooping
      const { hz } = k < 0 ? lead : voices[k];
      ramp(osc.frequency, hz, 0.015);
      ramp(osc2.frequency, hz, 0.015);
      ramp(sub.frequency, hz, 0.015);
      ramp(subMix.gain, 0.9 * octave, 0.04);
      ramp(gain.gain, k < 0 ? 0 : share[k] * headroom, k >= 0 && !prevActive.has(id) ? 0.07 : 0.03);
    });
    this._prevActive = new Set(voices.map((v) => v.id));

    // Effects now sweep up from nothing, so each eases in over its first 15%.
    const ease = (level) => Math.min(1, level / 0.15);
    // Resonance: a filter peak on the moving voice's third harmonic.
    const target = Math.min(this.cutoff, lead.hz * 3);
    ramp(this.tone.frequency, this.cutoff * (target / this.cutoff) ** ease(resonance), 0.03);
    ramp(this.tone.Q, 0.5 + 23.5 * resonance, 0.04); // dB
    ramp(this.clean.gain, 1 - ease(distortion), 0.03);
    ramp(this.dirty.gain, ease(distortion) * (0.85 - 0.15 * distortion), 0.03);
    ramp(this.drive.gain, 0.5 * 24 ** distortion, 0.03);
    if (this.crusher) ramp(this.crusher.parameters.get("amount"), bitcrusher, 0.02);
    ramp(this.delaySend.gain, 0.8 * delay, 0.04);
    ramp(this.reverbSend.gain, 1.8 * reverb, 0.04);
    ramp(this.chorusSend.gain, 0.6 * chorus, 0.04);
    ramp(this.flangerSend.gain, 0.9 * flanger, 0.04);
    ramp(this.tremolo.gain, 1 - tremolo / 2, 0.04); // swings between full and 1 - tremolo
    ramp(this.tremoloDepth.gain, tremolo / 2, 0.04);
    ramp(this.vibrato.gain, this.ownVibrato + 80 * vibrato, 0.04);
    ramp(this.filter.frequency, 20000 * (200 / 20000) ** filter, 0.03); // closes as it goes up
    ramp(this.ring.gain, 1 - ringmod, 0.03);
    ramp(this.ringDepth.gain, 1.2 * ringmod, 0.03);
    ramp(this.carrier.frequency, lead.hz * Math.SQRT2, 0.015); // out of tune with every overtone
    ramp(this.airBand.frequency, Math.min(6000, lead.hz * 2), 0.02);
    const trim = 1 - this.trim * resonance * (1 - ease(distortion)); // the peak is loud, unless distortion flattens it
    ramp(this.level.gain, peak * trim, 0.025);
  }
  get audioStream() { return this.streamDest.stream; }
  silence() { this._prevActive = new Set(); this.level.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04); }
  close() {
    this.silence();
    this.fxOut.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    return new Promise((r) => setTimeout(() => r(this.ctx.close()), 200));
  }
}
