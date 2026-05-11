import { GIFEncoder, quantize, applyPalette } from 'gifenc';
import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4Target } from 'mp4-muxer';
import { Muxer as WebMMuxer, ArrayBufferTarget as WebMTarget } from 'webm-muxer';

// -----------------------------------------------------------------------------
// GIF
// -----------------------------------------------------------------------------

/**
 * Encode a VideoBuffer to a GIF Blob via gifenc. Runs on the main thread but
 * yields every few frames so the page stays responsive.
 *
 * @param {import('./buffer.js').VideoBuffer} buffer
 * @param {object} [opts]
 * @param {number} [opts.maxColors=256]
 * @param {(progress: number) => void} [opts.onProgress]
 */
export async function encodeGIF(buffer, opts = {}) {
  if (!buffer.frames.length) throw new Error('[p5.export] encodeGIF: no frames to encode');
  const gif = GIFEncoder();
  const delay = Math.round(1000 / buffer.fps);
  const maxColors = opts.maxColors ?? 256;
  const total = buffer.frames.length;

  for (let i = 0; i < total; i++) {
    const data = buffer.frames[i];
    const palette = quantize(data, maxColors);
    const index = applyPalette(data, palette);
    gif.writeFrame(index, buffer.width, buffer.height, { palette, delay });
    if (opts.onProgress) opts.onProgress((i + 1) / total);
    // Yield ~every 16 frames. Earlier we yielded every 4 frames which paid
    // a microtask round-trip 4× more often than needed. The encoder runs
    // on the main thread so the yields ARE needed for UI responsiveness,
    // just not on every handful of frames.
    if ((i & 15) === 15) await new Promise((r) => setTimeout(r, 0));
  }
  gif.finish();
  return new Blob([gif.bytes()], { type: 'image/gif' });
}

// -----------------------------------------------------------------------------
// Video — WebCodecs path (fast, frame-by-frame) with MediaRecorder fallback
// -----------------------------------------------------------------------------

/**
 * True if the browser exposes the WebCodecs `VideoEncoder` and `VideoFrame`.
 * When it does, we encode each frame directly with hardware accel (usually
 * 5–20× faster than real-time MediaRecorder capture). When it doesn't, we
 * fall back to the legacy MediaRecorder path.
 */
function hasWebCodecs() {
  return typeof window !== 'undefined'
      && typeof window.VideoEncoder === 'function'
      && typeof window.VideoFrame === 'function';
}

/**
 * Candidate codec strings, ranked by "most compatible first". We probe each
 * with `VideoEncoder.isConfigSupported` and pick the first the browser
 * accepts at the given width/height/fps.
 */
const WEB_CODEC_CANDIDATES = {
  mp4: [
    'avc1.640028', // H.264 High @ 4.0   — most modern devices
    'avc1.4d0028', // H.264 Main @ 4.0
    'avc1.42001f', // H.264 Baseline 3.1 — broadest compat
    'av01.0.04M.08' // AV1 fallback
  ],
  webm: [
    'vp09.00.10.08', // VP9 Profile 0
    'vp8',
    'av01.0.04M.08'
  ]
};

const MP4_CODEC_MAP = { avc1: 'avc', av01: 'av1', hvc1: 'hevc', hev1: 'hevc' };
const WEBM_CODEC_MAP = { vp09: 'V_VP9', vp9: 'V_VP9', vp8: 'V_VP8', av01: 'V_AV1' };

function muxerCodec(format, codecString) {
  const prefix = codecString.split('.')[0].toLowerCase();
  return (format === 'mp4' ? MP4_CODEC_MAP : WEBM_CODEC_MAP)[prefix] || (format === 'mp4' ? 'avc' : 'V_VP9');
}

async function pickWebCodec(format, { width, height, fps, bitrate }) {
  // Probe with the same hint we'd pass to configure(): prefer-hardware.
  // Retry without the hint before giving up — some Chromium builds reject
  // 'prefer-hardware' for codecs that only have a software path even though
  // the codec itself is supported. (We don't include latencyMode in the
  // probe; setting it on configure() has caused "Encoder creation error"
  // on some Apple Silicon builds, so it's now omitted.)
  for (const codec of WEB_CODEC_CANDIDATES[format] || []) {
    for (const hint of [{ hardwareAcceleration: 'prefer-hardware' }, {}]) {
      try {
        const r = await VideoEncoder.isConfigSupported({
          codec, width, height, bitrate, framerate: fps, ...hint
        });
        if (r && r.supported) return codec;
      } catch (_) { /* keep probing */ }
    }
  }
  return null;
}

async function encodeVideoWebCodecs(buffer, opts) {
  const format = opts.format === 'mp4' ? 'mp4' : 'webm';
  const width = buffer.width;
  const height = buffer.height;
  const fps = buffer.fps;
  // Sensible default: ~0.2 bits/pixel/sec. Capped so very-large frames don't
  // request an absurd bitrate the encoder will reject.
  const bitrate = opts.bitsPerSecond
    ?? Math.min(40_000_000, Math.max(1_500_000, Math.round(width * height * fps * 0.2)));

  const codecString = await pickWebCodec(format, { width, height, fps, bitrate });
  if (!codecString) {
    throw new Error(`[p5.export] WebCodecs: no supported ${format.toUpperCase()} codec for ${width}×${height} @ ${fps}fps`);
  }

  const target = format === 'mp4' ? new Mp4Target() : new WebMTarget();
  const muxerCodecId = muxerCodec(format, codecString);
  const muxer = format === 'mp4'
    ? new Mp4Muxer({
        target,
        video: { codec: muxerCodecId, width, height, frameRate: fps },
        fastStart: 'in-memory'
      })
    : new WebMMuxer({
        target,
        video: { codec: muxerCodecId, width, height, frameRate: fps }
      });

  let firstError = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => { firstError = firstError || e; }
  });

  // Build a list of configs to try, from "ideal" to "last resort". configure()
  // itself is synchronous, but the encoder's actual creation is async — its
  // error fires via the `error` callback. So we configure, encode the first
  // frame, and if `firstError` was set we retry with the next config.
  const baseConfig = { codec: codecString, width, height, bitrate, framerate: fps };
  if (codecString.startsWith('avc1')) baseConfig.avc = { format: 'avc' };
  const configAttempts = [
    { ...baseConfig, hardwareAcceleration: 'prefer-hardware' },
    { ...baseConfig } // no hint at all
  ];

  let chosenConfig = null;
  for (const attempt of configAttempts) {
    try {
      encoder.configure(attempt);
      chosenConfig = attempt;
      break;
    } catch (_) { /* try next */ }
  }
  if (!chosenConfig) {
    throw new Error(`[p5.export] could not configure VideoEncoder for ${codecString}`);
  }

  const usPerFrame = 1_000_000 / fps;
  const total = buffer.frames.length;
  // Force a keyframe every ~2s so seeking remains snappy.
  const keyEvery = Math.max(1, Math.round(fps * 2));

  // The encoder is async — encode() queues frames and processes them on a
  // background thread. We push frames as fast as we can; backpressure is
  // managed via `encodeQueueSize` (only wait when the queue is actually
  // backed up). We also yield occasionally so progress callbacks get a
  // chance to repaint the GUI, but rarely enough that the encoder stays
  // saturated.
  const MAX_QUEUED = 16;
  for (let i = 0; i < total; i++) {
    if (firstError) throw firstError;
    while (encoder.encodeQueueSize > MAX_QUEUED) {
      await new Promise((r) => setTimeout(r, 0));
      if (firstError) throw firstError;
    }
    const frame = new VideoFrame(buffer.frames[i], {
      format: 'RGBA',
      codedWidth: width,
      codedHeight: height,
      timestamp: Math.round(i * usPerFrame),
      duration: Math.round(usPerFrame)
    });
    encoder.encode(frame, { keyFrame: i % keyEvery === 0 });
    frame.close();

    if (opts.onProgress) opts.onProgress((i + 1) / total);
    // Yield about every 32 frames so the progress callback repaints,
    // without paying for a microtask round-trip every iteration.
    if ((i & 31) === 31) await new Promise((r) => setTimeout(r, 0));
  }

  await encoder.flush();
  if (firstError) throw firstError;
  muxer.finalize();

  const blob = new Blob([target.buffer], {
    type: format === 'mp4' ? 'video/mp4' : 'video/webm'
  });
  blob.__ext = format;
  return blob;
}

// -----------------------------------------------------------------------------
// MediaRecorder fallback — same approach as before, used only when WebCodecs
// isn't available (older Safari, very old Chromium, etc.).
// -----------------------------------------------------------------------------

const MR_MIME = {
  webm: ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'],
  mp4:  ['video/mp4;codecs=avc1', 'video/mp4;codecs=h264', 'video/mp4']
};

function pickMrMime(format) {
  const order = format === 'mp4'
    ? [...MR_MIME.mp4, ...MR_MIME.webm]
    : [...MR_MIME.webm, ...MR_MIME.mp4];
  for (const m of order) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) {
      return { mime: m, ext: m.startsWith('video/mp4') ? 'mp4' : 'webm' };
    }
  }
  return null;
}

function encodeVideoMediaRecorder(buffer, opts) {
  return new Promise((resolve, reject) => {
    const requested = opts.format || 'webm';
    const picked = pickMrMime(requested);
    if (!picked) return reject(new Error('[p5.export] MediaRecorder fallback: no supported mime'));
    if (requested === 'mp4' && picked.ext !== 'mp4') {
      console.warn('[p5.export] MP4 unsupported here — falling back to WebM.');
    }

    const tmp = document.createElement('canvas');
    tmp.width = buffer.width;
    tmp.height = buffer.height;
    const ctx = tmp.getContext('2d');

    const stream = tmp.captureStream(buffer.fps);
    const recOpts = { mimeType: picked.mime };
    if (opts.bitsPerSecond) recOpts.videoBitsPerSecond = opts.bitsPerSecond;
    const recorder = new MediaRecorder(stream, recOpts);
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.onerror = (e) => reject(e.error || new Error('MediaRecorder error'));
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(chunks, { type: picked.mime });
      blob.__ext = picked.ext;
      resolve(blob);
    };

    ctx.putImageData(new ImageData(buffer.frames[0], buffer.width, buffer.height), 0, 0);
    recorder.start();

    const interval = 1000 / buffer.fps;
    let i = 1;
    const tick = () => {
      if (i >= buffer.frames.length) {
        setTimeout(() => recorder.stop(), 100);
        return;
      }
      ctx.putImageData(new ImageData(buffer.frames[i], buffer.width, buffer.height), 0, 0);
      if (opts.onProgress) opts.onProgress((i + 1) / buffer.frames.length);
      i++;
      setTimeout(tick, interval);
    };
    setTimeout(tick, interval);
  });
}

/**
 * Encode a VideoBuffer to WebM or MP4. Prefers the WebCodecs path (frame-
 * by-frame, much faster than real-time); falls back to MediaRecorder when
 * the browser doesn't expose WebCodecs.
 *
 * @param {import('./buffer.js').VideoBuffer} buffer
 * @param {object} [opts]
 * @param {'webm'|'mp4'} [opts.format='webm']
 * @param {number} [opts.bitsPerSecond]
 * @param {(progress: number) => void} [opts.onProgress]
 */
export async function encodeVideo(buffer, opts = {}) {
  if (!buffer.frames.length) throw new Error('[p5.export] encodeVideo: no frames to encode');
  if (hasWebCodecs()) {
    const t0 = performance.now();
    try {
      const blob = await encodeVideoWebCodecs(buffer, opts);
      const ms = (performance.now() - t0) | 0;
      // Loud-enough log so users notice when WebCodecs IS working — useful
      // for confirming the fast path on their hardware.
      // eslint-disable-next-line no-console
      console.info(`[p5.export] WebCodecs encoded ${buffer.frames.length} frames in ${ms}ms (${(buffer.frames.length / (ms / 1000) | 0)} fps).`);
      return blob;
    } catch (err) {
      console.warn(
        '[p5.export] WebCodecs encode failed; falling back to MediaRecorder (real-time, much slower). ' +
        'Cause:', err
      );
    }
  } else {
    console.info('[p5.export] WebCodecs not available in this browser; using MediaRecorder (real-time).');
  }
  return encodeVideoMediaRecorder(buffer, opts);
}
