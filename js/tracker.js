// Webcam + MediaPipe hand landmarks. Video is processed on this computer only.
const LIB = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0";
const MODEL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

let landmarker; // kept between stop/start
async function load() {
  const { FilesetResolver, HandLandmarker } = await import(`${LIB}/vision_bundle.mjs`);
  const files = await FilesetResolver.forVisionTasks(`${LIB}/wasm`);
  const make = (delegate) => HandLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: MODEL, delegate },
    runningMode: "VIDEO",
    numHands: 2,
  });
  return make("GPU").catch(() => make("CPU"));
}

export class Tracker {
  constructor(video) { this.video = video; this.running = false; }

  async start(onResult) {
    this.running = true;
    try {
      if (!navigator.mediaDevices) throw new DOMException("", "InsecureContextError");
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 }, facingMode: "user" },
      });
      this.video.srcObject = this.stream;
      await this.video.play();
      landmarker ??= await load();
    } catch (e) { this.stop(); throw e; }
    let lastTime = -1;
    const tick = () => {
      if (!this.running) return;
      if (this.video.currentTime !== lastTime) {
        lastTime = this.video.currentTime;
        const now = performance.now();
        onResult(landmarker.detectForVideo(this.video, now), now / 1000);
      }
      requestAnimationFrame(tick);
    };
    if (this.running) tick();
  }
  stop() {
    this.running = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.video.srcObject = null;
  }
}
