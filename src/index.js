/**
 * p5.export — a p5.js 2.0 addon for one-line exports to PNG, JPG, WebP, GIF,
 * MP4, WebM, SVG, and PDF, plus an optional floating GUI.
 *
 * Usage (browser, drop-in):
 *   <script src="p5.js"></script>
 *   <script src="p5.export.umd.cjs"></script>
 *
 * Usage (ES modules):
 *   import 'p5.export';
 *   // or, to register manually:
 *   import { register } from 'p5.export';
 *   register(p5);
 */

import { attachImageExports } from './exporters/image.js';
import { attachSVGExport } from './exporters/svg.js';
import { attachPDFExport } from './exporters/pdf.js';
import { attachGIFRecorder } from './exporters/gif.js';
import { attachVideoRecorder } from './exporters/video.js';
import { attachGUI } from './gui.js';
import { downloadBlob } from './utils/download.js';

/**
 * The addon function passed to p5.registerAddon. Adds export methods to
 * the p5 prototype (`fn`).
 *
 * @param {typeof import('p5').default} p5
 * @param {Record<string, any>} fn   p5 prototype — methods added here appear on every sketch.
 * @param {Record<string, any>} lifecycles
 */
export function p5ExportAddon(p5, fn, lifecycles) {
  attachImageExports(p5, fn);
  attachSVGExport(p5, fn, lifecycles);
  attachPDFExport(p5, fn);
  attachGIFRecorder(p5, fn, lifecycles);
  attachVideoRecorder(p5, fn, lifecycles);
  attachGUI(p5, fn, lifecycles);

  // Surface a tiny utility users sometimes want.
  fn.downloadBlob = function (blob, filename) {
    return downloadBlob(blob, filename);
  };
}

/**
 * Register the addon against a given p5 constructor. Called automatically
 * for the global p5 when this module loads in a browser, but exposed for
 * users who instantiate p5 themselves.
 */
export function register(p5Ctor) {
  if (!p5Ctor) throw new Error('[p5.export] register() called with no p5 constructor');
  if (typeof p5Ctor.registerAddon !== 'function') {
    throw new Error('[p5.export] p5.registerAddon is not available — p5.js 2.0+ is required');
  }
  p5Ctor.registerAddon(p5ExportAddon);
}

// Auto-register against window.p5 when used as a <script> include.
if (typeof window !== 'undefined' && window.p5 && typeof window.p5.registerAddon === 'function') {
  window.p5.registerAddon(p5ExportAddon);
}

export default p5ExportAddon;
