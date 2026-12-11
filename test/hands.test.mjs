import test from "node:test";
import assert from "node:assert/strict";
import { EffectHand, fingerFeatures, FingerSwitches, HandRoles, NoteHand, SCALES, speller, OneEuro, snap, noteName, midiToHz } from "../js/hands.js";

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
test("notes", () => {
  assert.equal(noteName(60), "C4"); assert.equal(midiToHz(69), 440);
  assert.equal(snap(61.4, "ionian", 48), 62); assert.equal(snap(59.8, "ionian", 48), 60);
  assert.equal(snap(61.4, "off", 48), 61.4);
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
    }
  }
  assert.equal(snap(50.2, "dorian", 50), 50);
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


const L = (x, y = .5) => ({ x, y, side: "Left" }), R = (x, y = .5) => ({ x, y, side: "Right" });
test("right hand plays and left hand does effects, anywhere on screen", () => {
  assert.deepEqual(new HandRoles().assign([L(.8), R(.1)]), { notes: 1, effects: 0 });
  assert.deepEqual(new HandRoles().assign([R(.05)]), { notes: 0, effects: null });
  assert.deepEqual(new HandRoles().assign([R(.3), R(.7)]), { notes: 1, effects: 0 }); // both look alike
});
test("hands keep their jobs when crossing, mislabelled or briefly lost", () => {
  let r = new HandRoles();
  for (let x = .1; x < .9; x += .05) assert.equal(r.assign([L(1 - x, .7), R(x, .3)]).notes, 1);
  for (let i = 0; i < 5; i++) assert.equal(r.assign([L(.12, .7), L(.88, .3)]).notes, 1); // wrong label for a moment
  assert.equal(r.assign([]).notes, null);
  assert.equal(r.assign([L(.88, .3)]).notes, 0);
  r = new HandRoles();
  r.assign([L(.5)]);                                   // misjudged at first...
  for (let i = 0; i < 10; i++) r.assign([R(.5)]);
  assert.deepEqual(r.assign([R(.5)]), { notes: 0, effects: null }); // ...then corrected
});
test("fingers: a flicker does nothing, a real change counts", () => {
  const sw = new FingerSwitches(), x = { thumb: 0, index: 0, middle: 0, ring: 0, pinky: 0 };
  assert.equal(sw.update(x, 0).index, false);
  assert.equal(sw.update({ ...x, index: .9 }, .03).index, false);
  assert.equal(sw.update(x, .06).index, false);
  sw.update({ ...x, index: .9 }, .1);
  assert.equal(sw.update({ ...x, index: .9 }, .16).index, true);
  assert.equal(sw.update({ ...x, index: .5 }, .5).index, true);  // between thresholds
  sw.update(x, .6);
  assert.equal(sw.update({ ...x, index: .9 }, .65).index, true); // lost for one frame
  sw.update(x, .7);
  assert.equal(sw.update(x, .82).index, false);
});
const raised = (up) => Object.fromEntries(up.map((f) => [f, true]));
test("raising a finger switches voice; lowering changes nothing", () => {
  const h = new NoteHand(), go = (up, p, volume = .5) => h.update(raised(up), { p, volume }).map((v) => `${v.id}:${v.p}`).join(" ");
  assert.equal(go([], "D3"), "thumb:D3");                   // a fist starts as the thumb
  assert.equal(go(["index"], "D3"), "thumb:D3 index:D3");
  assert.equal(go(["index"], "F3"), "thumb:D3 index:F3");
  assert.equal(go([], "G3"), "thumb:D3 index:G3");          // and then keeps the current one
  assert.equal(go(["ringPinky"], "A3"), "thumb:D3 index:G3 ringPinky:A3");
  assert.equal(go(["ringPinky", "index"], "B3"), "thumb:D3 ringPinky:A3 index:B3"); // pick a held voice back up
  assert.equal(go(["index"], "C4"), "thumb:D3 ringPinky:A3 index:C4");
  for (const f of ["thumb", "middle", "pinky"]) { go([], "C4"); go([f], "C4"); }
  assert.equal(h.voices.length, 5);
});
test("a voice turned right down ends when the hand switches away", () => {
  const h = new NoteHand(), go = (up, volume) => h.update(raised(up), { volume }).map((v) => v.id).join(" ");
  go([], .5);
  assert.equal(go(["index"], 0), "thumb index"); // still in hand, so it can come back up
  assert.equal(go([], .4), "thumb index");
  go([], 0);
  assert.equal(go(["middle"], 0), "thumb middle");
  h.reset();
  assert.equal(go([], .5), "thumb");
});
test("fingers already up when a hand appears don't switch anything", () => {
  const h = new NoteHand(), ids = (up) => h.update(raised(up), { volume: 1 }).map((v) => v.id);
  assert.deepEqual(ids(["index", "middle"]), ["thumb"]);
  assert.deepEqual(ids(["middle"]), ["thumb"]);
  assert.deepEqual(ids(["index", "middle"]), ["thumb", "index"]);
  assert.deepEqual(ids(["index", "middle", "ringPinky", "thumb"]), ["thumb", "index"]); // hand thrown open
});
test("effects follow the hand while picked, then stay put", () => {
  const h = new EffectHand(), to = { thumb: "reverb", index: "distortion", middle: "resonance", ringPinky: "" };
  const go = (up, level, x = .5) => { h.update(raised(up), to, level, x); return { ...h.levels }; };
  assert.deepEqual(go([], .9), { reverb: .9 });
  assert.deepEqual(go(["index"], .5), { reverb: .9, distortion: .5 });
  assert.deepEqual(go([], .6), { reverb: .9, distortion: .6 });
  assert.deepEqual(go(["middle"], .8, .2), { reverb: .9, distortion: .6, resonance: .8 });
  assert.deepEqual(go(["ringPinky"], .1, .7), { reverb: .9, distortion: .6, resonance: .8 }); // no effect there
  assert.deepEqual(h.marks.resonance, { x: .2, finger: "middle" }); // marked where it was left
  go(["middle"], .8); go(["middle", "thumb"], .3);
  h.release(); // hand left the picture
  assert.equal(go(["thumb", "index"], 1).reverb, 1); // and comes back to the same effect
  h.keepOnly(["reverb"]);
  assert.deepEqual(h.levels, { reverb: 1 });
});
test("ring and pinky together are one finger, pinky alone another", () => {
  const script = (...steps) => { // [seconds, ring, pinky]; returns each switch in order
    const sw = new FingerSwitches(), picked = [];
    let t = 0, before = sw.update({ thumb: 0, index: 0, middle: 0, ring: 0, pinky: 0 }, 0);
    for (const [seconds, ring, pinky] of steps) for (const end = t + seconds; t < end; t += 1 / 30) {
      const now = sw.update({ thumb: 0, index: 0, middle: 0, ring, pinky }, t);
      for (const f in now) if (now[f] && !before[f]) picked.push(f);
      before = now;
    }
    return picked.join(" ");
  };
  assert.equal(script([.5, 1, 1]), "ringPinky");
  assert.equal(script([.5, .55, .9]), "ringPinky");            // ring read a little low
  assert.equal(script([.5, 0, 1]), "pinky");
  assert.equal(script([.5, .35, 1]), "pinky");                  // ring dragged up a bit
  assert.equal(script([.5, 1, 0]), "");                         // ring alone
  assert.equal(script([.1, 0, 1], [.5, 1, 1]), "ringPinky");    // pinky a little early
  assert.equal(script([.5, 1, 1], [1, 0, 1], [.5, 0, 0]), "ringPinky"); // ring lowered first
  assert.equal(script([.5, 1, 1], [.5, 0, 0], [.5, 0, 1]), "ringPinky pinky");
  assert.equal(script([.5, 0, 1], [.5, 1, 1]), "pinky ringPinky");
});
