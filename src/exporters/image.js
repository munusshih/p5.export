import { downloadBlob, defaultFilename, ensureExt } from '../utils/download.js';
import { getCanvas } from '../utils/canvas.js';
import { withPixelDensity, highResViaReplay } from '../utils/scale.js';

const MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp'
};

/**
 * Snapshot the current canvas to a Blob and return it. Does not trigger
 * a download.
 *
 * @param {any} p              p5 instance (or omit for global mode)
 * @param {'png'|'jpg'|'webp'} format
 * @param {number} [quality]   0..1, applied to jpg/webp only
 * @returns {Promise<Blob>}
 */
export function canvasToBlob(p, format, quality) {
  const canvas = getCanvas(p);
  if (!canvas) return Promise.reject(new Error('[p5.export] no canvas found'));
  const mime = MIME[format];
  if (!mime) return Promise.reject(new Error(`[p5.export] unknown image format: ${format}`));
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('[p5.export] toBlob returned null'))),
      mime,
      quality
    );
  });
}

/**
 * Capture a snapshot at a target scale. Decision tree:
 *
 *   scale unset / ≤ 1       → snapshot the live canvas (preserves trails)
 *   scale ≤ origPD          → snapshot the live canvas (already enough res)
 *   scale > origPD AND recorder available
 *                           → REPLAY recorded ops onto an offscreen at
 *                             scale × logical size (preserves trails AND
 *                             renders sharp at the target resolution)
 *   scale > origPD AND no recorder
 *                           → fallback: redraw via withPixelDensity (loses
 *                             trails, but at least gives true high-res
 *                             output for WebGL / pre-recorder sketches)
 */
async function snapshotAtScale(p, scale, format, quality) {
  if (!scale || scale <= 1) return canvasToBlob(p, format, quality);
  const origPD = typeof p.pixelDensity === 'function' ? p.pixelDensity() : 1;
  if (scale <= origPD) return canvasToBlob(p, format, quality);

  // Try the trail-preserving op-replay path first.
  const replayed = await highResViaReplay(p, scale, format, quality);
  if (replayed) return replayed;

  // Fallback: re-render at higher pixelDensity. Trails lost.
  return withPixelDensity(p, scale, () => canvasToBlob(p, format, quality));
}

export function attachImageExports(p5, fn) {
  /**
   * Save the current canvas as a PNG.
   * @param {string} [filename]
   * @param {{scale?: number}} [opts]   scale = pixelDensity to render at (1..4)
   */
  fn.savePNG = async function (filename, opts = {}) {
    const blob = await snapshotAtScale(this, opts.scale, 'png');
    downloadBlob(blob, filename ? ensureExt(filename, 'png') : defaultFilename('png'));
    return blob;
  };

  /**
   * Save the current canvas as a JPEG.
   * @param {string} [filename]
   * @param {{scale?: number, quality?: number}} [opts]   quality 0..1 (default 0.92)
   */
  fn.saveJPG = async function (filename, opts = {}) {
    const quality = opts.quality ?? 0.92;
    const blob = await snapshotAtScale(this, opts.scale, 'jpg', quality);
    downloadBlob(blob, filename ? ensureExt(filename, 'jpg') : defaultFilename('jpg'));
    return blob;
  };
  fn.saveJPEG = fn.saveJPG;

  /**
   * Save the current canvas as a WebP.
   * @param {string} [filename]
   * @param {{scale?: number, quality?: number}} [opts]
   */
  fn.saveWebP = async function (filename, opts = {}) {
    const quality = opts.quality ?? 0.92;
    const blob = await snapshotAtScale(this, opts.scale, 'webp', quality);
    downloadBlob(blob, filename ? ensureExt(filename, 'webp') : defaultFilename('webp'));
    return blob;
  };

  /**
   * Generic "save image" — picks the encoder from the format string.
   * @param {'png'|'jpg'|'webp'} format
   * @param {string} [filename]
   * @param {{scale?: number, quality?: number}} [opts]
   */
  fn.saveImage = async function (format, filename, opts = {}) {
    format = (format || 'png').toLowerCase();
    if (format === 'jpeg') format = 'jpg';
    const blob = await snapshotAtScale(this, opts.scale, format, opts.quality);
    downloadBlob(blob, filename ? ensureExt(filename, format) : defaultFilename(format));
    return blob;
  };
}
