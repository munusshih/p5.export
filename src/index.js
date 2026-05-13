/**
 * p5.export — a p5.js add-on for one-line exports to PNG, JPG, WebP, GIF,
 * MP4, WebM, SVG, and PDF, plus an optional floating GUI.
 *
 * p5.export does NOT ship its own p5. The page must load p5 (1.x or 2.x)
 * before this script — we auto-register against whatever `window.p5` is
 * present (using `registerAddon` on p5 2.0, `registerMethod` on p5 1.x).
 *
 * Usage (browser, drop-in):
 *   <script src="https://cdn.jsdelivr.net/npm/p5@2/lib/p5.js"></script>
 *   <script src="p5.export.min.js"></script>
 *
 * Usage (ES modules):
 *   import 'p5';            // or whatever brings p5 onto window
 *   import 'p5.export';     // auto-registers on window.p5
 *   // or, to register manually against a specific p5 constructor:
 *   import { register } from 'p5.export';
 *   register(p5);
 */

import { attachImageExports } from './exporters/image.js';
import { attachSVGExport } from './exporters/svg.js';
import { attachPDFExport } from './exporters/pdf.js';
import { attachGIFRecorder } from './exporters/gif.js';
import { attachVideoRecorder } from './exporters/video.js';
import { attachGeometryExports } from './exporters/geometry.js';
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
  attachGeometryExports(p5, fn);
  attachGUI(p5, fn, lifecycles);

  // p5 2.0 stopped attaching `random` / `randomSeed` / `noise` / `noiseSeed`
  // to `p5.Graphics.prototype` (they're only on `p5.prototype` now), but
  // many in-the-wild sketches still call `pg.random(width)` /
  // `pg.randomSeed(seed)` from p5 1.x. Bridge those by delegating to the
  // global p5 instance — calling pg.random uses the GLOBAL seed, which is
  // good enough for most sketches and avoids "X is not a function" errors
  // that would otherwise mask everything else.
  patchGraphicsRandom(p5);

  // Surface a tiny utility users sometimes want.
  fn.downloadBlob = function (blob, filename) {
    return downloadBlob(blob, filename);
  };
}

function patchGraphicsRandom(p5) {
  const G = p5 && p5.Graphics;
  if (!G || !G.prototype) return;
  if (G.prototype.__p5ExportGraphicsRandomPatched) return;
  const proto = p5.prototype;
  for (const name of ['random', 'randomSeed', 'noise', 'noiseSeed', 'randomGaussian']) {
    if (typeof G.prototype[name] === 'function') continue;
    if (typeof proto[name] !== 'function') continue;
    G.prototype[name] = function (...args) {
      const inst = (typeof window !== 'undefined' && window.p5 && window.p5.instance) || this;
      return proto[name].apply(inst, args);
    };
  }
  G.prototype.__p5ExportGraphicsRandomPatched = true;
}

/**
 * Best-effort install against p5 1.x — registerAddon doesn't exist there,
 * so we attach methods directly to `p5.prototype` and translate our
 * `lifecycles` object into p5 1.x's `registerMethod('pre' | 'post' | …)`.
 * Coverage is partial:
 *   • image / video / GIF / PDF / GUI exports — work.
 *   • SVG vector replay — works (the Proxy is installed when createCanvas
 *     runs, which we wrap on the prototype).
 *   • p5.pattern integration — works (hooks installed in our beforeSetup).
 *
 * If you hit a feature that doesn't behave, upgrade to p5 2.0 — that's the
 * primary supported version.
 */
function registerP5OneX(p5Ctor) {
  if (!p5Ctor || !p5Ctor.prototype) return false;
  if (p5Ctor.prototype.__p5ExportInstalled) return true;
  p5Ctor.prototype.__p5ExportInstalled = true;
  // Translate the p5 2.0 lifecycles dict into p5 1.x registerMethod calls.
  const lifecycles = {};
  p5ExportAddon(p5Ctor, p5Ctor.prototype, lifecycles);
  const reg = (event, fn) =>
    typeof fn === 'function' && typeof p5Ctor.prototype.registerMethod === 'function' &&
    p5Ctor.prototype.registerMethod(event, fn);
  reg('beforeSetup', lifecycles.presetup);
  reg('afterSetup',  lifecycles.postsetup);
  reg('pre',         lifecycles.predraw);
  reg('post',        lifecycles.postdraw);
  console.info('[p5.export] Registered against p5 1.x — vector SVG, image, GIF, video, PDF exports available. Use p5 2.0 for full feature parity.');
  return true;
}

/**
 * Register the addon against a given p5 constructor. Called automatically
 * for the global p5 when this module loads in a browser, but exposed for
 * users who instantiate p5 themselves.
 */
export function register(p5Ctor) {
  if (!p5Ctor) throw new Error('[p5.export] register() called with no p5 constructor');
  if (typeof p5Ctor.registerAddon === 'function') {
    p5Ctor.registerAddon(p5ExportAddon);
    return;
  }
  if (!registerP5OneX(p5Ctor)) {
    throw new Error('[p5.export] Could not register — no registerAddon and no prototype.registerMethod.');
  }
}

/**
 * Auto-register against window.p5 when used as a <script> include.
 *
 * Two timing realities to handle:
 *   1. Our <script> can run BEFORE the user's p5 CDN <script> — common when
 *      the user injects us at the start of <head>. window.p5 isn't defined
 *      yet, so a one-shot check would miss.
 *   2. Our <script> runs AFTER p5 — window.p5 is already populated.
 *
 * Solution: do an immediate check, plus listen for `p5Ready` (fired by
 * p5 2.0 just before global instantiation), plus a brief setInterval
 * fallback covering the gap between window.p5 being defined and the
 * `load` event when p5 instantiates. In every case we noop after the
 * first successful registration.
 */
function tryAutoRegister() {
  if (typeof window === 'undefined' || !window.p5) return false;
  // Idempotency: registerP5OneX sets a flag on the prototype.
  if (window.p5.prototype && window.p5.prototype.__p5ExportInstalled) return true;
  // For 2.0 we tag the constructor since multiple addons may register.
  if (window.p5.__p5ExportAutoRegistered) return true;
  if (typeof window.p5.registerAddon === 'function') {
    window.p5.registerAddon(p5ExportAddon);
    window.p5.__p5ExportAutoRegistered = true;
    return true;
  }
  return registerP5OneX(window.p5);
}

if (typeof window !== 'undefined') {
  if (!tryAutoRegister()) {
    // p5 not on window yet — poll briefly to catch its definition. Most
    // browsers complete the next <script> tag within ~50ms; we poll for
    // 5s and stop on first success.
    const id = setInterval(() => {
      if (tryAutoRegister()) clearInterval(id);
    }, 10);
    setTimeout(() => clearInterval(id), 5000);
    // p5 2.0 dispatches `p5Ready` just before instantiation; catch the
    // last possible moment to be on the prototype.
    window.addEventListener('p5Ready', tryAutoRegister, { once: true });
  }
}

export default p5ExportAddon;
