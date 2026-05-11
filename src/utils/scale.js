import { getCanvas } from './canvas.js';

const RASTER_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp'
};

/**
 * High-res raster export that REPLAYS the recorded drawing-context op log
 * onto an offscreen canvas at the target resolution. Because we replay
 * historical ops — not a single fresh draw() — accumulated state is
 * preserved at any scale: trails, fading overlays, layered alpha all
 * survive. Returns `null` if no recorder is installed (e.g. WebGL sketch
 * or the recorder hasn't started yet), letting the caller fall back to
 * the pixelDensity-redraw path.
 *
 * We scale the `setTransform` matrices by `scale / origPD` during replay
 * so paths, text, and stroke widths render at the higher resolution
 * instead of being upsampled bitmaps.
 *
 * @param {*} p              p5 instance
 * @param {number} scale     target pixelDensity (must be > origPD to be useful)
 * @param {'png'|'jpg'|'jpeg'|'webp'} format
 * @param {number} [quality]
 * @returns {Promise<Blob | null>}
 */
export async function highResViaReplay(p, scale, format, quality) {
  const rec = p && p._p5ExportSVGRecorder;
  if (!rec || !rec.ops || rec.ops.length === 0) return null;
  const canvas = getCanvas(p);
  if (!canvas) return null;

  const origPD = typeof p.pixelDensity === 'function' ? p.pixelDensity() : 1;
  // Logical canvas size (what the user sees in CSS pixels).
  const logicalW = Math.max(1, Math.round(canvas.width / origPD));
  const logicalH = Math.max(1, Math.round(canvas.height / origPD));
  const targetW = logicalW * scale;
  const targetH = logicalH * scale;

  const off = document.createElement('canvas');
  off.width = targetW;
  off.height = targetH;
  const ctx = off.getContext('2d');
  if (!ctx) return null;

  // Recorded ops are in coordinate spaces shaped by p5's setTransform(pd,…)
  // each frame. Multiply those matrices by the ratio scale/origPD so the
  // same logical drawing lands at scale × the size on our larger canvas.
  const sf = scale / origPD;
  const ops = rec.ops;

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    try {
      if (op[0] === 0) {
        const name = op[1];
        if (name === 'setTransform') {
          const a = op[2];
          ctx.setTransform(a[0] * sf, a[1] * sf, a[2] * sf, a[3] * sf, a[4] * sf, a[5] * sf);
        } else {
          ctx[name](...op[2]);
        }
      } else {
        ctx[op[1]] = op[2];
      }
    } catch (_) {
      // Some ops (gradients, patterns, ImageBitmaps bound to the original
      // ctx) won't replay onto a fresh ctx. Skip rather than abort the
      // whole export — most sketches won't hit any of these.
    }
  }

  const mime = RASTER_MIME[format] || 'image/png';
  return new Promise((resolve, reject) => {
    off.toBlob(
      (b) => b ? resolve(b) : reject(new Error('[p5.export] toBlob returned null')),
      mime,
      quality
    );
  });
}

/**
 * Render the sketch at a different `pixelDensity` for the duration of an
 * async operation, then restore. This is the FALLBACK high-res path —
 * used when the op-replay path isn't available (no recorder, e.g. WebGL).
 * The sketch literally redraws into a 2×/3×/4× backing store, so paths,
 * text, and edges are rendered at the higher resolution.
 *
 * IMPORTANT: scales ≤ 1 are a NO-OP. We do not change pixelDensity, do not
 * call redraw(), and do not pause the loop — we just snapshot whatever the
 * canvas currently shows. This is what users want by default: a PNG that
 * looks like what's on the screen, including any accumulated state from
 * sketches that paint a semi-transparent overlay each frame to build up
 * trails. Resetting the pixel density would resize the backing store,
 * wipe those accumulated pixels, and replace them with a single fresh
 * frame — which is the bug you'd see as "missing background and traces".
 *
 * For upscales (scale > 1), the trade-off is real: the redraw resets the
 * canvas, so accumulated trails are lost. The user explicitly asked for
 * the higher-resolution render and accepts that.
 *
 * @template T
 * @param {*} p              p5 instance
 * @param {number} scale     1 | 2 | 3 | 4 — interpreted as the target pixelDensity
 * @param {() => (Promise<T> | T)} fn
 * @returns {Promise<T>}
 */
export async function withPixelDensity(p, scale, fn) {
  // 1× or unspecified: snapshot the canvas as-is. Preserves trails.
  if (!scale || scale <= 1) return fn();

  const origPD = typeof p.pixelDensity === 'function' ? p.pixelDensity() : 1;
  // Canvas is already at (or above) the requested density — no reason to
  // redraw and lose accumulated state.
  if (scale <= origPD) return fn();

  const wasLooping = typeof p.isLooping === 'function' ? p.isLooping() : true;
  if (wasLooping && typeof p.noLoop === 'function') p.noLoop();

  try {
    p.pixelDensity(scale);
    // p5.js 2.0's redraw() is async — await it so the canvas reflects the
    // higher-density render before we read pixels.
    if (typeof p.redraw === 'function') await p.redraw();
    await new Promise((r) => requestAnimationFrame(r));
    return await fn();
  } finally {
    p.pixelDensity(origPD);
    if (typeof p.redraw === 'function') await p.redraw();
    if (wasLooping && typeof p.loop === 'function') p.loop();
  }
}
