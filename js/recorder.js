export class Recorder {
  constructor() {
    this.canvas = document.createElement("canvas");
    this.ctx = this.canvas.getContext("2d");
    this._chunks = [];
    this._mr = null;
    this.active = false;
  }

  start(synth, video, overlayCanvas, onStop) {
    this.canvas.width = overlayCanvas.width;
    this.canvas.height = overlayCanvas.height;

    const videoStream = this.canvas.captureStream(30);
    const audioTrack = synth.audioStream.getAudioTracks()[0];
    const stream = new MediaStream([...videoStream.getTracks(), audioTrack]);

    this._chunks = [];
    const mimeType = [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
      "video/mp4",
    ].find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
    this._mr = new MediaRecorder(stream, mimeType ? { mimeType } : {});
    this._mr.ondataavailable = (e) => { if (e.data.size > 0) this._chunks.push(e.data); };
    this._mr.onstop = () => {
      const type = this._mr.mimeType || "video/webm";
      const blob = new Blob(this._chunks, { type });
      const url = URL.createObjectURL(blob);
      const ts = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
      const ext = type.includes("mp4") ? "mp4" : "webm";
      Object.assign(document.createElement("a"), { href: url, download: `chirotone-${ts}.${ext}` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      onStop?.();
    };
    this._mr.start(1000); // collect in 1-second chunks
    this.active = true;
  }

  /** Call every render frame while recording. noCamera mirrors the CSS class on #stage. */
  drawFrame(video, overlayCanvas, noCamera) {
    if (!this.active) return;
    const { canvas, ctx } = this;
    if (canvas.width !== overlayCanvas.width || canvas.height !== overlayCanvas.height) {
      canvas.width = overlayCanvas.width;
      canvas.height = overlayCanvas.height;
    }
    ctx.fillStyle = "#0c0a09";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!noCamera && video.readyState >= 2) {
      ctx.save();
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
      ctx.filter = "brightness(0.6) saturate(0.7)";
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      ctx.restore();
    }
    // overlay canvas pixels are already DPR-scaled; draw at natural size
    ctx.drawImage(overlayCanvas, 0, 0);
  }

  stop() {
    if (this._mr?.state !== "inactive") this._mr?.stop();
    this.active = false;
  }
}
