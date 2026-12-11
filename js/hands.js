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
 * Decide which hand plays notes (the right) and which sets effects (the left),
 * wherever they are on screen. Each hand keeps its job by continuity, through
 * brief dropouts too, unless the tracker keeps insisting it is the other hand.
 */
export class HandRoles {
  constructor(reach = 0.2, patience = 10) {
    Object.assign(this, { reach, patience });
    this.last = { notes: null, effects: null };
    this.missed = { notes: 0, effects: 0 };
    this.wrong = { notes: 0, effects: 0 };
  }
  /** @param palms [{ x, y, side: "Left" | "Right" }]  @returns { notes, effects }: indices or null */
  assign(palms) {
    const ROLES = ["notes", "effects"];
    const other = (role) => (role === "notes" ? "effects" : "notes");
    const natural = (i) => (palms[i].side === "Right" ? "notes" : "effects");
    let out = { notes: null, effects: null };

    // hands we already know, nearest first
    const pairs = [];
    for (const role of ROLES) {
      const p = this.last[role];
      if (p) palms.forEach((q, i) => pairs.push([Math.hypot(q.x - p.x, q.y - p.y), role, i]));
    }
    const taken = new Set();
    for (const [d, role, i] of pairs.sort((a, b) => a[0] - b[0])) {
      if (d < this.reach && out[role] === null && !taken.has(i)) { out[role] = i; taken.add(i); }
    }
    // new hands, rightmost first so it gets the notes if both look like the same hand
    const fresh = palms.map((_, i) => i).filter((i) => !taken.has(i)).sort((a, b) => palms[b].x - palms[a].x);
    for (const i of fresh) {
      const role = out[natural(i)] === null ? natural(i) : other(natural(i));
      if (out[role] === null) out[role] = i;
    }
    // misjudged? swap, but not when both look like the same hand
    for (const role of ROLES) {
      const isWrong = out[role] !== null && natural(out[role]) !== role;
      this.wrong[role] = isWrong ? this.wrong[role] + 1 : 0;
    }
    const role = ROLES.find((r) => this.wrong[r] >= this.patience);
    if (role && (out[other(role)] === null || this.wrong[other(role)])) {
      out = { notes: out.effects, effects: out.notes };
      this.wrong = { notes: 0, effects: 0 };
      this.last = { notes: null, effects: null };
    }
    for (const r of ROLES) {
      if (out[r] !== null) { this.last[r] = palms[out[r]]; this.missed[r] = 0; }
      else if (++this.missed[r] > this.patience) this.last[r] = null;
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

// ---- naming notes ----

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

// ---- what the fingers do ----

/**
 * Turns finger extension into raised or not. There is a gap between the two
 * thresholds, and a change has to last a moment, so a flicker does nothing.
 */
export class FingerSwitches {
  constructor(on = 0.6, off = 0.45, toRaise = 0.06, toLower = 0.12) {
    Object.assign(this, { on, off, toRaise, toLower });
    this.reset();
  }
  /** @param time in seconds  @returns { thumb: true, ... } */
  update(extension, time) {
    for (const f of FINGERS) {
      const now = this.raised[f], want = extension[f] > (now ? this.off : this.on);
      if (now === undefined) this.raised[f] = want;
      else if (want === now) delete this.since[f];
      else {
        this.since[f] ??= time;
        if (time - this.since[f] >= (want ? this.toRaise : this.toLower) - 1e-6) {
          this.raised[f] = want;
          delete this.since[f];
        }
      }
    }
    return { ...this.raised };
  }
  reset() { this.raised = {}; this.since = {}; }
}

/**
 * The notes hand. A closed hand plays one voice. Raising a finger leaves that
 * voice where it is and starts another for the hand to move, and so on. Lowering
 * a finger ends its voice; the hand always moves the newest one left.
 */
export class NoteHand {
  constructor() { this.reset(); }
  reset() { this.order = ["hand"]; this.at = {}; this.ignored = null; }
  /**
   * @param raised { thumb: true, ... }  @param position anything, e.g. { midi, volume }
   * @returns [{ id: "hand" | finger, ...position }], oldest first; the hand is moving the last one
   */
  update(raised, position) {
    const up = FINGERS.filter((f) => raised[f]);
    // Fingers already up when the hand appears don't count until lowered, or an
    // open hand would start six voices at once.
    this.ignored = this.ignored ? this.ignored.filter((f) => raised[f]) : up;
    this.order = this.order.filter((id) => id === "hand" || raised[id]);
    for (const f of up) {
      if (!this.order.includes(f) && !this.ignored.includes(f)) { this.order.push(f); this.at[f] = position; }
    }
    this.at[this.order.at(-1)] = position;
    return this.order.map((id) => ({ id, ...this.at[id] }));
  }
}

/**
 * The effects hand. Raising a finger takes hold of that finger's effect, which
 * then follows the hand until the finger is lowered or another is raised.
 * Effects stay where they were left.
 */
export class EffectHand {
  constructor() { this.clear(); this.release(); }
  clear() { this.levels = {}; this.marks = {}; } // marks: where each was left, { x, finger }
  release() { this.finger = null; this.before = null; }
  /** @param assigned { thumb: "reverb", ring: "", ... }  @param level 0..1  @param x 0..1 */
  update(raised, assigned, level, x) {
    const fresh = FINGERS.filter((f) => raised[f] && !this.before?.[f]);
    if (fresh.length === 1) this.finger = fresh[0]; // several at once is just the hand opening
    if (!raised[this.finger]) this.finger = null;
    this.before = raised;
    const name = assigned[this.finger];
    if (name) { this.levels[name] = level; this.marks[name] = { x, finger: this.finger }; }
  }
  /** Drop effects no finger can reach any more. */
  keepOnly(names) {
    for (const name in this.levels) if (!names.includes(name)) { delete this.levels[name]; delete this.marks[name]; }
  }
}
