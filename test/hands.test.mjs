import test from "node:test";
import assert from "node:assert/strict";
import { fingerFeatures, OneEuro, RoleAssigner, snap, noteName, midiToHz } from "../js/hands.js";

// Synthetic hand: each finger is a chain bending by `deg` at every joint.
function hand(deg) {
  const p = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  [[1, -.03], [5, -.03], [9, 0], [13, .02], [17, .04]].forEach(([b, x]) => {
    const isThumb = b === 1;
    p[b] = { x: isThumb ? -.04 : x, y: isThumb ? -.03 : -.09, z: 0 };
    let a = 0;
    for (let j = 1; j < 4; j++) {
      a += (deg * Math.PI) / 180;
      const q = p[b + j - 1];
      p[b + j] = { x: q.x, y: q.y - .03 * Math.cos(a), z: q.z + .03 * Math.sin(a) };
    }
  });
  return p;
}
test("straight fingers read open, curled read closed", () => {
  const open = fingerFeatures(hand(0)).extension, fist = fingerFeatures(hand(75)).extension;
  for (const f in open) { assert.ok(open[f] > .9, f + open[f]); assert.ok(fist[f] < .1, f + fist[f]); }
});
test("pinch reads 1 when the fingertip meets the thumb", () => {
  const h = hand(0); h[8] = { ...h[4] };
  const { pinch } = fingerFeatures(h);
  assert.equal(pinch.index, 1); assert.ok(pinch.pinky < .5);
});
test("filter removes jitter but follows movement", () => {
  const f = new OneEuro(); let lo = 1, hi = 0;
  for (let i = 0; i < 120; i++) { const v = f.filter(.5 + (i % 2 ? .003 : -.003), i / 60); if (i > 30) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
  assert.ok(hi - lo < .003);
  let v; for (let i = 120; i < 150; i++) v = f.filter(.9, i / 60);
  assert.ok(Math.abs(v - .9) < .02);
});
test("hands keep their roles across the divider", () => {
  const r = new RoleAssigner();
  assert.deepEqual(r.assign([{ x: .7, y: .5 }, { x: .2, y: .5 }]), { pitch: 0, volume: 1 });
  for (let x = .7; x > .34; x -= .05) assert.equal(r.assign([{ x: .2, y: .5 }, { x, y: .5 }]).pitch, 1);
  assert.deepEqual(r.assign([]), { pitch: null, volume: null });
  assert.equal(r.assign([{ x: .2, y: .5 }]).volume, 0);
});
test("two hands on the same side still get one role each", () => {
  assert.deepEqual(new RoleAssigner().assign([{ x: .3, y: .5 }, { x: .1, y: .5 }]), { pitch: 0, volume: 1 });
  const r = new RoleAssigner(); r.assign([{ x: .1, y: .5 }]);
  assert.deepEqual(r.assign([{ x: .35, y: .9 }, { x: .1, y: .5 }]), { pitch: 0, volume: 1 });
});
test("notes", () => {
  assert.equal(noteName(60), "C4"); assert.equal(midiToHz(69), 440);
  assert.equal(snap(61.4, "major", 48), 62); assert.equal(snap(59.8, "major", 48), 60);
  assert.equal(snap(61.4, "off", 48), 61.4);
});
