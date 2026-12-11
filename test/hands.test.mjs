import test from "node:test";
import assert from "node:assert/strict";
import { effectLevels, fingerFeatures, FingerSwitches, harmonyNote, SCALES, speller, OneEuro, RoleAssigner, snap, noteName, midiToHz } from "../js/hands.js";

// Synthetic hand: each finger is a chain bending by `deg` at every joint.
function hand(deg) {
  const p = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  [[1, -.03], [5, -.03], [9, 0], [13, .02], [17, .04]].forEach(([b, x]) => {
    const isThumb = b === 1;
    p[b] = { x: isThumb ? -.02 : x, y: isThumb ? -.03 : -.09, z: 0 };
    let a = 0;
    for (let j = 1; j < 4; j++) {
      a += (deg * Math.PI) / 180;
      const q = p[b + j - 1];
      if (isThumb) p[b + j] = { x: q.x - .03 * Math.cos(a / 2), y: q.y - (deg ? .02 : .005), z: 0 }; // folds in over the palm
      else p[b + j] = { x: q.x, y: q.y - .03 * Math.cos(a), z: q.z + .03 * Math.sin(a) };
    }
  });
  return p;
}
test("straight fingers read open, curled read closed", () => {
  const read = (h) => fingerFeatures(h, h, 1).extension, open = read(hand(0)), fist = read(hand(75));
  for (const f in open) { assert.ok(open[f] > .9, f + open[f]); assert.ok(fist[f] < .1, f + fist[f]); }
});
test("pinch reads 1 when the fingertip meets the thumb", () => {
  const h = hand(0); h[8] = { ...h[4] };
  const { pinch } = fingerFeatures(h, h, 1);
  assert.equal(pinch.index, 1); assert.ok(pinch.pinky < .5);
});
test("filter removes jitter but follows movement", () => {
  const f = new OneEuro(); let lo = 1, hi = 0;
  for (let i = 0; i < 120; i++) { const v = f.filter(.5 + (i % 2 ? .003 : -.003), i / 60); if (i > 30) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
  assert.ok(hi - lo < .0035);
  let v; for (let i = 120; i < 150; i++) v = f.filter(.9, i / 60);
  assert.ok(Math.abs(v - .9) < .02);
});
test("hands keep their roles across the divider", () => {
  const r = new RoleAssigner();
  assert.deepEqual(r.assign([{ x: .7, y: .5 }, { x: .2, y: .5 }]), { pitch: 0, volume: 1 });
  for (let x = .7; x > .34; x -= .05) assert.equal(r.assign([{ x: .2, y: .5 }, { x, y: .5 }]).pitch, 1);
  assert.equal(r.assign([]).pitch, null);
  assert.equal(r.assign([{ x: .35, y: .5 }]).pitch, 0); // a brief dropout doesn't change roles
  for (let i = 0; i < 12; i++) assert.deepEqual(r.assign([]), { pitch: null, volume: null });
  assert.equal(r.assign([{ x: .2, y: .5 }]).volume, 0);
});
test("two hands on the same side still get one role each", () => {
  assert.deepEqual(new RoleAssigner().assign([{ x: .3, y: .5 }, { x: .1, y: .5 }]), { pitch: 0, volume: 1 });
  const r = new RoleAssigner(); r.assign([{ x: .1, y: .5 }]);
  assert.deepEqual(r.assign([{ x: .35, y: .9 }, { x: .1, y: .5 }]), { pitch: 0, volume: 1 });
});
test("notes", () => {
  assert.equal(noteName(60), "C4"); assert.equal(midiToHz(69), 440);
  assert.equal(snap(61.4, "ionian", 48), 62); assert.equal(snap(59.8, "ionian", 48), 60);
  assert.equal(snap(61.4, "off", 48), 61.4);
});

test("finger notes: major intervals when free, in key when snapped", () => {
  const all = (m, s) => ["thumb", "index", "middle", "pinky"].map((f) => harmonyNote(m, f, s, 48) - m);
  assert.deepEqual(all(60, "off"), [2, 4, 7, 12]);
  all(60.3, "off").forEach((v, i) => assert.ok(Math.abs(v - [2, 4, 7, 12][i]) < 1e-9));
  assert.deepEqual(all(61, "chromatic"), [2, 4, 7, 12]);
  assert.deepEqual(all(60, "ionian"), [2, 4, 7, 12]);
  assert.deepEqual(all(62, "ionian"), [2, 3, 7, 12]);      // D: E F A D
  assert.deepEqual(all(60, "minorPentatonic"), [2, 3, 7, 12]); // C: D E♭ G C
});
test("switches: independent, steady near the threshold, off for a fist", () => {
  const sw = new FingerSwitches(), x = { thumb: 0, index: 0, middle: 0, ring: 0, pinky: 0 };
  const none = { thumb: false, index: false, middle: false, ring: false, pinky: false };
  assert.deepEqual(sw.update(x), none);
  assert.deepEqual(sw.update({ ...x, index: .7, pinky: .9 }), { ...none, index: true, pinky: true });
  assert.equal(sw.update({ ...x, index: .5 }).index, true);
  assert.equal(sw.update({ ...x, index: .4 }).index, false);
  assert.equal(sw.update({ ...x, index: .5 }).index, false);
});

test("modes: rotations of the major scale, rooted on the chosen tonic", () => {
  const modes = ["ionian", "dorian", "phrygian", "lydian", "mixolydian", "aeolian", "locrian"];
  modes.forEach((mode, d) => {
    const t = SCALES.ionian[d];
    const rotated = SCALES.ionian.map((s) => (s - t + 12) % 12).sort((a, b) => a - b);
    assert.deepEqual(SCALES[mode], rotated, mode);
  });
  for (const root of [48, 50, 57]) for (const mode of modes) {
    for (let m = root; m <= root + 24; m += .37) {
      const note = snap(m, mode, root);
      assert.ok(SCALES[mode].includes((note - root) % 12));
      for (const f of ["thumb", "index", "middle", "pinky"]) {
        assert.ok(SCALES[mode].includes((harmonyNote(note, f, mode, root) - root) % 12), `${mode} ${note} ${f}`);
      }
    }
  }
  assert.equal(snap(50.2, "dorian", 50), 50);
  assert.equal(harmonyNote(50, "index", "dorian", 50), 53);    // D dorian: minor 3rd
  assert.equal(harmonyNote(50, "middle", "locrian", 50), 56);  // locrian: flat 5th
});
test("notes are spelled for the key", () => {
  const scale = (root, mode) => SCALES[mode].map((s) => speller(root, mode)(root + s).name).join(" ");
  assert.equal(scale(53, "ionian"), "F G A B♭ C D E");
  assert.equal(scale(48, "dorian"), "C D E♭ F G A B♭");
  assert.equal(scale(52, "ionian"), "E F♯ G♯ A B C♯ D♯");
  assert.equal(scale(49, "ionian"), "D♭ E♭ F G♭ A♭ B♭ C");
  assert.equal(scale(53, "locrian"), "F G♭ A♭ B♭ C♭ D♭ E♭");
  assert.equal(scale(59, "locrian"), "B C D E F G A");
  assert.equal(speller(54, "ionian")(59).full.slice(-1), speller(54, "ionian")(59).name[0] === "C" ? "4" : "3");
  for (let root = 36; root < 48; root++) for (const mode of Object.keys(SCALES).filter((s) => SCALES[s]?.length === 7)) {
    assert.equal(new Set(scale(root, mode).split(" ").map((n) => n[0])).size, 7);
    assert.ok(!/♭♭♭|♯♯♯/.test(scale(root, mode)));
  }
});

test("finger readings don't depend on hand size, tilt, side or video shape", () => {
  for (const deg of [0, 75]) for (const size of [1, 3]) for (const tilt of [-.5, 0, .5]) for (const flip of [1, -1]) {
    const aspect = 16 / 9, h = hand(deg);
    const turned = h.map(({ x, y, z }) => ({
      x: .5 + flip * size * (x * Math.cos(tilt) - y * Math.sin(tilt)) / aspect,
      y: .5 + size * (x * Math.sin(tilt) + y * Math.cos(tilt)), z,
    }));
    const a = fingerFeatures(h, h, 1).extension, b = fingerFeatures(turned, h, aspect).extension;
    for (const f in a) assert.ok(Math.abs(a[f] - b[f]) < 1e-6, `${f} ${a[f]} ${b[f]}`);
  }
});

test("each left finger drives its own effect, and shared effects add up", () => {
  const to = { thumb: "reverb", index: "distortion", middle: "reverb", ring: "", pinky: "bitcrusher" };
  assert.deepEqual(effectLevels(null, to, .6), {});
  assert.deepEqual(effectLevels({ thumb: true, ring: true }, to, .6), { reverb: .6 });
  assert.deepEqual(effectLevels({ thumb: true, index: true, middle: true }, to, .6), { reverb: 1, distortion: .6 });
  assert.deepEqual(effectLevels({ thumb: true }, to, 0), {});
});
