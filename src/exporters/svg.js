import C2S from 'canvas2svg';
import { downloadBlob, defaultFilename, ensureExt } from '../utils/download.js';
import { getCanvas } from '../utils/canvas.js';

/**
 * SVG export for p5.js 2.0.
 *
 * Strategy: from postsetup onward, we install a Proxy in front of the
 * renderer's `drawingContext`. Every Canvas2D call (`fillRect`, `ellipse`,
 * `setTransform`, …) and every property write (`fillStyle = …`) gets
 * forwarded to the real context AND appended to an op log. When the user
 * calls `saveSVG()` we replay that log into a fresh canvas2svg recorder.
 *
 * The big win: trail/fade sketches that rely on accumulated canvas pixels
 * (e.g., `fill(20, 20, 22, 30); rect(0,0,w,h)`) come out of the export
 * looking just like the on-screen result, because every recorded
 * semi-transparent rect and every recorded circle is replayed in order.
 *
 * Caveats:
 *   - P2D sketches only. WebGL falls back to raster-in-SVG.
 *   - The op log grows unbounded. Call `clearSVGRecording()` to reset.
 *   - CanvasGradient / CanvasPattern objects are tied to the real context
 *     and won't replay cleanly on canvas2svg — those frames just get
 *     skipped. Solid-color sketches are unaffected.
 */

// canvas2svg 1.0.16 predates several Canvas2D additions p5 2.0 relies on.
// Patch the missing/broken bits on first use.
let _c2sPatched = false;
function patchC2S() {
  if (_c2sPatched) return;
  _c2sPatched = true;

  C2S.prototype.setTransform = function (a, b, c, d, e, f) {
    // Each setTransform creates a fresh sibling <g> at the SVG root with
    // the new matrix as a transform attribute. NOT a nested <g> via
    // __closestGroupOrSvg — that ladders the tree unboundedly deep on long
    // sketches (one new nesting level per frame, plus more for any user-
    // applied translate/rotate/scale calls within each frame). At ~60
    // frames the tree gets deep enough that some renderers' SVG layout
    // composes the inherited transforms incorrectly OR fails to apply
    // fill-opacity through the chain, which manifests as missing trails.
    const group = this.__createElement('g');
    this.__root.appendChild(group);
    this.__currentElement = group;
    const isIdentity = a === 1 && b === 0 && c === 0 && d === 1 && e === 0 && f === 0;
    if (!isIdentity) {
      this.__currentElement.setAttribute('transform', `matrix(${a},${b},${c},${d},${e},${f})`);
    }
  };

  C2S.prototype.resetTransform = function () { this.setTransform(1, 0, 0, 1, 0, 0); };

  C2S.prototype.ellipse = function (x, y, rx, ry, rotation, startAngle, endAngle, ccw) {
    if (startAngle === endAngle) return;
    rotation = rotation || 0;
    const TAU = Math.PI * 2;
    startAngle = startAngle % TAU;
    endAngle = endAngle % TAU;
    if (startAngle === endAngle) {
      endAngle = ((endAngle + TAU) - 0.001 * (ccw ? -1 : 1)) % TAU;
    }
    const cosR = Math.cos(rotation), sinR = Math.sin(rotation);
    const toCanvas = (a) => {
      const lx = rx * Math.cos(a), ly = ry * Math.sin(a);
      return { x: x + lx * cosR - ly * sinR, y: y + lx * sinR + ly * cosR };
    };
    const start = toCanvas(startAngle);
    const end = toCanvas(endAngle);
    let diff = endAngle - startAngle;
    if (diff < 0) diff += TAU;
    const sweepFlag = ccw ? 0 : 1;
    const largeArcFlag = ccw ? (diff > Math.PI ? 0 : 1) : (diff > Math.PI ? 1 : 0);
    const rotDeg = rotation * 180 / Math.PI;

    this.lineTo(start.x, start.y);
    this.__addPathCommand(
      'A ' + rx + ' ' + ry + ' ' + rotDeg + ' ' + largeArcFlag + ' ' + sweepFlag + ' ' + end.x + ' ' + end.y
    );
    this.__currentPosition = { x: end.x, y: end.y };
  };

  if (typeof C2S.prototype.roundRect !== 'function') {
    C2S.prototype.roundRect = function (x, y, w, h, radii) {
      let tl, tr, br, bl;
      if (typeof radii === 'number') tl = tr = br = bl = radii;
      else if (Array.isArray(radii)) {
        if (radii.length === 1) tl = tr = br = bl = radii[0];
        else if (radii.length === 2) { tl = br = radii[0]; tr = bl = radii[1]; }
        else { [tl, tr, br, bl] = [radii[0], radii[1], radii[2], radii[3] ?? radii[1]]; }
      } else tl = tr = br = bl = 0;
      const max = Math.min(Math.abs(w), Math.abs(h)) / 2;
      tl = Math.min(tl, max); tr = Math.min(tr, max); br = Math.min(br, max); bl = Math.min(bl, max);
      this.moveTo(x + tl, y);
      this.lineTo(x + w - tr, y);
      this.ellipse(x + w - tr, y + tr, tr, tr, 0, -Math.PI / 2, 0);
      this.lineTo(x + w, y + h - br);
      this.ellipse(x + w - br, y + h - br, br, br, 0, 0, Math.PI / 2);
      this.lineTo(x + bl, y + h);
      this.ellipse(x + bl, y + h - bl, bl, bl, 0, Math.PI / 2, Math.PI);
      this.lineTo(x, y + tl);
      this.ellipse(x + tl, y + tl, tl, tl, 0, Math.PI, Math.PI * 1.5);
    };
  }

  delete C2S.prototype.globalCompositeOperation;

  // Defense in depth: canvas2svg only knows how to split alpha out of
  // `rgba(...)` strings. p5.js 2.0 stringifies semi-transparent colors as
  // 8-digit hex (#RRGGBBAA), which would otherwise land as `fill="#1414161E"`
  // and get rendered as fully opaque black by many viewers (Illustrator,
  // older browsers, anything pre-SVG2). My replay loop normalizes these,
  // but we also wrap canvas2svg's own style-apply method so any code path
  // that bypasses our loop still gets correct fill-opacity output.
  const origApply = C2S.prototype.__applyStyleToCurrentElement;
  const HEX8 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;
  const hexToRgba = (v) => {
    if (typeof v !== 'string') return v;
    const m = HEX8.exec(v);
    if (!m) return v;
    const a = Math.round((parseInt(m[4], 16) / 255) * 1000) / 1000;
    return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})`;
  };
  C2S.prototype.__applyStyleToCurrentElement = function (type) {
    const origFill = this.fillStyle;
    const origStroke = this.strokeStyle;
    if (typeof origFill === 'string')   this.fillStyle   = hexToRgba(origFill);
    if (typeof origStroke === 'string') this.strokeStyle = hexToRgba(origStroke);
    try {
      return origApply.call(this, type);
    } finally {
      // Restore the originals so the c2s caller's notion of the current
      // style isn't surprised by our temporary swap.
      this.fillStyle = origFill;
      this.strokeStyle = origStroke;
    }
  };
}

/**
 * Build a Proxy around the real context. Every method call and every
 * property write is forwarded AND logged. Reads pass through unchanged.
 *
 * Ops are stored as compact tuples `[kind, name, payload]`:
 *   kind 0 = method call (payload = args array)
 *   kind 1 = property set (payload = value)
 *
 * A sliding window of the last `maxFrames` frames is kept — older ops are
 * dropped at frame boundaries (tracked via the `predraw` lifecycle below).
 * This prevents the op log from growing unbounded on long sketches while
 * still preserving enough trail history to look right for fade sketches.
 * Tune via `fn.setSVGRecordingFrames(n)` or `window.p5ExportConfig.svgMaxFrames`.
 */
const DEFAULT_MAX_FRAMES = 60;

// Style properties whose latest value MUST be preserved across trim
// boundaries. Without this, sketches that set fillStyle once (and rely on
// p5's _setFill cache to skip subsequent sets) would have their only
// fillStyle SET op trimmed, leaving canvas2svg to fall back to default
// black on every trail rect. Same risk for strokeStyle, lineWidth, etc.
const PRESERVED_STYLE_PROPS = new Set([
  'fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin',
  'miterLimit', 'globalAlpha', 'font', 'textAlign', 'textBaseline',
  'shadowColor', 'shadowBlur', 'shadowOffsetX', 'shadowOffsetY'
]);

function makeRecorder(realCtx) {
  const ops = [];
  // frameStarts[i] is the index in `ops` where frame i begins.
  // We always keep the current frame's start as the last entry.
  const frameStarts = [0];
  const rec = {
    proxy: null,
    ops,
    maxFrames: DEFAULT_MAX_FRAMES,
    clear() {
      ops.length = 0;
      frameStarts.length = 1;
      frameStarts[0] = 0;
    },
    /**
     * Mark the boundary between two frames. Called from `predraw`. Trims
     * the oldest frame's ops if we've exceeded `maxFrames` — but before
     * each splice, captures the latest value of every preserved style
     * property in the dropped region and re-emits those at the start of
     * the kept region. That guarantees subsequent ops don't lose the
     * fillStyle/strokeStyle/etc. they implicitly depend on.
     */
    markFrameBoundary() {
      if (this.maxFrames === Infinity) {
        frameStarts.push(ops.length);
        return;
      }
      frameStarts.push(ops.length);
      // We allow up to maxFrames completed frames + 1 in-progress.
      while (frameStarts.length > this.maxFrames + 1) {
        const dropTo = frameStarts[1];
        if (dropTo > 0) {
          // Scan the about-to-be-dropped ops for the latest value of each
          // preserved style property — these define the canvas state that
          // the kept ops assume is "already in place".
          const lastValue = {};
          for (let i = 0; i < dropTo; i++) {
            const op = ops[i];
            if (op[0] === 1 && PRESERVED_STYLE_PROPS.has(op[1])) {
              lastValue[op[1]] = op[2];
            }
          }
          ops.splice(0, dropTo);
          const carry = [];
          for (const name in lastValue) carry.push([1, name, lastValue[name]]);
          if (carry.length) ops.unshift(...carry);
          // Adjust frameStarts: lost `dropTo` ops, gained `carry.length`.
          const delta = carry.length - dropTo;
          for (let i = 1; i < frameStarts.length; i++) frameStarts[i] += delta;
        }
        frameStarts.shift();
      }
    }
  };
  rec.proxy = new Proxy(realCtx, {
    get(target, prop) {
      const v = target[prop];
      if (typeof v === 'function') {
        return function (...args) {
          ops.push([0, prop, args]);
          return v.apply(target, args);
        };
      }
      return v;
    },
    set(target, prop, value) {
      ops.push([1, prop, value]);
      target[prop] = value;
      return true;
    }
  });
  return rec;
}

function isP2DContext(ctx) {
  // 2D contexts have fillRect; WebGL ones don't.
  return !!(ctx && typeof ctx.fillRect === 'function');
}

/**
 * Install the recording Proxy on the active renderer. Shadow the
 * prototype getter on both the renderer and the p5 instance so p5's
 * internal drawing (and user-level `drawingContext` access) both pass
 * through the proxy.
 */
function installRecorder(p) {
  if (!p || p._p5ExportSVGRecorder) return;
  const renderer = p._renderer;
  if (!renderer) return;
  const real = renderer.drawingContext;
  if (!isP2DContext(real)) return;

  const rec = makeRecorder(real);
  // Pick up a user-set default before any draw runs.
  const cfg = (typeof window !== 'undefined' && window.p5ExportConfig) || {};
  if (typeof cfg.svgMaxFrames === 'number') {
    rec.maxFrames = cfg.svgMaxFrames > 0 ? cfg.svgMaxFrames : Infinity;
  }
  p._p5ExportSVGRecorder = rec;
  const desc = { value: rec.proxy, configurable: true, writable: true, enumerable: true };
  Object.defineProperty(renderer, 'drawingContext', desc);
  Object.defineProperty(p, 'drawingContext', desc);
}

/**
 * canvas2svg only parses `rgba(r,g,b,a)` notation when splitting alpha into
 * a separate `*-opacity` attribute. p5.js 2.0, however, stringifies colors
 * with alpha as 8-digit hex (`#RRGGBBAA`). Without normalization, canvas2svg
 * writes the raw 8-digit hex into the SVG; many viewers (Illustrator, older
 * Inkscape, anything pre-SVG2) interpret that as opaque black, which
 * covers every frame underneath it and erases your trail history.
 */
function normalizeColorForC2S(value) {
  if (typeof value !== 'string') return value;
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
  if (!m) return value;
  const a = parseInt(m[4], 16) / 255;
  return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})`;
}

function replayToSVG(p) {
  patchC2S();
  const rec = p._p5ExportSVGRecorder;
  const w = p.width || 100;
  const h = p.height || 100;
  const c2s = new C2S(w, h);
  c2s.setTransform(1, 0, 0, 1, 0, 0);
  if (!rec) return c2s.getSerializedSvg();

  // p5's resetMatrix records `setTransform(1,0,0,1,0,0)` followed by
  // `scale(pd, pd)` every frame. If we replay both verbatim onto a C2S
  // sized to LOGICAL dimensions, the `scale(pd, pd)` pushes everything off
  // the visible viewBox (drawings end up at coordinates pd× too large).
  // Cancel it out by scaling the recorded setTransform matrix by 1/pd —
  // the subsequent `scale(pd, pd)` then leaves the net matrix as identity,
  // so drawings land at logical coords. User-applied translate/rotate/scale
  // calls are recorded separately and replay unchanged.
  const origPD = typeof p.pixelDensity === 'function' ? p.pixelDensity() : 1;
  const inv = 1 / origPD;

  const ops = rec.ops;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    try {
      if (op[0] === 0) {
        if (op[1] === 'setTransform') {
          const a = op[2];
          c2s.setTransform(a[0] * inv, a[1] * inv, a[2] * inv, a[3] * inv, a[4] * inv, a[5] * inv);
        } else {
          const f = c2s[op[1]];
          if (typeof f === 'function') f.apply(c2s, op[2]);
        }
      } else {
        // Translate fillStyle / strokeStyle to rgba() if it's 8-digit hex.
        if (op[1] === 'fillStyle' || op[1] === 'strokeStyle') {
          c2s[op[1]] = normalizeColorForC2S(op[2]);
        } else {
          c2s[op[1]] = op[2];
        }
      }
    } catch (_) {
      // Skip ops canvas2svg can't replay (gradients, patterns, ImageBitmaps, etc.).
    }
  }
  return c2s.getSerializedSvg();
}

function rasterSVG(canvas) {
  const dataUrl = canvas.toDataURL('image/png');
  const w = canvas.width, h = canvas.height;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image href="${dataUrl}" width="${w}" height="${h}"/></svg>`;
}

export function attachSVGExport(p5, fn, lifecycles) {
  /**
   * Save the current sketch as a true vector SVG, with all accumulated
   * draw history replayed onto canvas2svg.
   *
   * For WebGL sketches (no recording is possible), or when explicitly
   * requested via `{ raster: true }`, emit a valid `.svg` that embeds the
   * canvas as a PNG `<image>`.
   *
   * @param {string} [filename]
   * @param {{raster?: boolean}} [opts]
   */
  fn.saveSVG = function (filename, opts = {}) {
    let markup;
    const canRecord = !!this._p5ExportSVGRecorder;
    if (opts.raster || !canRecord) {
      const canvas = getCanvas(this);
      if (!canvas) throw new Error('[p5.export] saveSVG: no canvas found');
      if (!canRecord && !opts.raster) {
        console.info('[p5.export] No SVG recording available (likely a WebGL sketch). Falling back to raster-in-SVG.');
      }
      markup = rasterSVG(canvas);
    } else {
      markup = replayToSVG(this);
    }
    const blob = new Blob([markup], { type: 'image/svg+xml' });
    downloadBlob(blob, filename ? ensureExt(filename, 'svg') : defaultFilename('svg'));
    return blob;
  };

  /** Return the current SVG markup as a string (no download). */
  fn.getSVG = function () {
    return this._p5ExportSVGRecorder ? replayToSVG(this) : '';
  };

  /**
   * Reset the SVG op log. Call this after, say, a transition so the next
   * `saveSVG()` only captures the new content. Frees memory too.
   */
  fn.clearSVGRecording = function () {
    if (this._p5ExportSVGRecorder) this._p5ExportSVGRecorder.clear();
  };

  /**
   * Configure how many of the most recent frames the SVG recorder keeps.
   * Pass `Infinity` or a negative number to disable the cap (not
   * recommended on long-running sketches — memory grows without bound).
   *
   * @param {number} n
   */
  fn.setSVGRecordingFrames = function (n) {
    if (!this._p5ExportSVGRecorder) return;
    if (n === Infinity || n < 0) {
      this._p5ExportSVGRecorder.maxFrames = Infinity;
    } else {
      this._p5ExportSVGRecorder.maxFrames = Math.max(1, Math.floor(n));
    }
  };

  if (lifecycles && typeof lifecycles === 'object') {
    // Install the recorder once setup() has run (the renderer exists by then).
    const prevSetup = lifecycles.postsetup;
    lifecycles.postsetup = function () {
      if (typeof prevSetup === 'function') prevSetup.call(this);
      installRecorder(this);
    };

    // Mark a frame boundary BEFORE each draw — trims the oldest frame once
    // we exceed the cap. Compose with any prior predraw hook.
    const prevPre = lifecycles.predraw;
    lifecycles.predraw = function () {
      if (typeof prevPre === 'function') prevPre.call(this);
      if (this._p5ExportSVGRecorder) this._p5ExportSVGRecorder.markFrameBoundary();
    };
  }
}
