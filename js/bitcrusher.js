// Runs on the audio thread: fewer amplitude steps and a lower sample rate.
registerProcessor("bitcrusher", class extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: "amount", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" }];
  }
  constructor() { super(); this.count = 0; this.held = 0; }
  process([input], [output], { amount }) {
    const x = input[0], y = output[0], a = amount[0];
    if (!x) return true;
    if (a < 0.01) { y.set(x); return true; }
    const steps = 2 ** (6 - 4 * a);                                        // 5 bits down to 2
    const hold = Math.max(1, Math.round((sampleRate / 48000) * 30 * a));   // 8 kHz down to 1.6 kHz
    for (let i = 0; i < x.length; i++) {
      if (this.count-- <= 0) { this.count = hold - 1; this.held = Math.round(x[i] * steps) / steps; }
      y[i] = this.held;
    }
    return true;
  }
});
