import { FINGERS, OneEuro, RoleAssigner, SCALES, clamp01, fingerFeatures, midiToHz, noteName, palmCentre, snap, unlerp } from "./hands.js";
import { Synth } from "./synth.js";
import { Tracker } from "./tracker.js";

const $ = (id) => document.getElementById(id);
const COLOURS = { pitch: "#f0b04f", volume: "#6fd0bd" };
const PITCH_X = [0.42, 0.92];  // left edge = lowest note, right edge = highest
const VOLUME_Y = [0.82, 0.2];  // bottom = silent, top = loudest
const ONE_HAND_VOLUME = 0.6;   // until a volume hand has been seen
const LOST_GRACE = 0.15;       // seconds to ride out a missed detection
const BONES = [[0,1,2,3,4],[0,5,6,7,8],[5,9,10,11,12],[9,13,14,15,16],[13,17,18,19,20],[0,17]];

const video = $("video"), stage = $("stage"), ctx2d = $("overlay").getContext("2d");
const tracker = new Tracker(video);
let synth = null, mode = null, roles, filters, volume, pitchSeen;

const settings = () => ({ root: +$("root").value, span: +$("octaves").value * 12, scale: $("scale").value });

// ---- turning hand positions into sound ----

/**
 * Latest reading, also sent as a "chirotone" event on window each frame:
 *   { time, note, hz, volume, pitchHand, volumeHand }
 * where each hand is null or
 *   { x, y, landmarks, fingers: { extension, pinch, spread } }   (all 0..1)
 * This is the hook for effects, e.g. frame.volumeHand.fingers.pinch.index.
 */
let frame = null;

function update(hands, time) {
  const s = settings();
  if (hands.volume) volume = unlerp(...VOLUME_Y, hands.volume.y);
  if (hands.pitch) {
    pitchSeen = time;
    const raw = s.root + unlerp(...PITCH_X, hands.pitch.x) * s.span;
    const midi = snap(raw, s.scale, s.root);
    frame = { midi, hz: midiToHz(midi) };
  }
  const sounding = frame && time - pitchSeen < LOST_GRACE;
  if (sounding) synth.play(frame.hz, volume);
  else { synth.silence(); frame = null; }
  const detail = {
    time, note: frame?.midi ?? null, hz: frame?.hz ?? null, volume: sounding ? volume : 0,
    pitchHand: hands.pitch, volumeHand: hands.volume,
  };
  window.dispatchEvent(new CustomEvent("chirotone", { detail }));
  render(detail);
}

function onResult(result, time) {
  if (!synth) return;
  const hands = result.landmarks.map((lm, i) => {
    const landmarks = lm.map((p) => ({ x: 1 - p.x, y: p.y, z: p.z })); // mirror
    return { landmarks, ...palmCentre(landmarks), fingers: fingerFeatures(result.worldLandmarks[i]) };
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

const bars = {};
for (const [role, id] of [["volume", "fVolume"], ["pitch", "fPitch"]]) {
  bars[role] = Object.fromEntries(FINGERS.map((f) => {
    const el = document.createElement("div");
    el.className = "finger";
    el.innerHTML = `<div class="bar"><i></i></div>${f}`;
    $(id).append(el);
    return [f, el.querySelector("i")];
  }));
}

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

  // note guides
  const steps = SCALES[scale] ?? SCALES.major;
  ctx2d.font = '13px "Avenir Next",system-ui,sans-serif';
  ctx2d.textAlign = "center";
  ctx2d.fillStyle = COLOURS.pitch;
  for (let m = root; m <= root + span; m++) {
    const step = (m - root) % 12;
    if (!steps.includes(step)) continue;
    ctx2d.globalAlpha = step ? 0.18 : 0.6;
    ctx2d.fillRect(noteX(m) - 0.5, 0, 1, H - 26);
    if (!step) { ctx2d.globalAlpha = 1; ctx2d.fillText(noteName(m), noteX(m), H - 9); }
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
      for (const i of [4, 8, 12, 16, 20]) dot(hand.landmarks[i], 4);
    }
    ctx2d.globalAlpha = 1;
    dot(hand, 9);
  }
  function dot(p, r) { ctx2d.beginPath(); ctx2d.arc(p.x * W, p.y * H, r, 0, 7); ctx2d.fill(); }

  if (d.note === null) {
    $("note").textContent = "–";
    $("detail").textContent = synth ? "waiting for right hand" : "silent";
  } else {
    const cents = Math.round((d.note - Math.round(d.note)) * 100);
    $("note").textContent = noteName(d.note);
    $("detail").textContent = `${d.hz.toFixed(0)} Hz  ${cents > 0 ? "+" : ""}${cents}¢  vol ${Math.round(d.volume * 100)}%`;
  }
}
const idle = () => render({ note: null, volume: 0, pitchHand: null, volumeHand: null });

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
  roles = new RoleAssigner();
  filters = Object.fromEntries(["pitch", "volume"].map((r) => [r, { x: new OneEuro(), y: new OneEuro() }]));
  volume = ONE_HAND_VOLUME;
  pitchSeen = -Infinity;
  frame = null;
  $("startCam").disabled = $("startMouse").disabled = true;
  $("stop").disabled = false;
}
function stop() {
  tracker.stop();
  synth?.close();
  synth = mode = frame = null;
  volume = 0;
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
export { synth, stop };
