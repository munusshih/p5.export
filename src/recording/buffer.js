/**
 * VideoBuffer — captures raw RGBA frames from the sketch canvas so the GUI
 * can offer "record once, export to multiple formats" instead of locking
 * the user into picking the codec up front.
 *
 * Memory cost is real: each frame is `width × height × 4` bytes. A 5-second
 * recording at 800×500 / 30 fps takes ~240 MB. The default `maxFrames` cap
 * keeps things from running away; the GUI exposes duration/fps so users
 * can stay within their machine's limits.
 */
export class VideoBuffer {
  /**
   * @param {object} opts
   * @param {HTMLCanvasElement} opts.canvas
   * @param {number} [opts.fps=30]
   * @param {number} [opts.duration]   seconds; auto-stops when reached
   * @param {number} [opts.maxFrames=900]   safety cap (default ≈ 30 s @ 30 fps)
   */
  constructor({ canvas, fps = 30, duration, maxFrames = 900 }) {
    this.canvas = canvas;
    this.fps = fps;
    this.duration = duration;
    this.maxFrames = maxFrames;
    this.width = canvas.width;
    this.height = canvas.height;
    this.frames = [];
    this.recording = false;
    this.startTime = 0;
    this._nextFrameAt = 0;
  }

  start() {
    this.frames = [];
    this.recording = true;
    this.startTime = performance.now();
    this._nextFrameAt = this.startTime;
  }

  /**
   * Pull one frame off the canvas if enough time has elapsed. Called every
   * `postdraw` via a lifecycle hook in video.js.
   */
  tick() {
    if (!this.recording) return;
    const now = performance.now();
    if (now < this._nextFrameAt) return;
    if (this.frames.length >= this.maxFrames) {
      this.stop();
      return;
    }

    let data;
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    if (ctx && typeof ctx.getImageData === 'function') {
      data = ctx.getImageData(0, 0, this.width, this.height).data;
    } else {
      // WebGL fallback: blit through a 2d canvas to read pixels.
      const tmp = document.createElement('canvas');
      tmp.width = this.width;
      tmp.height = this.height;
      const tctx = tmp.getContext('2d');
      tctx.drawImage(this.canvas, 0, 0);
      data = tctx.getImageData(0, 0, this.width, this.height).data;
    }
    this.frames.push(new Uint8ClampedArray(data));
    this._nextFrameAt += 1000 / this.fps;

    if (this.duration && (now - this.startTime) >= this.duration * 1000) {
      this.stop();
    }
  }

  stop() {
    this.recording = false;
  }

  clear() {
    this.frames = [];
  }

  get framesRecorded() {
    return this.frames.length;
  }

  /** Duration in seconds of what's been captured so far. */
  get capturedSeconds() {
    return this.frames.length / this.fps;
  }
}
