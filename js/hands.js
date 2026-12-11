// Pure hand maths: no DOM, camera or audio, so it can be tested in Node.

export const FINGERS = ["thumb", "index", "middle", "ring", "pinky"];
const CHAINS = {
  thumb: [1, 2, 3, 4],
  index: [0, 5, 6, 7, 8],
  middle: [0, 9, 10, 11, 12],
  ring: [0, 13, 14, 15, 16],
  pinky: [0, 17, 18, 19, 20],
};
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
 * Per-finger readings, all 0..1, from MediaPipe *world* landmarks (metres), so
 * they don't depend on where the hand is or how far it is from the camera.
 *   extension: 0 curled, 1 straight     pinch: 1 when touching the thumb
 *   spread: 0 fingers together, 1 fanned out
 */
export function fingerFeatures(world) {
  const extension = {}, pinch = {};
  for (const f of FINGERS) {
    const c = CHAINS[f];
    let bend = 0;
    for (let i = 1; i < c.length - 1; i++) {
      bend += angle(sub(world[c[i]], world[c[i - 1]]), sub(world[c[i + 1]], world[c[i]]));
    }
    extension[f] = f === "thumb" ? 1 - unlerp(15, 90, bend) : 1 - unlerp(30, 200, bend);
  }
  const palm = len(sub(world[9], world[0])) || 1;
  for (const f of FINGERS.slice(1)) {
    const d = len(sub(world[CHAINS[f].at(-1)], world[4])) / palm;
    pinch[f] = 1 - unlerp(0.25, 1.0, d);
  }
  const spread = unlerp(8, 45, angle(sub(world[6], world[5]), sub(world[18], world[17])));
  return { extension, pinch, spread };
}

/** One Euro filter: steady when still, responsive when moving. */
export class OneEuro {
  constructor(minCutoff = 1.5, beta = 4, dCutoff = 1) {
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
 * that it keeps the role by continuity, so it may cross the divider freely.
 */
export class RoleAssigner {
  constructor(divider = 0.38, reach = 0.2) {
    Object.assign(this, { divider, reach, last: { pitch: null, volume: null } });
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
    for (const role of ["pitch", "volume"]) this.last[role] = out[role] === null ? null : palms[out[role]];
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
  major: [0, 2, 4, 5, 7, 9, 11],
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
