/**
 * p5.pattern (zenozeng/p5.pattern, the SYM380 fork) integration.
 *
 * p5.pattern's drawing functions all share a common shape:
 *
 *     `<shape>Pattern(...args)` →
 *         _disableColor(this);          // transparent fill + no stroke
 *         this.<shape>(...args);        // invisible path
 *         _patternControler.applyPattern(x, y, w, h)
 *                                       // save + clip + many noise ops + restore
 *
 * Because the shape itself is transparent, our SVG export loses it entirely —
 * the only thing visible is the noise pattern, and the only way to capture
 * each call's UNIQUE color/angle gradient is to rasterize it.
 *
 * Strategy: BEFORE the original call we
 *   (1) emit a synthetic vector op (type 3) for the shape itself, tagged
 *       with a unique `patternId`, so the SVG export draws an editable
 *       path/ellipse/polygon at the right place; and
 *   (2) open a raster region tagged with the same `patternId` + the shape's
 *       bounding box, so the SVG replay knows to allocate ITS OWN canvas
 *       for this call, capture only that call's noise output, and emit a
 *       per-call `<pattern>` element in `<defs>` referenced by url(#patternId).
 *
 * Result: each rectPattern/ellipsePattern/etc. in the source sketch becomes
 * one `<path fill="url(#…)"/>` + one `<pattern>` in the SVG, with the pattern
 * holding the call's specific colorful gradient rather than a single shared
 * raster of every call combined.
 */

const TAU = Math.PI * 2;

/** Monotonic counter for unique pattern IDs across a session. */
let patternIdCounter = 0;
function nextPatternId() { return `p5ExportPattern_${++patternIdCounter}`; }

/** Pick a representative color from the active gradient palette. Used as a
 *  fallback fill for synthetic vectors when no raster pattern is available. */
function pickPaletteColor(inst) {
  const pc = inst._patternControler;
  const palette = pc && Array.isArray(pc.colors) ? pc.colors : null;
  if (!palette || palette.length === 0) return '#888888';
  const c = palette[palette.length - 1];
  return typeof c === 'string' ? c : (c && typeof c.toString === 'function' ? c.toString() : '#888888');
}

/** Mirror p5.pattern's private _modeAdjust — return the rect-mode-adjusted bbox. */
function modeAdjust(a, b, c, d, mode) {
  if (mode === 'corners') return { x: a, y: b, w: c - a, h: d - b };
  if (mode === 'radius')  return { x: a - c, y: b - d, w: 2 * c, h: 2 * d };
  if (mode === 'center')  return { x: a - c * 0.5, y: b - d * 0.5, w: c, h: d };
  return { x: a, y: b, w: c, h: d }; // corner
}

function readRectMode(inst) {
  return (inst._renderer && inst._renderer.states && inst._renderer.states.rectMode) || 'corner';
}
function readEllipseMode(inst) {
  return (inst._renderer && inst._renderer.states && inst._renderer.states.ellipseMode) || 'center';
}

/** Push a synthetic-vector op onto the SVG recorder. Op kind 3 = "render
 *  this onto c2s ONLY, never into a raster region, and don't touch canvas". */
function injectVector(inst, name, payload) {
  const rec = inst._p5ExportSVGRecorder;
  if (!rec) return;
  rec.ops.push([3, name, payload]);
}

/** Push a raster-region begin/end op carrying metadata. */
function injectBeginRaster(inst, meta) {
  const rec = inst._p5ExportSVGRecorder;
  if (!rec) return;
  rec.ops.push([2, 'beginRaster', meta]);
}
function injectEndRaster(inst) {
  const rec = inst._p5ExportSVGRecorder;
  if (!rec) return;
  rec.ops.push([2, 'endRaster']);
}

/** Wrap one p5.pattern function. */
function wrap(proto, name, computeShape) {
  const orig = proto[name];
  if (typeof orig !== 'function' || orig.__p5ExportWrapped) return;
  proto[name] = function (...args) {
    let patternId, shape;
    try {
      shape = computeShape(this, args);
      if (shape) {
        patternId = nextPatternId();
        const color = pickPaletteColor(this);
        injectVector(this, shape.kind, { ...shape, color, patternId });
      }
    } catch (_) { /* never block the user's call */ }
    const wrapping = !!this._p5ExportSVGRecorder && !!patternId && !!shape;
    if (wrapping) injectBeginRaster(this, { bbox: shape, patternId });
    try {
      return orig.apply(this, args);
    } finally {
      if (wrapping) injectEndRaster(this);
    }
  };
  proto[name].__p5ExportWrapped = true;
}

/** Names of every p5.pattern shape function we hook. */
const PATTERN_FN_NAMES = [
  'rectPattern', 'squarePattern',
  'ellipsePattern', 'circlePattern', 'arcPattern',
  'trianglePattern', 'quadPattern'
];

/**
 * Install hooks on every p5.pattern *Pattern function. Idempotent. Returns
 * `true` if p5.pattern was detected and wrapped.
 *
 * IMPORTANT: in p5 2.0 global mode, p5 caches `bind(instance)` copies of
 * every prototype method onto `window` when the instance is constructed
 * (see `bindGlobal` in node_modules/p5/lib/p5.js). That happens BEFORE
 * `presetup` fires, so by the time we run, the global `rectPattern` etc.
 * are already bound to the ORIGINAL prototype methods. Patching the
 * prototype alone leaves those bound globals dangling — we ALSO have to
 * re-bind the window properties.
 */
export function wrapPatternPlugin(p5, p5Instance) {
  if (!p5 || !p5.prototype) return false;
  const proto = p5.prototype;
  if (typeof proto.rectPattern !== 'function') return false; // p5.pattern not loaded
  // Install the prototype-level wrap once. The window-global rebind below
  // runs EVERY time, because in p5 1.x global mode the `beforeSetup` hook
  // fires with `this=window` (not the instance), so the FIRST call to
  // wrapPatternPlugin can't reach the instance to perform the rebind. A
  // later call from our createCanvas wrap DOES have the instance and
  // needs to re-bind even though prototype hooks are already installed.
  const alreadyInstalled = !!proto.__p5ExportPatternHooksInstalled;
  if (!alreadyInstalled) proto.__p5ExportPatternHooksInstalled = true;

  // Bridge p5 2.0's renderer states → the underscore-prefixed properties
  // that p5.pattern (a p5 1.x plugin) reads directly on the renderer.
  //
  // Only install on p5 2.0+, detected by the presence of a `states` object
  // on the renderer instance (the p5 2.0 architecture). On p5 1.x the
  // underscore properties already exist as plain own/inherited fields on
  // the renderer — defining our own getter would shadow them and
  // overwrite their real values with `undefined`.
  if (p5Instance && p5Instance._renderer && p5Instance._renderer.states) {
    const Renderer = p5.Renderer || p5Instance._renderer.constructor;
    if (Renderer && Renderer.prototype && !Renderer.prototype.__p5ExportModeBridged) {
      Renderer.prototype.__p5ExportModeBridged = true;
      for (const k of ['rectMode', 'ellipseMode', 'imageMode', 'colorMode']) {
        Object.defineProperty(Renderer.prototype, '_' + k, {
          configurable: true,
          get() { return this.states && this.states[k]; },
          set(v) { if (this.states) this.states[k] = v; }
        });
      }
    }
  }

  if (!alreadyInstalled) {
    wrap(proto, 'rectPattern', (inst, a) => ({
      kind: 'rect', ...modeAdjust(a[0], a[1], a[2], a[3], readRectMode(inst))
    }));
    wrap(proto, 'squarePattern', (inst, a) => ({
      kind: 'rect', ...modeAdjust(a[0], a[1], a[2], a[2], readRectMode(inst))
    }));

    wrap(proto, 'ellipsePattern', (inst, a) => ({
      kind: 'ellipse', ...modeAdjust(a[0], a[1], a[2], a[3], readEllipseMode(inst))
    }));
    wrap(proto, 'circlePattern', (inst, a) => ({
      kind: 'ellipse', ...modeAdjust(a[0], a[1], a[2], a[2], readEllipseMode(inst))
    }));

    wrap(proto, 'arcPattern', (inst, a) => ({
      kind: 'ellipse', ...modeAdjust(a[0], a[1], a[2], a[3], readEllipseMode(inst))
    }));
    wrap(proto, 'trianglePattern', (inst, a) => {
      const xs = [a[0], a[2], a[4]], ys = [a[1], a[3], a[5]];
      const minX = Math.min(...xs), maxX = Math.max(...xs);
      const minY = Math.min(...ys), maxY = Math.max(...ys);
      return {
        kind: 'polygon',
        points: [[a[0], a[1]], [a[2], a[3]], [a[4], a[5]]],
        x: minX, y: minY, w: maxX - minX, h: maxY - minY
      };
    });
    wrap(proto, 'quadPattern', (inst, a) => {
      const xs = [a[0], a[2], a[4], a[6]], ys = [a[1], a[3], a[5], a[7]];
      const minX = Math.min(...xs), maxX = Math.max(...xs);
      const minY = Math.min(...ys), maxY = Math.max(...ys);
      return {
        kind: 'polygon',
        points: [[a[0], a[1]], [a[2], a[3]], [a[4], a[5]], [a[6], a[7]]],
        x: minX, y: minY, w: maxX - minX, h: maxY - minY
      };
    });
  }

  // Re-bind the window globals. p5 already cached bind(instance) copies of
  // the original (unwrapped) prototype methods on window at construction
  // time — overwrite those bindings so user-level global calls route
  // through our wrap. We use a GETTER (not a value) so the binding stays
  // canonical: every access to `window.rectPattern` resolves to the
  // current `p5.prototype.rectPattern` bound to the instance. This makes
  // the rebind survive p5 1.x's `friendlyBindGlobal` even if that fires
  // AFTER our hook, and lets a write `window.rectPattern = …` (from
  // user code or tests) silently no-op rather than silently un-hooking
  // the patterns. p5 2.0 doesn't need any of this — its bindGlobal runs
  // before user setup, after addons register — but a single, robust path
  // serves both versions.
  const instance =
    (p5Instance && p5Instance._isGlobal && p5Instance) ||
    (typeof window !== 'undefined' && window.p5 && window.p5.instance) ||
    null;
  if (instance && instance._isGlobal && typeof window !== 'undefined') {
    for (const name of PATTERN_FN_NAMES) {
      const protoFn = proto[name];
      if (typeof protoFn !== 'function') continue;
      try {
        // Snapshot the bound wrap once; reuse for every read.
        let boundFn = protoFn.bind(instance);
        Object.defineProperty(window, name, {
          configurable: true,
          enumerable: true,
          get() { return boundFn; },
          set(_v) { /* swallow — keep our hook in place */ }
        });
      } catch (_) { /* getter-only or otherwise locked — just ignore */ }
    }
  }

  return true;
}

/** Legacy shared-pattern ID, used as a fallback for user-invoked
 *  beginRasterRegion() without bbox metadata. */
export const SHARED_RASTER_PATTERN_ID = 'p5ExportSharedRaster';

/**
 * Render a recorded synthetic-vector op onto a canvas2svg context. Called
 * by replayToSVG when it encounters an op of type 3.
 *
 * Fill resolution:
 *   - payload.patternId present → `url(#<patternId>)` (per-call SVG <pattern>
 *     emitted in <defs> by the SVG replay loop).
 *   - else if useSharedPattern  → `url(#p5ExportSharedRaster)` (legacy mode).
 *   - else                      → `payload.color` (a solid palette color).
 */
export function replaySyntheticVector(c2s, name, payload, useSharedPattern) {
  if (!payload || !c2s) return;
  const oldFill = c2s.fillStyle;
  if (payload.patternId) {
    c2s.fillStyle = `url(#${payload.patternId})`;
  } else if (useSharedPattern) {
    c2s.fillStyle = `url(#${SHARED_RASTER_PATTERN_ID})`;
  } else {
    c2s.fillStyle = payload.color || '#888';
  }
  try {
    if (name === 'rect') {
      c2s.beginPath();
      c2s.rect(payload.x, payload.y, payload.w, payload.h);
      c2s.fill();
    } else if (name === 'ellipse') {
      const rx = payload.w / 2, ry = payload.h / 2;
      const cx = payload.x + rx, cy = payload.y + ry;
      c2s.beginPath();
      c2s.ellipse(cx, cy, rx, ry, 0, 0, TAU);
      c2s.fill();
    } else if (name === 'polygon') {
      const pts = payload.points || [];
      if (pts.length >= 2) {
        c2s.beginPath();
        c2s.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) c2s.lineTo(pts[i][0], pts[i][1]);
        c2s.closePath();
        c2s.fill();
      }
    }
  } finally {
    c2s.fillStyle = oldFill;
  }
}
