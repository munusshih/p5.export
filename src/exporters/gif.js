import { GIFEncoder, quantize, applyPalette } from 'gifenc';
import { downloadBlob, defaultFilename, ensureExt } from '../utils/download.js';
import { getCanvas } from '../utils/canvas.js';

/**
 * GIF recorder. Captures one frame per p5 draw via the `postdraw` lifecycle.
 * gifenc runs synchronously per frame; for large/long recordings this can
 * slow the sketch, but it avoids the worker/blob plumbing that gif.js needs.
 */
class GIFRecorder {
  /**
   * @param {object} opts
   * @param {HTMLCanvasElement} opts.canvas
   * @param {number} [opts.fps=30]
   * @param {number} [opts.duration]   seconds; if set, recorder auto-stops
   * @param {number} [opts.maxColors=256]
   * @param {string} [opts.filename]
   * @param {(p:number)=>void} [opts.onProgress]   0..1 during finalize
   */
  constructor(opts) {
    this.canvas = opts.canvas;
    this.fps = opts.fps ?? 30;
    this.duration = opts.duration;
    this.maxColors = opts.maxColors ?? 256;
    this.filename = opts.filename;
    this.onProgress = opts.onProgress || (() => {});
    this.frames = [];
    this.startTime = 0;
    this.active = false;
    this.framesRecorded = 0;
  }

  start() {
    if (this.active) return;
    this.frames = [];
    this.framesRecorded = 0;
    this.startTime = performance.now();
    this.active = true;
    this._nextFrameAt = this.startTime;
  }

  /** Called every draw frame; decides whether to grab a frame based on target fps. */
  tick() {
    if (!this.active) return;
    const now = performance.now();
    if (now < this._nextFrameAt) return;

    const ctx = this.canvas.getContext('2d', { willReadFrequently: true })
      || this.canvas.getContext('webgl2')
      || this.canvas.getContext('webgl');

    let data;
    if (ctx && ctx.getImageData) {
      data = ctx.getImageData(0, 0, this.canvas.width, this.canvas.height).data;
    } else {
      // WebGL: read pixels into a temporary 2d canvas. Slow but correct.
      const tmp = document.createElement('canvas');
      tmp.width = this.canvas.width;
      tmp.height = this.canvas.height;
      tmp.getContext('2d').drawImage(this.canvas, 0, 0);
      data = tmp.getContext('2d').getImageData(0, 0, tmp.width, tmp.height).data;
    }

    this.frames.push({
      data: new Uint8ClampedArray(data),
      width: this.canvas.width,
      height: this.canvas.height
    });
    this.framesRecorded++;
    this._nextFrameAt += 1000 / this.fps;

    if (this.duration && (now - this.startTime) >= this.duration * 1000) {
      this.stop();
    }
  }

  /** Stop capture and encode. Returns a Promise<Blob>. */
  async stop() {
    if (!this.active) return null;
    this.active = false;
    const blob = await this._encode();
    const name = this.filename ? ensureExt(this.filename, 'gif') : defaultFilename('gif');
    downloadBlob(blob, name);
    return blob;
  }

  /** Encode without downloading — useful when the caller wants the Blob directly. */
  async encode() {
    this.active = false;
    return this._encode();
  }

  async _encode() {
    const gif = GIFEncoder();
    const delay = Math.round(1000 / this.fps);
    const total = this.frames.length;
    for (let i = 0; i < total; i++) {
      const f = this.frames[i];
      const palette = quantize(f.data, this.maxColors);
      const index = applyPalette(f.data, palette);
      gif.writeFrame(index, f.width, f.height, { palette, delay });
      this.onProgress((i + 1) / total);
      // Yield occasionally so the UI doesn't freeze on long recordings.
      if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
    }
    gif.finish();
    return new Blob([gif.bytes()], { type: 'image/gif' });
  }
}

export function attachGIFRecorder(p5, fn, lifecycles) {
  /**
   * Start a GIF recording. Returns the recorder so the caller can poll
   * `framesRecorded` or call `stop()` manually.
   *
   * @param {object} [opts]
   * @param {number} [opts.fps=30]
   * @param {number} [opts.duration]  seconds; auto-stops when reached
   * @param {number} [opts.maxColors=256]
   * @param {string} [opts.filename]
   * @param {(p:number)=>void} [opts.onProgress]
   */
  fn.recordGIF = function (opts = {}) {
    const canvas = getCanvas(this);
    if (!canvas) throw new Error('[p5.export] recordGIF: no canvas found');
    if (this._p5ExportGIF && this._p5ExportGIF.active) {
      throw new Error('[p5.export] a GIF recording is already in progress');
    }
    const rec = new GIFRecorder({ canvas, ...opts });
    rec.start();
    this._p5ExportGIF = rec;
    return rec;
  };

  /** Stop the active GIF recording and trigger download. */
  fn.stopGIF = function () {
    const rec = this._p5ExportGIF;
    if (!rec) return null;
    this._p5ExportGIF = null;
    return rec.stop();
  };

  // Hook into p5's draw lifecycle to capture frames. Compose with any
  // existing postdraw handler — we don't want to clobber another addon.
  if (lifecycles && typeof lifecycles === 'object') {
    const prev = lifecycles.postdraw;
    lifecycles.postdraw = function () {
      if (typeof prev === 'function') prev.call(this);
      if (this._p5ExportGIF && this._p5ExportGIF.active) this._p5ExportGIF.tick();
    };
  }
}
