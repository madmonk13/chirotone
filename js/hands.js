// Pure hand maths: no DOM, camera or audio, so it can be tested in Node.

export const FINGERS = ["thumb", "index", "middle", "ring", "pinky"];
const JOINTS = { index: [6, 8], middle: [10, 12], ring: [14, 16], pinky: [18, 20] }; // [middle joint, tip]
const PALM = [0, 5, 9, 13, 17];

export const clamp01 = (v) => Math.min(1, Math.max(0, v));
export const unlerp = (a, b, v) => clamp01((v - a) / (b - a));

const sub = (a, b) => [a.x - b.x, a.y - b.y, a.z - b.z];
const len = (v) => Math.hypot(...v);
function angle(u, v) {
  const d = len(u) * len(v);
  if (!d) return 0;
  const c = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / d;
  return (Math.acos(Math.min(1, Math.max(-1, c))) * 180) / Math.PI;
}

/** Centre of the palm in image coords. Wiggling fingers barely moves it. */
export function palmCentre(lm) {
  const s = { x: 0, y: 0 };
  for (const i of PALM) { s.x += lm[i].x / PALM.length; s.y += lm[i].y / PALM.length; }
  return s;
}

/**
 * Per-finger readings, all 0..1.
 *   extension: 0 curled, 1 raised (thumb: 0 tucked in, 1 held out to the side)
 *   pinch: 1 when touching the thumb     spread: 0 fingers together, 1 fanned out
 *
 * Extension goes by where the fingertip is in the picture. The obvious choice,
 * 3D joint angles, leans on the tracker's guess at depth and is much noisier.
 * @param lm image landmarks   @param world 3D landmarks   @param aspect video width / height
 */
export function fingerFeatures(lm, world, aspect) {
  const p = lm.map(({ x, y }) => ({ x: x * aspect, y, z: 0 }));
  const dist = (a, b) => len(sub(p[a], p[b]));
  const palm = dist(9, 0) || 1;
  const extension = {}, pinch = {};

  // raised = the tip is further from the wrist than the finger's middle joint is
  for (const f in JOINTS) {
    const [joint, tip] = JOINTS[f];
    extension[f] = unlerp(0.85, 1.2, dist(tip, 0) / (dist(joint, 0) || 1));
  }
  // thumb: how far its tip sticks out past the index knuckle, along the knuckles
  const across = sub(p[5], p[17]), out = sub(p[4], p[5]);
  const sideways = (out[0] * across[0] + out[1] * across[1]) / (len(across) || 1);
  extension.thumb = unlerp(0.3, 0.65, sideways / palm);

  const palm3d = len(sub(world[9], world[0])) || 1;
  for (const f in JOINTS) {
    pinch[f] = 1 - unlerp(0.25, 1, len(sub(world[JOINTS[f][1]], world[4])) / palm3d);
  }
  const spread = unlerp(8, 45, angle(sub(world[6], world[5]), sub(world[18], world[17])));
  return { extension, pinch, spread };
}

/** One Euro filter: steady when still, responsive when moving. */
export class OneEuro {
  constructor(minCutoff = 3, beta = 15, dCutoff = 3) {
    Object.assign(this, { minCutoff, beta, dCutoff });
    this.reset();
  }
  reset() { this.x = null; this.dx = 0; this.t = 0; }
  filter(x, t) {
    if (this.x === null) { this.x = x; this.t = t; return x; }
    const dt = Math.max(1e-3, t - this.t);
    const alpha = (fc) => 1 / (1 + 1 / (2 * Math.PI * fc * dt));
    this.dx += alpha(this.dCutoff) * ((x - this.x) / dt - this.dx);
    this.x += alpha(this.minCutoff + this.beta * Math.abs(this.dx)) * (x - this.x);
    this.t = t;
    return this.x;
  }
}

/**
 * Decide which hand is the pitch hand and which the volume hand.
 * A new hand takes its role from the side of the screen it appears on; after
 * that it keeps the role by continuity, so it may cross the divider freely,
 * and survives a few missed detections (`patience`, in frames).
 */
export class RoleAssigner {
  constructor(divider = 0.38, reach = 0.2, patience = 10) {
    Object.assign(this, { divider, reach, patience, last: { pitch: null, volume: null }, missed: { pitch: 0, volume: 0 } });
  }
  /** @param palms [{x,y}] in mirrored screen coords. @returns {pitch, volume} indices or null */
  assign(palms) {
    const out = { pitch: null, volume: null };
    const pairs = [];
    for (const role of ["pitch", "volume"]) {
      const p = this.last[role];
      if (p) palms.forEach((q, i) => pairs.push([Math.hypot(q.x - p.x, q.y - p.y), role, i]));
    }
    const taken = new Set();
    for (const [d, role, i] of pairs.sort((a, b) => a[0] - b[0])) {
      if (d < this.reach && out[role] === null && !taken.has(i)) { out[role] = i; taken.add(i); }
    }
    const fresh = palms.map((_, i) => i).filter((i) => !taken.has(i)).sort((a, b) => palms[a].x - palms[b].x);
    if (fresh.length >= 2 && out.pitch === null && out.volume === null) {
      out.volume = fresh[0];       // two new hands: leftmost is volume
      out.pitch = fresh.at(-1);
    } else for (const i of fresh) {
      const side = palms[i].x < this.divider ? "volume" : "pitch";
      const role = out[side] === null ? side : side === "pitch" ? "volume" : "pitch";
      if (out[role] === null) out[role] = i;
    }
    for (const role of ["pitch", "volume"]) {
      if (out[role] !== null) { this.last[role] = palms[out[role]]; this.missed[role] = 0; }
      else if (++this.missed[role] > this.patience) this.last[role] = null;
    }
    return out;
  }
}

const NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
export const midiToHz = (m) => 440 * 2 ** ((m - 69) / 12);
export function noteName(midi) {
  const n = Math.round(midi);
  return NAMES[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
}
export const SCALES = {
  off: null,
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  ionian: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
  locrian: [0, 1, 3, 5, 6, 8, 10],
  minorPentatonic: [0, 3, 5, 7, 10],
};
/** Nearest note of a scale, rooted at `root` (a MIDI note). */
export function snap(midi, scale, root) {
  const steps = SCALES[scale];
  if (!steps) return midi;
  const oct = Math.floor((midi - root) / 12) * 12 + root;
  let best = oct;
  for (const base of [oct, oct + 12]) for (const s of steps) {
    if (Math.abs(base + s - midi) < Math.abs(best - midi)) best = base + s;
  }
  return best;
}

// ---- harmony: which right-hand fingers add which notes ----

// degree counts scale steps above the root: 1 = 2nd, 2 = 3rd, 4 = 5th, 7 = octave
export const HARMONY = {
  thumb: { label: "2nd", degree: 1 },
  index: { label: "3rd", degree: 2 },
  middle: { label: "5th", degree: 4 },
  pinky: { label: "8ve", degree: 7 },
};
/** The seven-note scale behind a snap setting, or null if there isn't one. */
function sevenNotes(scale) {
  if (scale === "minorPentatonic") return SCALES.aeolian;
  return SCALES[scale]?.length === 7 ? SCALES[scale] : null;
}

/**
 * Names notes the way the key spells them, one letter per scale step (B♭ in
 * F major, not A♯). Returns midi -> { name: "B♭", full: "B♭3" }.
 */
export function speller(root, scale) {
  const steps = sevenNotes(scale);
  const mod = (n, m) => ((n % m) + m) % m;
  const plain = (midi) => {
    const full = noteName(midi);
    return { name: full.replace(/-?\d+$/, ""), full };
  };
  if (!steps) return plain;
  const NATURAL = [0, 2, 4, 5, 7, 9, 11];
  let best = null;
  for (let tonic = 0; tonic < 7; tonic++) { // try each letter as the tonic
    const accidentals = steps.map((s, i) =>
      mod(root + s - NATURAL[(tonic + i) % 7] + 6, 12) - 6);
    // a white-key tonic keeps its plain name: F, never E♯
    if (Math.abs(accidentals[0]) > (NATURAL.includes(mod(root, 12)) ? 0 : 1)) continue;
    const cost = accidentals.reduce((sum, a) => sum + a * a, 0);
    if (!best || cost < best.cost) best = { tonic, accidentals, cost };
  }
  return (midi) => {
    const n = Math.round(midi);
    const i = steps.indexOf(mod(n - root, 12));
    if (i < 0) return plain(n);
    const a = best.accidentals[i];
    const name = "CDEFGAB"[(best.tonic + i) % 7] + (a < 0 ? "♭".repeat(-a) : "♯".repeat(a));
    return { name, full: name + (Math.floor((n - a) / 12) - 1) };
  };
}

/**
 * The note a finger adds above `midi`. Free or chromatic play uses major
 * intervals; snapped to a scale, the added notes stay in that scale.
 */
export function harmonyNote(midi, finger, scale, root) {
  const { degree } = HARMONY[finger];
  const inKey = sevenNotes(scale);
  const steps = inKey ?? SCALES.ionian;
  const at = (i) => steps[i % 7] + 12 * Math.floor(i / 7);
  const from = inKey ? Math.max(0, steps.indexOf((((midi - root) % 12) + 12) % 12)) : 0;
  return midi + at(from + degree) - at(from);
}

/** Turns finger extension into on/off, with a gap between so notes don't flutter. */
export class FingerSwitches {
  constructor(on = 0.6, off = 0.45) { Object.assign(this, { on, off, down: {} }); }
  update(extension) {
    for (const f of FINGERS) this.down[f] = extension[f] > (this.down[f] ? this.off : this.on);
    return { ...this.down };
  }
  reset() { this.down = {}; }
}

/**
 * Effect strengths from the raised fingers. Fingers sharing an effect add up.
 * @param down { thumb: true, ... }  @param assigned { thumb: "reverb", ring: "", ... }
 * @param amount 0..1 for each finger  @returns { reverb: 0.6, ... }, only those that are on
 */
export function effectLevels(down, assigned, amount) {
  const levels = {};
  for (const f of FINGERS) {
    const name = assigned[f];
    if (down?.[f] && name && amount > 0) levels[name] = clamp01((levels[name] ?? 0) + amount);
  }
  return levels;
}
