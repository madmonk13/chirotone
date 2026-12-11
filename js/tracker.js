// Webcam + MediaPipe hand landmarks. Video is processed on this computer only.
const LIB = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0";
const MODEL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

let loading = null;

/** Starts loading hand tracking. Safe to call early and often; a failure can be retried. */
export function preload() {
  loading ??= load().catch((e) => { loading = null; throw e; });
  return loading;
}

async function load() {
  // Download first, so a network problem is reported as one instead of looking
  // like the graphics chip failed and leaving us on the much slower CPU.
  const [{ FilesetResolver, HandLandmarker }, model] = await Promise.all([
    import(`${LIB}/vision_bundle.mjs`),
    fetch(MODEL).then((r) => {
      if (!r.ok) throw new Error(`the hand model download failed (${r.status})`);
      return r.arrayBuffer();
    }),
  ]);
  const files = await FilesetResolver.forVisionTasks(`${LIB}/wasm`);
  let error;
  for (const device of ["GPU", "GPU", "CPU"]) { // a second chance before the slow way
    try {
      const landmarker = await HandLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetBuffer: new Uint8Array(model.slice(0)), delegate: device },
        runningMode: "VIDEO",
        numHands: 2,
      });
      return { landmarker, device };
    } catch (e) { error = e; console.warn(`Hand tracking on ${device} failed:`, e); }
  }
  throw error;
}

export class Tracker {
  constructor(video) { this.video = video; this.running = false; }

  async start(onResult) {
    this.running = true;
    let landmarker, device;
    try {
      if (!navigator.mediaDevices) throw new DOMException("", "InsecureContextError");
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 }, facingMode: "user" },
      });
      this.video.srcObject = this.stream;
      await this.video.play();
      ({ landmarker, device } = await preload());
    } catch (e) { this.stop(); throw e; }
    // Run the moment a camera frame arrives rather than at the next screen repaint.
    const v = this.video;
    const next = v.requestVideoFrameCallback
      ? (fn) => v.requestVideoFrameCallback(fn) : (fn) => requestAnimationFrame(fn);
    let lastTime = -1, last = 0;
    const tick = () => {
      if (!this.running) return;
      next(tick);
      if (v.currentTime === lastTime) return;
      lastTime = v.currentTime;
      const now = performance.now();
      const result = landmarker.detectForVideo(v, now);
      const ms = performance.now() - now;
      if (last) {
        const s = (this.stats ??= { gap: now - last, ms, device });
        s.gap += 0.05 * (now - last - s.gap);
        s.ms += 0.05 * (ms - s.ms);
      }
      last = now;
      onResult(result, now / 1000);
    };
    if (this.running) next(tick);
  }
  stop() {
    this.running = false;
    this.stats = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.video.srcObject = null;
  }
}
