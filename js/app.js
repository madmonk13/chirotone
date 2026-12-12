import { CONTROLS, EffectHand, FINGERS, FingerSwitches, GesturePicker, HandRoles, NoteHand, OneEuro, SCALES, fingerFeatures, midiToHz, noteName, palmCentre, snap, speller, unlerp } from "./hands.js";
import { Synth, VOICES, VOICE_SLOTS } from "./synth.js";
import { Tracker, preload } from "./tracker.js";
import { Walkthrough } from "./walkthrough.js";
import { Recorder } from "./recorder.js";

const $ = (id) => document.getElementById(id);
const COLOURS = { notes: "#f0b04f", effects: "#6fd0bd" };
// One colour per finger, for the voice or effect it controls. The hand wears the
// colour of the one it is moving.
const FINGER_COLOURS = {
  notes: { thumb: "#ffe03d", index: "#ffb52e", middle: "#ff8a2b", ringPinky: "#ff6040", pinky: "#ff4261" },
  effects: { thumb: "#8fe85a", index: "#2fd68a", middle: "#22d3d0", ringPinky: "#45a9ff", pinky: "#7f8cff" },
};
// Playing area, as fractions of the view. The margins are about a hand wide, so
// a hand on the end notes is still fully in the picture.
const PITCH_X = [0.12, 0.88];  // left = lowest note, right = highest
const LEVEL_Y = [0.82, 0.2];   // bottom = none, top = full; volume and effects alike
const LOST_GRACE = 0.25;       // seconds a missing hand keeps sounding
const FORGET_AFTER = 1;        // seconds before a missing hand starts afresh
const BONES = [[0,1,2,3,4],[0,5,6,7,8],[5,9,10,11,12],[9,13,14,15,16],[13,17,18,19,20],[0,17]];

const EFFECTS = {
  resonance: { label: "Resonance", short: "Res" },
  reverb: { label: "Reverb", short: "Rev" },
  delay: { label: "Delay", short: "Delay" },
  distortion: { label: "Distortion", short: "Dist" },
  bitcrusher: { label: "Bitcrusher", short: "Crush" },
  chorus: { label: "Chorus", short: "Chor" },
  flanger: { label: "Flanger", short: "Flng" },
  tremolo: { label: "Tremolo", short: "Trem" },
  vibrato: { label: "Vibrato", short: "Vib" },
  filter: { label: "Filter", short: "Filt" },
  ringmod: { label: "Ring modulator", short: "Mod" },
  octave: { label: "Octave down", short: "Oct" },
};

const video = $("video"), stage = $("stage"), ctx2d = $("overlay").getContext("2d");
const tracker = new Tracker(video);
const walkthrough = new Walkthrough($("walkthrough"));
const recorder = new Recorder();
const noteSwitches = new FingerSwitches(), effectSwitches = new FingerSwitches();
const noteGesturePicker = new GesturePicker(), effectGesturePicker = new GesturePicker();
const NORAISED = Object.fromEntries(CONTROLS.map((f) => [f, false]));
const noteHand = new NoteHand(), effectHand = new EffectHand();
let synth = null, roles, filters, seen, voices = [];

const settings = () => ({ root: +$("root").value, span: +$("octaves").value * 12, scale: $("scale").value });

// ---- turning hand positions into sound ----

/**
 * Each frame is also sent as a "chirotone" event on window:
 *   { time, voices, effects, effectMarks, controlling, noteHand, effectHand }
 * voices: [{ id, midi, volume }], id being a finger; the hand is moving the last one
 * effects: { name: level }    effectMarks: { name: { x, finger } }, where each was left
 * controlling: the finger whose effect the left hand moves
 * each hand: null or { x, y, landmarks, fingers: { extension, pinch, spread } }
 * Levels and positions are all 0..1.
 */
function update(hands, time) {
  const s = settings();
  let toRaiseOverride, notesHeld = false, effectsHeld = false;
  let notesChoice = false, notesGesture = null, notesProgress = 0, notesOkProgress = 0;
  let effectsChoice = false, effectsGesture = null, effectsProgress = 0, effectsOkProgress = 0;
  if (hands.notes) {
    const { x, y, fingers } = hands.notes;
    seen.notes = time;
    toRaiseOverride = voices.some((v) => v.volume > 0.05) ? 0.15 : undefined;
    const raised = noteSwitches.update(fingers.extension, time, toRaiseOverride);
    const ng = noteGesturePicker.update(fingers.pinch, fingers.extension, fingers.spread, time);
    notesChoice = ng.mode === "choice";
    notesGesture = ng.gesture; notesProgress = ng.progress; notesOkProgress = ng.okProgress;
    notesHeld = !notesChoice && !!(raised.index && raised.middle && raised.ringPinky && fingers.spread > 0.5);
    if (ng.confirmed) noteHand.select(ng.confirmed);
    voices = noteHand.update(NORAISED, {
      midi: snap(s.root + unlerp(...PITCH_X, x) * s.span, s.scale, s.root),
      volume: unlerp(...LEVEL_Y, y),
    }, notesHeld);
  } else if (time - seen.notes > FORGET_AFTER) {
    noteHand.release();
    noteSwitches.reset();
    noteGesturePicker.reset();
  }
  if (hands.effects) {
    const { x, y, fingers } = hands.effects;
    seen.effects = time;
    const effectRaised = effectSwitches.update(fingers.extension, time);
    const eg = effectGesturePicker.update(fingers.pinch, fingers.extension, fingers.spread, time);
    effectsChoice = eg.mode === "choice";
    effectsGesture = eg.gesture; effectsProgress = eg.progress; effectsOkProgress = eg.okProgress;
    effectsHeld = !effectsChoice && !!(effectRaised.index && effectRaised.middle && effectRaised.ringPinky && fingers.spread > 0.5);
    if (eg.confirmed) effectHand.select(eg.confirmed);
    effectHand.update(NORAISED, assignedEffects(), unlerp(...LEVEL_Y, y), x, effectsHeld);
  } else if (time - seen.effects > FORGET_AFTER) {
    effectHand.release();
    effectSwitches.reset();
    effectGesturePicker.reset();
  }

  const notesPending = {}, effectsPending = {};

  const playing = time - seen.notes < LOST_GRACE ? voices : [];
  if (playing.length) synth.play(playing.map(({ id, midi, volume }) => ({ id, hz: midiToHz(midi), volume })), effectHand.levels);
  else synth.silence();

  const detail = {
    time, voices: playing, effects: { ...effectHand.levels }, effectMarks: { ...effectHand.marks }, controlling: effectHand.finger,
    noteHand: hands.notes, effectHand: hands.effects,
    notesPending, effectsPending, notesHeld, effectsHeld,
    notesChoice, notesGesture, notesProgress, notesOkProgress,
    effectsChoice, effectsGesture, effectsProgress, effectsOkProgress,
  };
  window.dispatchEvent(new CustomEvent("chirotone", { detail }));
  render(detail);
}

function onResult(result, time) {
  if (!synth) return;
  const swap = $("swapHands").checked;
  const hands = result.landmarks.map((lm, i) => {
    const landmarks = lm.map((p) => ({ x: 1 - p.x, y: p.y, z: p.z })); // mirror
    const side = result.handedness[i][0].categoryName;
    return {
      landmarks, ...palmCentre(landmarks),
      side: swap ? (side === "Left" ? "Right" : "Left") : side,
      fingers: fingerFeatures(landmarks, result.worldLandmarks[i], video.videoWidth / video.videoHeight),
    };
  });
  const a = roles.assign(hands.map(({ x, y, side }) => ({ x, y, side })));
  const pick = (role) => {
    const f = filters[role];
    if (a[role] === null) { f.x.reset(); f.y.reset(); return null; }
    const h = hands[a[role]];
    return { ...h, x: f.x.filter(h.x, time), y: f.y.filter(h.y, time) };
  };
  update({ notes: pick("notes"), effects: pick("effects") }, time);
}

// ---- meters and menus ----

const CONTROL_NAMES = { thumb: "Thumb", index: "Index", middle: "Middle", ringPinky: "Ring + pinky", pinky: "Pinky" };

// Which physical finger is raised to activate each slot: [thumb, index, middle, ring, pinky]
const FINGER_RAISED = {
  thumb:     [1, 0, 0, 0, 0],
  index:     [0, 1, 0, 0, 0],
  middle:    [0, 0, 1, 0, 0],
  ringPinky: [0, 0, 0, 1, 1],
  pinky:     [0, 0, 0, 0, 1],
};

/** Hand diagram SVG — scales to any w×h from a 36×46 base.
 *  Extended fingers are tall bars; curled ones are short knuckle nubs at the palm edge. */
function makeFingerSVG(id, colour, w = 36, h = 46) {
  const raised = FINGER_RAISED[id];
  if (!raised) return null;
  const sc = Math.min(w / 36, h / 46);
  const fW = 5*sc, fGap = 2*sc, fHi = 28*sc, fHo = 3*sc;
  const palmW = 4*fW + 3*fGap, palmH = 10*sc;
  const thumbW = 6*sc, thumbGap = 3*sc, thumbHi = 17*sc;
  const ox = (w - thumbW - thumbGap - palmW) / 2;
  const palmX = ox + thumbW + thumbGap, palmY = h - palmH - 2*sc;
  const r1 = (v) => v.toFixed(1);
  const rr = (x, y, rw, rh, r) =>
    `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(rw)}" height="${r1(rh)}" rx="${r1(r)}"/>`;
  let s = rr(palmX, palmY, palmW, palmH, 3*sc);
  const tH = raised[0] ? thumbHi : fHo;
  s += rr(ox, palmY + palmH * 0.5 - tH, thumbW, tH, 3*sc);
  for (let f = 0; f < 4; f++) {
    const fH = raised[f + 1] ? fHi : fHo;
    s += rr(palmX + f * (fW + fGap), palmY - fH, fW, fH, 2.5*sc);
  }
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.setAttribute("width", w); svg.setAttribute("height", h);
  svg.setAttribute("fill", "none"); svg.setAttribute("stroke", colour);
  svg.setAttribute("stroke-width", r1(2*sc));
  svg.setAttribute("stroke-linecap", "round"); svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = s;
  return svg;
}
const effectMenus = {};
const saved = (key, fallback) => {
  try { return { ...fallback, ...JSON.parse(localStorage.getItem(key)) }; } catch { return fallback; }
};
const chosen = saved("effects", {
  thumb: "reverb", index: "distortion", middle: "resonance",
});
const spare = () => Object.keys(EFFECTS).find((name) => !Object.values(chosen).includes(name)) ?? "";
chosen.ringPinky ??= chosen.ring || spare(); // settings saved before these two fingers existed
chosen.pinky ??= spare();
const assignedEffects = () => Object.fromEntries(CONTROLS.map((f) => [f, effectMenus[f].value]));
function effectsChanged() {
  localStorage.setItem("effects", JSON.stringify(assignedEffects()));
  effectHand.keepOnly(Object.values(assignedEffects()));
  if (!synth) idle();
}
for (const f of CONTROLS) {
  const label = document.createElement("label");
  const menu = (effectMenus[f] = document.createElement("select"));
  menu.add(new Option("None", ""));
  for (const [name, { label: text }] of Object.entries(EFFECTS)) menu.add(new Option(text, name));
  menu.value = chosen[f];
  if (menu.selectedIndex < 0) menu.value = "";
  menu.onchange = effectsChanged;
  menu.setAttribute("aria-label", CONTROL_NAMES[f]);
  label.append(makeFingerSVG(f, FINGER_COLOURS.effects[f], 44, 56) ?? CONTROL_NAMES[f], menu);
  $("clearEffects").before(label);
}
$("clearEffects").onclick = () => effectHand.clear();

const cells = { notes: {}, effects: {} };
for (const [role, order] of [
  ["effects", [...CONTROLS].reverse()], // as your left hand looks on screen: thumb on the right
  ["notes", VOICE_SLOTS],
]) {
  for (const id of order) {
    const el = document.createElement("div");
    el.className = "cell";
    el.innerHTML = `<div class="bar"><i></i></div><b></b><span class="name"></span>`;
    el.querySelector(".name").append(makeFingerSVG(id, FINGER_COLOURS[role][id]) ?? CONTROL_NAMES[id]);
    el.style.setProperty("--hand", FINGER_COLOURS[role][id]);
    $(`${role}Cells`).append(el);
    const bar = el.querySelector("i"), text = el.querySelector("b");
    // state: "" idle, "on" holding, "on moving" following the hand
    cells[role][id] = (level, label, state) => {
      bar.style.transform = `scaleY(${level})`;
      text.textContent = label;
      el.className = `cell ${state}`;
    };
  }
}

// ---- drawing ----

// Extended-finger patterns for each choice-mode gesture: [thumb, index, middle, ring, pinky]
const GESTURE_UP = {
  thumb:     [1, 0, 0, 0, 0],
  index:     [1, 1, 0, 0, 0],
  middle:    [1, 1, 1, 0, 0],
  ringPinky: [0, 1, 1, 1, 1],
  pinky:     [0, 0, 0, 0, 1],
};

let debugPinch = false;
document.addEventListener("keydown", (e) => {
  if (e.key === "d" && !e.target.matches("input, select")) debugPinch = !debugPinch;
});

function render(d) {
  const c = ctx2d.canvas, dpr = devicePixelRatio || 1;
  const W = c.clientWidth, H = c.clientHeight, small = W < 600;
  if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
    c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
  }
  const font = (px, weight = 400) => { ctx2d.font = `${weight} ${px}px "Avenir Next",system-ui,sans-serif`; };
  const dot = (x, y, r) => { ctx2d.beginPath(); ctx2d.arc(x, y, r, 0, 7); };
  ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx2d.clearRect(0, 0, W, H);

  const { root, span, scale } = settings();
  const spell = speller(root, scale);
  const noteX = (m) => W * (PITCH_X[0] + ((m - root) / span) * (PITCH_X[1] - PITCH_X[0]));
  const levelY = (v) => H * (LEVEL_Y[0] + v * (LEVEL_Y[1] - LEVEL_Y[0]));

  // note guides
  const steps = SCALES[scale] ?? SCALES.ionian;
  const roomy = (W * (PITCH_X[1] - PITCH_X[0]) * 12) / (span * steps.length) > (small ? 18 : 26);
  font(small ? 11 : 13);
  ctx2d.textAlign = "center";
  ctx2d.fillStyle = COLOURS.notes;
  for (let m = root; m <= root + span; m++) {
    const step = (m - root) % 12;
    if (!steps.includes(step)) continue;
    ctx2d.globalAlpha = step ? 0.18 : 0.6;
    ctx2d.fillRect(noteX(m) - 0.5, 0, 1, H - 26);
    ctx2d.globalAlpha = step ? 0.75 : 1;
    const beside = noteX(m - step + (step > 6 ? 12 : 0)); // the nearest tonic
    if (!step || (roomy && Math.abs(noteX(m) - beside) > (small ? 18 : 22))) ctx2d.fillText(step ? spell(m).name : spell(m).full, noteX(m), H - 9);
  }
  // level guides
  ctx2d.fillStyle = "#f3eadf";
  ctx2d.textAlign = "right";
  font(11);
  for (const v of [0, 0.5, 1]) {
    ctx2d.globalAlpha = 0.16;
    ctx2d.fillRect(noteX(root), levelY(v) - 0.5, noteX(root + span) - noteX(root), 1);
    ctx2d.globalAlpha = 0.7;
    ctx2d.fillText(`${v * 100}%`, W - 4, levelY(v) - 4);
  }

  // a label that stays readable over the camera picture
  const label = (text, x, y, colour, px) => {
    font(px, 600);
    ctx2d.textAlign = "center";
    const half = ctx2d.measureText(text).width / 2 + 6;
    x = Math.min(W - half, Math.max(half, x));
    ctx2d.globalAlpha = 1;
    ctx2d.lineJoin = "round";
    ctx2d.lineWidth = 4;
    ctx2d.strokeStyle = "#14110f";
    ctx2d.strokeText(text, x, y);
    ctx2d.fillStyle = colour;
    ctx2d.fillText(text, x, y);
  };
  // Draw a compact palm + finger diagram for a choice-mode gesture
  const drawGestureHint = (gesture, cx, top, col) => {
    const up = GESTURE_UP[gesture];
    if (!up) return;
    const sc = small ? 0.75 : 1;
    const fW = 7 * sc, fHi = 22 * sc, fGap = 2.5 * sc;
    const palmW = 4 * fW + 3 * fGap, palmH = 15 * sc;
    const thumbW = 7 * sc, thumbHi = 16 * sc;
    const totalW = thumbW + 5 * sc + palmW;
    const palmX = cx - totalW / 2 + thumbW + 5 * sc;
    const thumbX = palmX - 5 * sc - thumbW;
    const palmY = top + fHi;
    ctx2d.save();
    ctx2d.globalAlpha = 0.7;
    ctx2d.fillStyle = "#14110f";
    ctx2d.beginPath();
    ctx2d.roundRect(thumbX - 5, top - 4, totalW + 10, fHi + palmH + 10, 7);
    ctx2d.fill();
    ctx2d.globalAlpha = 1;
    ctx2d.strokeStyle = col;
    ctx2d.lineWidth = 2;
    ctx2d.lineCap = "round";
    ctx2d.lineJoin = "round";
    // thumb (only when extended)
    if (up[0]) {
      ctx2d.beginPath();
      ctx2d.roundRect(thumbX, palmY - thumbHi + palmH * 0.4, thumbW, thumbHi, thumbW / 2);
      ctx2d.stroke();
    }
    // palm
    ctx2d.beginPath();
    ctx2d.roundRect(palmX, palmY, palmW, palmH, palmH / 3);
    ctx2d.stroke();
    // index, middle, ring, pinky — extended tall, curled as a small knuckle nub
    for (let f = 0; f < 4; f++) {
      const fH = up[f + 1] ? fHi : 4 * sc;
      ctx2d.beginPath();
      ctx2d.roundRect(palmX + f * (fW + fGap), palmY - fH, fW, fH, fW / 2);
      ctx2d.stroke();
    }
    ctx2d.restore();
  };
  const moving = d.voices.at(-1);
  const effect = effectMenus[d.controlling]?.value;

  // what's been left in place: voices still sounding, effects still on
  const ring = (x, y, colour, text) => {
    ctx2d.globalAlpha = 1;
    ctx2d.strokeStyle = colour;
    ctx2d.lineWidth = 3;
    dot(x, y, 10);
    ctx2d.stroke();
    label(text, x, y - 17, colour, 14);
  };
  for (const [name, { x, finger }] of Object.entries(d.effectMarks)) {
    const level = d.effects[name];
    if (level < 0.005 || (d.effectHand && name === effect)) continue; // off, or the hand itself is showing it
    ring(x * W, levelY(level), FINGER_COLOURS.effects[finger], `${EFFECTS[name].label} ${Math.round(level * 100)}%`);
  }
  for (const v of d.voices.slice(0, -1)) ring(noteX(v.midi), levelY(v.volume), FINGER_COLOURS.notes[v.id], spell(v.midi).full);
  // hands
  for (const [role, hand, active, says, held, choosing, pendGesture, pendProgress, okProgress] of [
    ["effects", d.effectHand, d.controlling, effect && `${EFFECTS[effect].label} ${Math.round((d.effects[effect] ?? 0) * 100)}%`, d.effectsHeld, d.effectsChoice, d.effectsGesture, d.effectsProgress, d.effectsOkProgress],
    ["notes",   d.noteHand,   moving?.id,    moving && spell(moving.midi).full,                                                   d.notesHeld,  d.notesChoice,  d.notesGesture,  d.notesProgress,  d.notesOkProgress],
  ]) {
    if (!hand) continue;
    const at = hand.landmarks.map((p) => [p.x * W, p.y * H]);
    const colour = held ? "rgba(243,234,223,0.4)" : choosing ? "#b3a496" : (FINGER_COLOURS[role][active] ?? COLOURS[role]);
    ctx2d.strokeStyle = ctx2d.fillStyle = colour;
    ctx2d.lineWidth = 3;
    ctx2d.lineCap = ctx2d.lineJoin = "round";
    ctx2d.globalAlpha = 0.8;
    for (const bones of BONES) {
      ctx2d.beginPath();
      for (const i of bones) ctx2d.lineTo(...at[i]);
      ctx2d.stroke();
    }
    ctx2d.globalAlpha = 1;
    const tips = active === "ringPinky" ? ["ring", "pinky"] : [active];
    FINGERS.forEach((f, i) => { dot(...at[4 + i * 4], tips.includes(f) ? 10 : 4); ctx2d.fill(); });
    const ctrlOf = { thumb: "thumb", index: "index", middle: "middle", ring: "ringPinky", pinky: "pinky" };
    const pending = role === "notes" ? d.notesPending : d.effectsPending;
    ctx2d.lineWidth = 2;
    FINGERS.forEach((f, i) => {
      const p = (pending ?? {})[ctrlOf[f]] ?? 0;
      if (p <= 0) return;
      ctx2d.strokeStyle = FINGER_COLOURS[role][ctrlOf[f]];
      ctx2d.globalAlpha = 0.8 * p;
      dot(...at[4 + i * 4], 4 + p * 10);
      ctx2d.stroke();
    });
    dot(hand.x * W, hand.y * H, 9);
    ctx2d.fill();
    const labelY = Math.max(...at.map((p) => p[1])) + 26;
    if (choosing && pendGesture) {
      drawGestureHint(pendGesture, hand.x * W, labelY, colour);
    } else {
      const handLabel = held ? `${says}  ·  hold` : choosing ? "choose…" : says;
      if (handLabel) label(handLabel, hand.x * W, labelY, colour, small ? 16 : 20);
    }
    if (okProgress > 0) {
      ctx2d.globalAlpha = 0.9;
      ctx2d.strokeStyle = COLOURS[role];
      ctx2d.lineWidth = 4;
      ctx2d.beginPath();
      ctx2d.arc(hand.x * W, hand.y * H, 18, -Math.PI / 2, -Math.PI / 2 + okProgress * 2 * Math.PI);
      ctx2d.stroke();
    }
    if (choosing && pendProgress > 0) {
      ctx2d.globalAlpha = 0.9;
      ctx2d.strokeStyle = FINGER_COLOURS[role][pendGesture] ?? colour;
      ctx2d.lineWidth = 4;
      ctx2d.beginPath();
      ctx2d.arc(hand.x * W, hand.y * H, 18, -Math.PI / 2, -Math.PI / 2 + pendProgress * 2 * Math.PI);
      ctx2d.stroke();
    }
    if (debugPinch && hand.fingers) {
      const { extension, pinch } = hand.fingers;
      const slots = [
        { ctrl: "thumb",     val: extension.thumb,  thresh: 0.5,  lbl: "ext.t" },
        { ctrl: "index",     val: extension.index,  thresh: 0.5,  lbl: "ext.i" },
        { ctrl: "middle",    val: extension.middle, thresh: 0.5,  lbl: "ext.m" },
        { ctrl: "ringPinky", val: extension.ring,   thresh: 0.4,  lbl: "ext.r" },
        { ctrl: "pinky",     val: extension.pinky,  thresh: 0.5,  lbl: "ext.p" },
        { ctrl: "index",     val: pinch.index ?? 0, thresh: 0.65, lbl: "pch.i" },
      ];
      const bW = 12, gap = 3, maxH = 48;
      const totalW = slots.length * (bW + gap) - gap;
      const sx = Math.min(W - totalW - 6, Math.max(4, hand.x * W - totalW / 2));
      const by = Math.min(H - 76, Math.max(...at.map((p) => p[1])) + 44);
      ctx2d.globalAlpha = 0.75;
      ctx2d.fillStyle = "#14110f";
      ctx2d.fillRect(sx - 2, by - 2, totalW + 4, maxH + 20);
      slots.forEach(({ ctrl, val, thresh, lbl }, i) => {
        val = val ?? 0;
        const bx = sx + i * (bW + gap);
        const h = Math.max(1, val * maxH);
        ctx2d.globalAlpha = val > thresh ? 1 : 0.4;
        ctx2d.fillStyle = FINGER_COLOURS[role][ctrl];
        ctx2d.fillRect(bx, by + maxH - h, bW, h);
        ctx2d.globalAlpha = 0.9;
        ctx2d.strokeStyle = "#fff";
        ctx2d.lineWidth = 1;
        ctx2d.beginPath();
        const ty = by + maxH * (1 - thresh);
        ctx2d.moveTo(bx, ty); ctx2d.lineTo(bx + bW, ty); ctx2d.stroke();
        font(8);
        ctx2d.textAlign = "center";
        ctx2d.fillStyle = "#f3eadf";
        ctx2d.globalAlpha = 1;
        ctx2d.fillText(val.toFixed(2), bx + bW / 2, by + maxH + 11);
        ctx2d.globalAlpha = 0.55;
        ctx2d.fillText(lbl, bx + bW / 2, by + maxH + 19);
      });
    }
  }

  recorder.drawFrame(video, ctx2d.canvas, stage.classList.contains("noCamera"));

  if (tracker.stats) {
    const { gap, ms, device } = tracker.stats;
    const fps = `${Math.round(1000 / gap)} fps`;
    font(12);
    ctx2d.globalAlpha = 0.7;
    ctx2d.fillStyle = COLOURS.effects;
    ctx2d.textAlign = "left";
    ctx2d.fillText(small ? fps : `${fps} · ${Math.round(ms)} ms ${device}`, 8, 18);
  }

  // meters below the stage
  $("note").style.color = FINGER_COLOURS.notes[moving?.id] ?? "";
  for (const id of VOICE_SLOTS) {
    const v = d.voices.find((w) => w.id === id);
    cells.notes[id](v?.volume ?? 0, v ? spell(v.midi).full : "–", v ? (v === moving ? "on moving" : "on") : "");
  }
  for (const f of CONTROLS) {
    const name = effectMenus[f].value, level = d.effects[name] ?? 0;
    cells.effects[f](level, EFFECTS[name]?.short ?? "–", d.effectHand && f === d.controlling ? "on moving" : level ? "on" : "");
  }
  if (!moving) {
    $("note").textContent = "–";
    $("detail").textContent = synth ? "show right hand" : "silent";
  } else {
    const cents = Math.round((moving.midi - Math.round(moving.midi)) * 100);
    $("note").textContent = spell(moving.midi).full;
    $("detail").textContent = `${midiToHz(moving.midi).toFixed(0)} Hz${cents ? `  ${cents > 0 ? "+" : ""}${cents}¢` : ""}  vol ${Math.round(moving.volume * 100)}%`;
  }
}
const idle = () => render({ voices: [], effects: {}, effectMarks: {}, controlling: null, noteHand: null, effectHand: null, notesPending: {}, effectsPending: {}, notesHeld: false, effectsHeld: false, notesChoice: false, notesGesture: null, notesProgress: 0, notesOkProgress: 0, effectsChoice: false, effectsGesture: null, effectsProgress: 0, effectsOkProgress: 0 });

for (const [name, { label }] of Object.entries(VOICES)) $("voice").add(new Option(label, name));
// tonic menu: every note from C2 to B4
for (let m = 36; m < 72; m++) {
  const flat = { 1: "D♭", 3: "E♭", 6: "G♭", 8: "A♭", 10: "B♭" }[m % 12];
  const octave = Math.floor(m / 12) - 1;
  $("root").add(new Option(noteName(m) + (flat ? ` / ${flat}${octave}` : ""), m, m === 48, m === 48));
}
for (const id of ["voice", "root", "octaves", "scale"]) {
  const v = localStorage.getItem(id);
  if (v) $(id).value = v;
}

// ---- starting and stopping ----

const ERRORS = {
  NotAllowedError: "The browser blocked the camera. Allow it in your browser and system privacy settings, then try again.",
  NotFoundError: "No camera was found. Connect one and try again.",
  NotReadableError: "Another app may be using the camera. Close it and try again.",
  InsecureContextError: "The camera only works when this page is opened over https, or at http://localhost.",
};
function say(text, error = false) { $("message").textContent = text; $("message").classList.toggle("error", error); }

function begin() {
  synth = new Synth($("voice").value);
  roles = new HandRoles();
  filters = Object.fromEntries(["notes", "effects"].map((r) => [r, { x: new OneEuro(), y: new OneEuro() }]));
  seen = { notes: -Infinity, effects: -Infinity };
  voices = [];
  noteSwitches.reset();
  noteHand.reset();
  noteGesturePicker.reset();
  effectSwitches.reset();
  effectHand.reset();
  effectGesturePicker.reset();
  $("startCam").disabled = true;
  $("stop").disabled = false;
  $("record").disabled = false;
}
function stopRecording() {
  recorder.stop();
  $("record").textContent = "Record";
  $("record").classList.remove("recording");
}
function stop() {
  if (recorder.active) stopRecording();
  tracker.stop();
  synth?.close();
  synth = null;
  $("startCam").disabled = false;
  $("stop").disabled = true;
  $("record").disabled = true;
  $("intro").hidden = false;
  fitStage();
}

$("startCam").onclick = async () => {
  begin();
  const mine = synth;
  say("Starting the camera and loading hand tracking (about 8 MB the first time)…");
  try {
    await tracker.start(onResult);
    if (synth !== mine) return;
    tracker.stream.getVideoTracks()[0].onended = () => { stop(); say("The camera was disconnected. Reconnect it and start again.", true); };
    $("intro").hidden = true;
    walkthrough.start();
  } catch (e) {
    if (synth !== mine) return;
    console.error(e);
    stop();
    say(ERRORS[e.name] ?? `Couldn't start hand tracking: ${e.message || e}. Check your internet connection and try again.`, true);
  }
};
$("stop").onclick = () => { stop(); say("Stopped. Start again whenever you like."); };
$("record").onclick = () => {
  if (recorder.active) {
    stopRecording();
  } else {
    recorder.start(synth, video, ctx2d.canvas, stopRecording);
    $("record").textContent = "Stop rec.";
    $("record").classList.add("recording");
  }
};
$("showTutorial").onclick = () => { walkthrough.restart(); showSettings(false); };

// fill the space available, at the camera's own shape once it is on
function fitStage() {
  const { clientWidth: w, clientHeight: h } = $("stageWrap");
  const ar = video.videoWidth / video.videoHeight || w / h;
  const width = Math.min(w, h * ar);
  stage.style.width = `${width}px`;
  stage.style.height = `${width / ar}px`;
  if (!synth) idle();
}
video.onloadedmetadata = video.onresize = fitStage; // onresize: a phone was turned

// the browser pauses tracking in hidden tabs, so don't leave a note droning
document.addEventListener("visibilitychange", () => { if (document.hidden) synth?.silence(); });

// on small screens the settings are a pop-up sheet (see style.css)
function showSettings(open) {
  $("settings").classList.toggle("open", open);
  $("openSettings").ariaExpanded = open;
  if (open) $("closeSettings").focus();
  else if ($("settings").contains(document.activeElement)) $("openSettings").focus();
}
$("openSettings").onclick = () => showSettings(!$("settings").classList.contains("open"));
$("closeSettings").onclick = () => showSettings(false);
stage.addEventListener("click", () => showSettings(false));
document.addEventListener("keydown", (e) => { if (e.key === "Escape") showSettings(false); });

$("settings").onsubmit = (e) => e.preventDefault();
$("voice").onchange = () => { localStorage.setItem("voice", $("voice").value); synth?.setVoice($("voice").value); };
for (const id of ["root", "octaves", "scale"]) $(id).onchange = () => { localStorage.setItem(id, $(id).value); if (!synth) idle(); };
new ResizeObserver(fitStage).observe($("stageWrap"));
fitStage();

preload().catch(() => {}); // get a head start; Start camera reports any problem

// hides only the picture; tracking and the hand outlines carry on
const showCamera = $("showCamera"), swapHands = $("swapHands");
swapHands.checked = localStorage.getItem("swapHands") === "yes";
swapHands.onchange = () => localStorage.setItem("swapHands", swapHands.checked ? "yes" : "no");
showCamera.checked = localStorage.getItem("showCamera") !== "no";
showCamera.onchange = () => {
  stage.classList.toggle("noCamera", !showCamera.checked);
  localStorage.setItem("showCamera", showCamera.checked ? "yes" : "no");
};
showCamera.onchange();

// installable, and playable offline after the first use (see sw.js)
navigator.serviceWorker?.register("sw.js").catch((e) => console.warn("Offline support unavailable:", e));

export { synth, stop };
