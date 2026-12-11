import { FINGERS, FingerSwitches, HARMONY, OneEuro, RoleAssigner, SCALES, clamp01, effectLevels, fingerFeatures, harmonyNote, midiToHz, noteName, palmCentre, snap, speller, unlerp } from "./hands.js";
import { Synth, VOICES } from "./synth.js";
import { Tracker, preload } from "./tracker.js";

const $ = (id) => document.getElementById(id);
const COLOURS = { pitch: "#f0b04f", volume: "#6fd0bd" };
const LEFT_ZONE = 0.25;        // this much of the view is for the left hand only
// The scale fills the rest, bar a sliver where a palm is half out of shot.
const PITCH_X = [LEFT_ZONE, 0.96];  // left = lowest note, right = highest
const VOLUME_Y = [0.82, 0.2];  // bottom = silent, top = loudest
const ONE_HAND_VOLUME = 0.6;   // until a volume hand has been seen
const LOST_GRACE = 0.15;       // seconds to ride out a missed detection
const BONES = [[0,1,2,3,4],[0,5,6,7,8],[5,9,10,11,12],[9,13,14,15,16],[13,17,18,19,20],[0,17]];

const video = $("video"), stage = $("stage"), ctx2d = $("overlay").getContext("2d");
const tracker = new Tracker(video);
const switches = new FingerSwitches();       // right hand: harmony
const effectSwitches = new FingerSwitches(); // left hand: effects
let synth = null, mode = null, roles, filters, volume, effectFingers, pitchSeen;

const settings = () => ({ root: +$("root").value, span: +$("octaves").value * 12, scale: $("scale").value });

const EFFECTS = { resonance: "Resonance", reverb: "Reverb", delay: "Delay", distortion: "Distortion", bitcrusher: "Bitcrusher" };

// ---- turning hand positions into sound ----

/**
 * Latest reading, also sent as a "chirotone" event on window each frame:
 *   { time, note, hz, harmony, volume, effects, pitchHand, volumeHand }
 * where effects is the active ones as { name: level }, level being 0..1;
 * harmony lists the finger notes sounding, as { finger, midi }, and
 * each hand is null or
 *   { x, y, landmarks, fingers: { extension, pinch, spread } }   (all 0..1)
 * Use it to drive anything else from the hands.
 */
let frame = null;

function update(hands, time) {
  const s = settings();
  if (hands.volume) volume = unlerp(...VOLUME_Y, hands.volume.y);
  if (hands.volume?.fingers) { // if the left hand leaves, volume and effects hold
    effectFingers = effectSwitches.update(hands.volume.fingers.extension);
  }
  const effects = effectLevels(effectFingers, assignedEffects(), +$("amount").value / 100);
  if (hands.pitch) {
    pitchSeen = time;
    const raw = s.root + unlerp(...PITCH_X, hands.pitch.x) * s.span;
    const midi = snap(raw, s.scale, s.root);
    const { extension } = hands.pitch.fingers ?? {}; // the mouse has no fingers
    const on = extension ? switches.update(extension) : {};
    const notes = Object.keys(HARMONY).map((finger) => (
      { finger, midi: harmonyNote(midi, finger, s.scale, s.root), on: !!on[finger] }));
    frame = { midi, hz: midiToHz(midi), notes };
  }
  const sounding = frame && time - pitchSeen < LOST_GRACE;
  if (sounding) {
    synth.play([{ hz: frame.hz, on: true }, ...frame.notes.map(({ midi, on }) => ({ hz: midiToHz(midi), on }))], volume, effects);
  } else { synth.silence(); switches.reset(); frame = null; }
  const detail = {
    time, note: frame?.midi ?? null, hz: frame?.hz ?? null,
    harmony: frame?.notes.filter((n) => n.on).map(({ finger, midi }) => ({ finger, midi })) ?? [],
    volume: sounding ? volume : 0,
    effects, pitchHand: hands.pitch, volumeHand: hands.volume,
  };
  window.dispatchEvent(new CustomEvent("chirotone", { detail }));
  render(detail);
}

function onResult(result, time) {
  if (!synth) return;
  const hands = result.landmarks.map((lm, i) => {
    const landmarks = lm.map((p) => ({ x: 1 - p.x, y: p.y, z: p.z })); // mirror
    return { landmarks, ...palmCentre(landmarks), fingers: fingerFeatures(landmarks, result.worldLandmarks[i], video.videoWidth / video.videoHeight) };
  });
  const a = roles.assign(hands.map(({ x, y }) => ({ x, y })));
  const pick = (role) => {
    const f = filters[role];
    if (a[role] === null) { f.x.reset(); f.y.reset(); return null; }
    const h = hands[a[role]];
    return { ...h, x: f.x.filter(h.x, time), y: f.y.filter(h.y, time) };
  };
  update({ pitch: pick("pitch"), volume: pick("volume") }, time);
}

// ---- drawing ----

const effectMenus = {};
const saved = (key, fallback) => {
  try { return { ...fallback, ...JSON.parse(localStorage.getItem(key)) }; } catch { return fallback; }
};
const chosen = saved("effects", {
  thumb: "reverb", index: "distortion", middle: "resonance", ring: "", pinky: "bitcrusher", amount: 60,
});
const assignedEffects = () => Object.fromEntries(FINGERS.map((f) => [f, effectMenus[f].value]));
function saveEffects() {
  localStorage.setItem("effects", JSON.stringify({ ...assignedEffects(), amount: +$("amount").value }));
  $("amountText").textContent = `${$("amount").value}%`;
}
function effectMenu(finger) {
  const menu = (effectMenus[finger] = document.createElement("select"));
  menu.ariaLabel = `Effect for left ${finger}`;
  menu.add(new Option("None", ""));
  for (const [name, label] of Object.entries(EFFECTS)) menu.add(new Option(label, name));
  menu.value = chosen[finger];
  if (menu.selectedIndex < 0) menu.value = "";
  menu.onchange = saveEffects;
  return menu;
}

const bars = {};
for (const [role, id] of [["volume", "fVolume"], ["pitch", "fPitch"]]) {
  bars[role] = Object.fromEntries(FINGERS.map((f) => {
    const el = document.createElement("div");
    el.className = "finger";
    el.innerHTML = `<div class="bar"><i></i></div>${f}`;
    if (role === "pitch") {
      const tag = document.createElement("span");
      tag.className = "interval";
      tag.textContent = HARMONY[f]?.label ?? "";
      el.append(tag);
    } else el.append(effectMenu(f));
    $(id).append(el);
    return [f, el.querySelector("i")];
  }));
}

$("amount").value = chosen.amount;
$("amount").oninput = saveEffects;
saveEffects();

function render(d) {
  const c = ctx2d.canvas, dpr = devicePixelRatio || 1;
  const W = c.clientWidth, H = c.clientHeight;
  if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
    c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
  }
  ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx2d.clearRect(0, 0, W, H);
  const { root, span, scale } = settings();
  const noteX = (m) => W * (PITCH_X[0] + ((m - root) / span) * (PITCH_X[1] - PITCH_X[0]));

  // left-hand area
  ctx2d.globalAlpha = 0.1;
  ctx2d.fillStyle = COLOURS.volume;
  ctx2d.fillRect(0, 0, W * LEFT_ZONE, H);

  // note guides
  const steps = SCALES[scale] ?? SCALES.ionian;
  ctx2d.font = '13px "Avenir Next",system-ui,sans-serif';
  ctx2d.textAlign = "center";
  ctx2d.fillStyle = COLOURS.pitch;
  const spell = speller(root, scale);
  const roomy = (W * (PITCH_X[1] - PITCH_X[0]) * 12) / (span * steps.length) > 26;
  for (let m = root; m <= root + span; m++) {
    const step = (m - root) % 12;
    if (!steps.includes(step)) continue;
    ctx2d.globalAlpha = step ? 0.18 : 0.6;
    ctx2d.fillRect(noteX(m) - 0.5, 0, 1, H - 26);
    ctx2d.globalAlpha = step ? 0.75 : 1;
    if (!step || roomy) ctx2d.fillText(step ? spell(m).name : spell(m).full, noteX(m), H - 9);
  }
  // volume scale
  ctx2d.globalAlpha = 1;
  ctx2d.fillStyle = "#ffffff22";
  const top = H * VOLUME_Y[1], bottom = H * VOLUME_Y[0];
  ctx2d.fillRect(16, top, 8, bottom - top);
  ctx2d.fillStyle = COLOURS.volume;
  ctx2d.fillRect(16, bottom - (bottom - top) * volume, 8, (bottom - top) * volume);

  for (const [role, hand] of [["volume", d.volumeHand], ["pitch", d.pitchHand]]) {
    for (const f of FINGERS) bars[role][f].style.transform = `scaleY(${hand?.fingers?.extension[f] ?? 0})`;
    const isOn = (f) => role === "pitch" ? d.harmony.some((n) => n.finger === f) : !!effectFingers?.[f] && !!effectMenus[f].value;
    for (const f of FINGERS) bars[role][f].closest(".finger").classList.toggle("on", isOn(f));
    if (!hand) continue;
    ctx2d.strokeStyle = ctx2d.fillStyle = COLOURS[role];
    if (hand.landmarks) {
      ctx2d.lineWidth = 2;
      ctx2d.globalAlpha = 0.7;
      for (const b of BONES) {
        ctx2d.beginPath();
        for (const i of b) ctx2d.lineTo(hand.landmarks[i].x * W, hand.landmarks[i].y * H);
        ctx2d.stroke();
      }
      FINGERS.forEach((f, i) => {
        const on = isOn(f);
        ctx2d.globalAlpha = on ? 1 : 0.7;
        dot(hand.landmarks[4 + i * 4], on ? 10 : 4);
      });
    }
    ctx2d.globalAlpha = 1;
    dot(hand, 9);
  }
  function dot(p, r) { ctx2d.beginPath(); ctx2d.arc(p.x * W, p.y * H, r, 0, 7); ctx2d.fill(); }

  if (tracker.stats) {
    const { gap, ms, device } = tracker.stats;
    ctx2d.globalAlpha = 0.7;
    ctx2d.fillStyle = COLOURS.volume;
    ctx2d.textAlign = "left";
    ctx2d.font = '12px "Avenir Next",system-ui,sans-serif';
    ctx2d.fillText(`${Math.round(1000 / gap)} fps · ${Math.round(ms)} ms ${device}`, 10, H - 9);
  }

  $("effectLabel").textContent = Object.entries(d.effects).map(([name, level]) => `· ${EFFECTS[name]} ${Math.round(level * 100)}%`).join(" ");
  if (d.note === null) {
    $("note").textContent = "–";
    $("chord").textContent = "";
    $("detail").textContent = synth ? "waiting for right hand" : "silent";
  } else {
    const cents = Math.round((d.note - Math.round(d.note)) * 100);
    $("note").textContent = spell(d.note).full;
    $("chord").textContent = d.harmony.map((n) => "+" + spell(n.midi).full).join(" ");
    $("detail").textContent = `${d.hz.toFixed(0)} Hz  ${cents > 0 ? "+" : ""}${cents}¢  vol ${Math.round(d.volume * 100)}%`;
  }
}
const idle = () => render({ note: null, harmony: [], effects: {}, volume: 0, pitchHand: null, volumeHand: null });

for (const [name, { label }] of Object.entries(VOICES)) $("voice").add(new Option(label, name));
// tonic menu: every note from C2 to B4
for (let m = 36; m < 72; m++) {
  const flat = { 1: "D♭", 3: "E♭", 6: "G♭", 8: "A♭", 10: "B♭" }[m % 12];
  const octave = Math.floor(m / 12) - 1;
  $("root").add(new Option(noteName(m) + (flat ? ` / ${flat}${octave}` : ""), m, m === 48, m === 48));
}

// ---- starting and stopping ----

const ERRORS = {
  NotAllowedError: "The browser blocked the camera. Allow it for this page (and for your browser in System Settings › Privacy & Security › Camera), then try again.",
  NotFoundError: "No camera was found. Connect one and try again, or play with the mouse.",
  NotReadableError: "Another app may be using the camera. Close it and try again.",
  InsecureContextError: "The camera only works when this page is opened at http://localhost.",
};
function say(text, error = false) { $("message").textContent = text; $("message").classList.toggle("error", error); }

function begin(newMode) {
  mode = newMode;
  synth = new Synth($("voice").value);
  roles = new RoleAssigner(LEFT_ZONE);
  filters = Object.fromEntries(["pitch", "volume"].map((r) => [r, { x: new OneEuro(), y: new OneEuro() }]));
  volume = ONE_HAND_VOLUME;
  pitchSeen = -Infinity;
  switches.reset();
  effectSwitches.reset();
  effectFingers = null;
  frame = null;
  $("startCam").disabled = $("startMouse").disabled = true;
  $("stop").disabled = false;
}
function stop() {
  tracker.stop();
  synth?.close();
  synth = mode = frame = null;
  volume = 0;
  effectFingers = null;
  $("startCam").disabled = $("startMouse").disabled = false;
  $("stop").disabled = true;
  $("intro").hidden = false;
  idle();
}

$("startCam").onclick = async () => {
  begin("camera");
  const mine = synth;
  say("Starting the camera and loading hand tracking (about 8 MB the first time)…");
  try {
    await tracker.start(onResult);
    if (synth !== mine) return;
    tracker.stream.getVideoTracks()[0].onended = () => { stop(); say("The camera was disconnected. Reconnect it and start again.", true); };
    $("intro").hidden = true;
  } catch (e) {
    if (synth !== mine) return;
    console.error(e);
    stop();
    say(ERRORS[e.name] ?? `Couldn't start hand tracking: ${e.message || e}. Check your internet connection and try again.`, true);
  }
};
$("startMouse").onclick = () => { begin("mouse"); $("intro").hidden = true; idle(); };
$("stop").onclick = () => { stop(); say("Stopped. Start again whenever you like."); };

// fit the stage in the space above the panel, at the camera's own shape
function fitStage() {
  const { clientWidth: w, clientHeight: h } = $("stageWrap");
  const ar = video.videoWidth / video.videoHeight || 16 / 9;
  const width = Math.min(w, h * ar);
  stage.style.width = `${width}px`;
  stage.style.height = `${width / ar}px`;
  if (!synth) idle();
}
video.onloadedmetadata = fitStage;

// mouse: sideways is pitch, up and down is volume
stage.addEventListener("pointermove", (e) => {
  if (mode !== "mouse") return;
  const r = stage.getBoundingClientRect();
  const x = clamp01((e.clientX - r.left) / r.width), y = clamp01((e.clientY - r.top) / r.height);
  update({ pitch: { x, y }, volume: { x: 0.03, y } }, performance.now() / 1000);
});
stage.addEventListener("pointerleave", () => {
  if (mode === "mouse") update({ pitch: null, volume: null }, Infinity);
});

// the browser pauses tracking in hidden tabs, so don't leave a note droning
document.addEventListener("visibilitychange", () => { if (document.hidden) synth?.silence(); });

$("controls").onsubmit = (e) => e.preventDefault();
$("voice").onchange = () => synth?.setVoice($("voice").value);
for (const id of ["root", "octaves", "scale"]) $(id).onchange = () => { if (!synth) idle(); };
volume = 0;
new ResizeObserver(fitStage).observe($("stageWrap"));
fitStage();

preload().catch(() => {}); // get a head start; Start camera reports any problem

// hides only the picture; tracking and the hand outlines carry on
const showCamera = $("showCamera");
showCamera.checked = localStorage.getItem("showCamera") !== "no";
showCamera.onchange = () => {
  stage.classList.toggle("noCamera", !showCamera.checked);
  localStorage.setItem("showCamera", showCamera.checked ? "yes" : "no");
};
showCamera.onchange();

// installable, and playable offline after the first use (see sw.js)
navigator.serviceWorker?.register("sw.js").catch((e) => console.warn("Offline support unavailable:", e));

export { synth, stop };
