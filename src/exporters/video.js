import { downloadBlob, defaultFilename, ensureExt } from '../utils/download.js';
import { getCanvas } from '../utils/canvas.js';
import { VideoBuffer } from '../recording/buffer.js';
import { encodeGIF, encodeVideo } from '../recording/encoders.js';
import { encodeAnimatedWebP } from '../recording/webp.js';

const CANDIDATES = {
  webm: ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'],
  mp4:  ['video/mp4;codecs=avc1', 'video/mp4;codecs=h264', 'video/mp4']
};

/**
 * Pick the best MediaRecorder mime type for the requested container.
 * Falls back to WebM if MP4 isn't supported (Chromium on Linux/Windows, etc.).
 *
 * @param {'webm'|'mp4'} preferred
 * @returns {{mime: string, ext: 'webm'|'mp4'} | null}
 */
function pickMime(preferred) {
  const order = preferred === 'mp4'
    ? [...CANDIDATES.mp4, ...CANDIDATES.webm]
    : [...CANDIDATES.webm, ...CANDIDATES.mp4];
  for (const mime of order) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) {
      return { mime, ext: mime.startsWith('video/mp4') ? 'mp4' : 'webm' };
    }
  }
  return null;
}

class VideoRecorder {
  /**
   * @param {object} opts
   * @param {HTMLCanvasElement} opts.canvas
   * @param {'webm'|'mp4'} [opts.format='webm']
   * @param {number} [opts.fps=60]
   * @param {number} [opts.bitsPerSecond]
   * @param {number} [opts.duration]   seconds; auto-stop when reached
   * @param {string} [opts.filename]
   */
  constructor(opts) {
    const picked = pickMime(opts.format || 'webm');
    if (!picked) throw new Error('[p5.export] no supported MediaRecorder mime type found');

    this.ext = picked.ext;
    if (opts.format === 'mp4' && this.ext !== 'mp4') {
      console.warn('[p5.export] MP4 not supported by this browser — falling back to WebM');
    }

    this.stream = opts.canvas.captureStream(opts.fps || 60);
    const recOpts = { mimeType: picked.mime };
    if (opts.bitsPerSecond) recOpts.videoBitsPerSecond = opts.bitsPerSecond;
    this.recorder = new MediaRecorder(this.stream, recOpts);

    this.chunks = [];
    this.recorder.ondataavailable = (e) => {
      if (e.data && e.data.size) this.chunks.push(e.data);
    };

    this.filename = opts.filename;
    this.duration = opts.duration;
    this._mime = picked.mime;
    this._stopPromise = null;
  }

  start() {
    this.recorder.start();
    if (this.duration) {
      setTimeout(() => this.stop(), this.duration * 1000);
    }
  }

  /** Stop the recorder and resolve with a downloaded Blob. */
  stop() {
    if (this._stopPromise) return this._stopPromise;
    this._stopPromise = new Promise((resolve) => {
      this.recorder.onstop = () => {
        const blob = new Blob(this.chunks, { type: this._mime });
        const name = this.filename
          ? ensureExt(this.filename, this.ext)
          : defaultFilename(this.ext);
        downloadBlob(blob, name);
        // Stop tracks so the canvas isn't held captive.
        this.stream.getTracks().forEach((t) => t.stop());
        resolve(blob);
      };
      if (this.recorder.state !== 'inactive') this.recorder.stop();
    });
    return this._stopPromise;
  }

  get state() {
    return this.recorder.state; // 'inactive' | 'recording' | 'paused'
  }
}

export function attachVideoRecorder(p5, fn, lifecycles) {
  /**
   * Start a video recording via MediaRecorder. Returns the recorder so the
   * caller can `stop()` manually or query `state`.
   *
   * @param {object} [opts]
   * @param {'webm'|'mp4'} [opts.format='webm']
   * @param {number} [opts.fps=60]
   * @param {number} [opts.bitsPerSecond]
   * @param {number} [opts.duration]
   * @param {string} [opts.filename]
   */
  fn.recordVideo = function (opts = {}) {
    const canvas = getCanvas(this);
    if (!canvas) throw new Error('[p5.export] recordVideo: no canvas found');
    if (this._p5ExportVideo && this._p5ExportVideo.state === 'recording') {
      throw new Error('[p5.export] a video recording is already in progress');
    }
    const rec = new VideoRecorder({ canvas, ...opts });
    rec.start();
    this._p5ExportVideo = rec;
    return rec;
  };

  /** Convenience aliases. */
  fn.recordWebM = function (opts = {}) { return fn.recordVideo.call(this, { ...opts, format: 'webm' }); };
  fn.recordMP4  = function (opts = {}) { return fn.recordVideo.call(this, { ...opts, format: 'mp4'  }); };

  /** Stop the active video recording and download the result. */
  fn.stopVideo = function () {
    const rec = this._p5ExportVideo;
    if (!rec) return null;
    this._p5ExportVideo = null;
    return rec.stop();
  };

  // -------------------------------------------------------------------------
  // Buffered recording — "record once, export to whatever format later".
  // The GUI's Video tab is built on this. Frames are captured into a raw
  // RGBA buffer; encodeVideoBuffer() turns the buffer into GIF/WebM/MP4
  // on demand.
  // -------------------------------------------------------------------------

  /**
   * Create + start a video buffer that captures one frame per draw at the
   * target fps. Auto-stops when `duration` (seconds) is reached.
   *
   * When `opts.scale` is set (1..4), the sketch's pixelDensity is bumped
   * for the duration of the recording — frames are CAPTURED at the higher
   * resolution rather than upscaled afterward. The original density is
   * restored when the buffer stops (manually or via the duration cap).
   *
   * @param {object} [opts]
   * @param {number} [opts.fps=30]
   * @param {number} [opts.duration]
   * @param {number} [opts.maxFrames]
   * @param {number} [opts.scale]   pixelDensity to render the recording at
   * @returns {VideoBuffer}
   */
  fn.createVideoBuffer = function (opts = {}) {
    const canvas = getCanvas(this);
    if (!canvas) throw new Error('[p5.export] createVideoBuffer: no canvas found');
    if (this._p5ExportBuffer && this._p5ExportBuffer.recording) {
      throw new Error('[p5.export] a video buffer is already recording');
    }

    // Bump pixelDensity BEFORE constructing the buffer so it reads the
    // resized canvas's width/height for its frame allocations.
    const p = this;
    const scale = opts.scale;
    const origPD = typeof p.pixelDensity === 'function' ? p.pixelDensity() : 1;
    const needsScale = scale && scale > 0 && scale !== origPD;
    if (needsScale) {
      p.pixelDensity(scale);
      if (typeof p.redraw === 'function') p.redraw();
    }

    const buf = new VideoBuffer({ canvas, ...opts });

    // Wrap stop() so pixelDensity is restored whichever way the recording
    // ends — manual stop, auto-stop on duration, or hitting maxFrames.
    const origStop = buf.stop.bind(buf);
    let restored = !needsScale;
    buf.stop = function () {
      origStop();
      if (!restored) {
        restored = true;
        p.pixelDensity(origPD);
        if (typeof p.redraw === 'function') p.redraw();
      }
    };

    buf.start();
    this._p5ExportBuffer = buf;
    return buf;
  };

  /** Stop the active video buffer (if any). Returns it for inspection. */
  fn.stopVideoBuffer = function () {
    const buf = this._p5ExportBuffer;
    if (buf) buf.stop();
    return buf || null;
  };

  /**
   * Encode a recorded VideoBuffer to the requested format and trigger a
   * download. Re-callable: the same buffer can be exported to GIF, then
   * WebM, then MP4 without re-recording.
   *
   * @param {VideoBuffer} buffer
   * @param {object} [opts]
   * @param {'gif'|'webm'|'mp4'} [opts.format='webm']
   * @param {string} [opts.filename]
   * @param {number} [opts.maxColors]   GIF only
   * @param {number} [opts.bitsPerSecond]   video only
   * @param {(progress: number) => void} [opts.onProgress]
   */
  fn.exportVideoBuffer = async function (buffer, opts = {}) {
    if (!buffer || !buffer.frames.length) {
      throw new Error('[p5.export] exportVideoBuffer: buffer has no frames');
    }
    const format = (opts.format || 'webm').toLowerCase();
    let blob;
    let ext;
    if (format === 'gif') {
      blob = await encodeGIF(buffer, opts);
      ext = 'gif';
    } else if (format === 'webp') {
      blob = await encodeAnimatedWebP(buffer, opts);
      ext = 'webp';
    } else if (format === 'webm' || format === 'mp4') {
      blob = await encodeVideo(buffer, { ...opts, format });
      ext = blob.__ext || (format === 'mp4' ? 'mp4' : 'webm');
    } else {
      throw new Error(`[p5.export] unsupported video format: ${format}`);
    }
    const name = opts.filename ? ensureExt(opts.filename, ext) : defaultFilename(ext);
    downloadBlob(blob, name);
    return blob;
  };

  // Tick the active buffer once per draw frame. Compose with any prior hook.
  if (lifecycles && typeof lifecycles === 'object') {
    const prev = lifecycles.postdraw;
    lifecycles.postdraw = function () {
      if (typeof prev === 'function') prev.call(this);
      const buf = this._p5ExportBuffer;
      if (buf && buf.recording) buf.tick();
    };
  }
}
