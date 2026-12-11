import C2S from 'canvas2svg';
import { downloadBlob, defaultFilename, ensureExt } from '../utils/download.js';
import { getCanvas } from '../utils/canvas.js';
import { wrapPatternPlugin, replaySyntheticVector, SHARED_RASTER_PATTERN_ID } from './pattern-plugin.js';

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
    // Where the new transform group lives depends on whether we're inside
    // a save() scope:
    //
    //   - At the SVG root (no save): append as a sibling under <svg> so a
    //     long trail sketch (one resetMatrix per frame) doesn't ladder the
    //     tree N levels deep. setTransforms become siblings — flat tree.
    //
    //   - Inside a save() scope: append nested under the current group. p5's
    //     `background()` is the canonical case — it does push(); resetMatrix();
    //     fillRect(); pop();, all wrapped in save/restore. If setTransform
    //     jumped to the root mid-scope, the fillRect group would end up as
    //     a LATER root-level sibling and paint on top of every user draw
    //     that follows the background's restore.
    const inScope = this.__groupStack && this.__groupStack.length > 0;
    const parent = inScope ? this.__closestGroupOrSvg() : this.__root;
    const group = this.__createElement('g');
    parent.appendChild(group);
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
    const fullEllipse = Math.abs(endAngle - startAngle) >= TAU - 1e-10;
    startAngle = startAngle % TAU;
    endAngle = endAngle % TAU;
    const cosR = Math.cos(rotation), sinR = Math.sin(rotation);
    const toCanvas = (a) => {
      const lx = rx * Math.cos(a), ly = ry * Math.sin(a);
      return { x: x + lx * cosR - ly * sinR, y: y + lx * sinR + ly * cosR };
    };
    const start = toCanvas(startAngle);
    const sweepFlag = ccw ? 0 : 1;
    const rotDeg = rotation * 180 / Math.PI;

    this.lineTo(start.x, start.y);

    if (fullEllipse) {
      // SVG cannot represent a complete ellipse with one arc whose start
      // and end points are equal. canvas2svg used a single 359.94° arc as a
      // workaround; browsers tolerate it, but some editors drop its fill.
      // Two exact 180° arcs are portable and form a genuinely closed loop.
      const mid = toCanvas(startAngle + (ccw ? -Math.PI : Math.PI));
      this.__addPathCommand(
        'A ' + rx + ' ' + ry + ' ' + rotDeg + ' 0 ' + sweepFlag + ' ' + mid.x + ' ' + mid.y
      );
      this.__addPathCommand(
        'A ' + rx + ' ' + ry + ' ' + rotDeg + ' 0 ' + sweepFlag + ' ' + start.x + ' ' + start.y
      );
      this.__currentPosition = { x: start.x, y: start.y };
      return;
    }

    const end = toCanvas(endAngle);
    let diff = endAngle - startAngle;
    if (diff < 0) diff += TAU;
    const largeArcFlag = ccw ? (diff > Math.PI ? 0 : 1) : (diff > Math.PI ? 1 : 0);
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

// p5 2.3 switched its P2D renderer to build many primitives in a native
// Path2D and then call `ctx.fill(path)` / `ctx.stroke(path)`. Native Path2D
// objects are intentionally opaque: they stringify as `{}` and canvas2svg
// cannot consume them. Keep a sidecar command list by instrumenting the
// native Path2D prototype, then store that portable list in the op log.
//
// This stays useful outside p5 too: direct drawingContext Path2D usage can
// now be replayed as vector as long as the path was built with API calls
// (rather than only from an SVG path-data constructor string).
const PATH2D_COMMANDS = new WeakMap();
let _path2DPatched = false;

function patchPath2DRecording() {
  if (_path2DPatched || typeof Path2D === 'undefined') return;
  _path2DPatched = true;

  const proto = Path2D.prototype;
  const methods = [
    'moveTo', 'lineTo', 'bezierCurveTo', 'quadraticCurveTo',
    'arc', 'arcTo', 'ellipse', 'rect', 'roundRect', 'closePath'
  ];

  for (const name of methods) {
    const original = proto[name];
    if (typeof original !== 'function' || original.__p5ExportWrapped) continue;
    const wrapped = function (...args) {
      let commands = PATH2D_COMMANDS.get(this);
      if (!commands) {
        commands = [];
        PATH2D_COMMANDS.set(this, commands);
      }
      // Copy the argument list: callers sometimes reuse/mutate arrays passed
      // to roundRect(), and the SVG should reflect the values at draw time.
      commands.push([name, args.map(value => Array.isArray(value) ? value.slice() : value)]);
      return original.apply(this, args);
    };
    wrapped.__p5ExportWrapped = true;
    try { proto[name] = wrapped; } catch (_) { /* locked-down browser */ }
  }

  // Preserve paths composed from other Path2D instances. DOMMatrix values
  // are flattened to their six 2D components so the op log remains portable.
  const originalAddPath = proto.addPath;
  if (typeof originalAddPath === 'function' && !originalAddPath.__p5ExportWrapped) {
    const wrappedAddPath = function (path, transform) {
      const source = PATH2D_COMMANDS.get(path);
      if (source && source.length) {
        let commands = PATH2D_COMMANDS.get(this);
        if (!commands) {
          commands = [];
          PATH2D_COMMANDS.set(this, commands);
        }
        const matrix = transform
          ? [transform.a, transform.b, transform.c, transform.d, transform.e, transform.f]
          : null;
        commands.push(['addPath', source.map(([name, args]) => [name, args.slice()]), matrix]);
      }
      return originalAddPath.apply(this, arguments);
    };
    wrappedAddPath.__p5ExportWrapped = true;
    try { proto.addPath = wrappedAddPath; } catch (_) { /* locked-down browser */ }
  }
}

function serializePath2D(value) {
  if (!value || typeof value !== 'object') return null;
  const commands = PATH2D_COMMANDS.get(value);
  if (!commands) return null;
  return {
    __p5ExportPath2D: commands.map(command => {
      if (command[0] === 'addPath') {
        return ['addPath', command[1].map(([name, args]) => [name, args.slice()]), command[2] && command[2].slice()];
      }
      return [command[0], command[1].map(arg => Array.isArray(arg) ? arg.slice() : arg)];
    })
  };
}

function replayPath2D(target, serialized) {
  const commands = serialized && serialized.__p5ExportPath2D;
  if (!commands) return false;

  target.beginPath();
  const replayCommands = (list) => {
    for (const command of list) {
      const name = command[0];
      if (name === 'addPath') {
        // The common p5 path-composition case uses no extra transform.
        // A transformed addPath is still replayed instead of disappearing;
        // its surrounding drawing-context transform remains intact.
        replayCommands(command[1]);
        continue;
      }
      const fn = target[name];
      if (typeof fn === 'function') fn.apply(target, command[1]);
    }
  };
  replayCommands(commands);
  return true;
}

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

// Monotonic ID for SVG gradient/pattern definitions, shared across the
// session. The actual gradient OBJECTS are mutable (addColorStop), so we
// keep the parameters/stops in a side table rather than serializing them
// into the op log; ops just reference the gradient by id.
let gradientIdCounter = 0;
const GRADIENT_BY_ID = new Map(); // id → { kind, args, stops, id }
function nextGradientId() { return `p5ExportGrad_${++gradientIdCounter}`; }

function makeRecorder(realCtx) {
  const ops = [];
  // frameStarts[i] is the index in `ops` where frame i begins.
  // We always keep the current frame's start as the last entry.
  const frameStarts = [0];
  const rec = {
    proxy: null,
    ops,
    maxFrames: DEFAULT_MAX_FRAMES,
    paused: false,
    // null = inherit from window.p5ExportConfig.svgTextOutlines; set via
    // fn.setSVGTextMode(). When true, saveSVG converts text to vector paths.
    textOutline: null,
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
  // Gradient/pattern factories return a CanvasGradient (mutable, addColorStop
  // is called later). We wrap them so we can record the stops as they're
  // added — otherwise the SVG replay has no way to recreate the gradient
  // (the live ctx's gradient object isn't transferable to canvas2svg).
  const GRADIENT_FACTORIES = new Set(['createLinearGradient', 'createRadialGradient', 'createConicGradient']);

  const wrapGradient = (grad, kind, args) => {
    if (!grad) return grad;
    const id = nextGradientId();
    const meta = { id, kind, args: Array.from(args), stops: [] };
    GRADIENT_BY_ID.set(id, meta);
    try { grad.__p5ExportGradId = id; } catch (_) { /* sealed object — fine */ }
    return new Proxy(grad, {
      get(t, p) {
        // Escape hatch so the recorder can recover the genuine
        // CanvasGradient — the native `fillStyle`/`strokeStyle` setters
        // reject a Proxy (it fails their internal brand check), which
        // would silently drop every gradient fill.
        if (p === '__p5ExportRealGrad') return t;
        if (p === 'addColorStop' && typeof t[p] === 'function') {
          return function (offset, color) {
            meta.stops.push({ offset, color });
            return t[p].call(t, offset, color);
          };
        }
        const v = t[p];
        return typeof v === 'function' ? v.bind(t) : v;
      }
    });
  };

  rec.proxy = new Proxy(realCtx, {
    get(target, prop) {
      const v = target[prop];
      if (typeof v === 'function') {
        return function (...args) {
          // `rec.paused` is set while the exporter itself drives the live
          // context (e.g. font.textToPaths() measures text via the
          // renderer's drawingContext). Those calls must hit the real ctx
          // but must NOT be logged, or the op stream would grow on every
          // export and replay duplicate measurement noise.
          if (!rec.paused) {
            const recordedArgs = args.map(arg => serializePath2D(arg) || arg);
            ops.push([0, prop, recordedArgs]);
          }
          const result = v.apply(target, args);
          if (GRADIENT_FACTORIES.has(prop)) {
            return wrapGradient(result, prop, args);
          }
          return result;
        };
      }
      return v;
    },
    set(target, prop, value) {
      // For gradient/pattern values, store the gradient id (not the live
      // object) in the op log so the SVG replay can resolve it to an SVG
      // <linearGradient>/<radialGradient> in defs.
      if ((prop === 'fillStyle' || prop === 'strokeStyle') && value && typeof value === 'object') {
        const id = value.__p5ExportGradId;
        if (!rec.paused) ops.push([1, prop, id ? { __p5ExportGradId: id } : value]);
        // Assign the genuine gradient (unwrapped from our recording
        // Proxy) — the native setter rejects the Proxy itself.
        target[prop] = value.__p5ExportRealGrad || value;
      } else {
        if (!rec.paused) ops.push([1, prop, value]);
        target[prop] = value;
      }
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

/**
 * Color string is fully opaque (alpha === 1).
 *   - "#RGB", "#RRGGBB", "rgb(...)" — always opaque
 *   - "#RRGGBBAA" — opaque iff AA === 0xff
 *   - "rgba(r,g,b,a)" — opaque iff a >= 1
 *   - everything else (named colors, gradients, patterns) — assume opaque
 */
function isOpaqueColor(value) {
  if (typeof value !== 'string') return true;
  // 8-digit hex with explicit alpha
  let m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
  if (m) return parseInt(m[4], 16) === 255;
  // rgba(...) with explicit alpha
  m = /^rgba\(\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*([\d.]+)\s*\)$/i.exec(value);
  if (m) return parseFloat(m[1]) >= 1;
  // 4-digit hex with single alpha digit, e.g. "#abcd"
  m = /^#[0-9a-f]{3}([0-9a-f])$/i.exec(value);
  if (m) return parseInt(m[1], 16) === 15;
  return true;
}

/**
 * Find the index of the LAST canvas-clearing operation:
 *   - `fillRect(0, 0, W, H)` with an opaque fillStyle, OR
 *   - `clearRect(0, 0, W, H)` (always counts — `clear()` in p5).
 *
 * Anything drawn before that clear is invisible in the final composite, so
 * we can drop it. Returns -1 when no clear is in the log.
 */
function findLastOpaqueClear(ops, logicalW, logicalH) {
  let lastClearIdx = -1;
  let curFill = '#000000'; // canvas2svg default
  const tolerance = 0.5;
  let inRaster = false;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    // Skip ops inside an explicit raster region — those get rasterized at
    // replay time and shouldn't influence the vector clear-trim decision.
    if (op[0] === 2) {
      if (op[1] === 'beginRaster') inRaster = true;
      else if (op[1] === 'endRaster') inRaster = false;
      continue;
    }
    if (inRaster) continue;
    if (op[0] === 1 && op[1] === 'fillStyle') {
      curFill = op[2];
    } else if (op[0] === 0 && (op[1] === 'fillRect' || op[1] === 'clearRect')) {
      const args = op[2];
      const x = args[0], y = args[1], w = args[2], h = args[3];
      const coversCanvas =
        Math.abs(x) <= tolerance &&
        Math.abs(y) <= tolerance &&
        Math.abs(w - logicalW) <= tolerance &&
        Math.abs(h - logicalH) <= tolerance;
      if (coversCanvas && (op[1] === 'clearRect' || isOpaqueColor(curFill))) {
        lastClearIdx = i;
      }
    }
  }
  return lastClearIdx;
}

/**
 * Decide whether text should be exported as vector outlines for this call.
 * Precedence: explicit `opts.outlineText` > recorder mode (set via
 * `setSVGTextMode`) > global `window.p5ExportConfig.svgTextOutlines` >
 * default.
 *
 * Default is `true`: loaded fonts otherwise drop out of the SVG entirely
 * (p5 draws them in a way canvas2svg can't capture), so outlines are the
 * safe default. Opt back into editable <text> with `{ outlineText: false }`,
 * `setSVGTextMode('text')`, or `window.p5ExportConfig.svgTextOutlines = false`.
 */
function resolveTextOutline(p, opts) {
  if (opts && typeof opts.outlineText === 'boolean') return opts.outlineText;
  const rec = p._p5ExportSVGRecorder;
  if (rec && typeof rec.textOutline === 'boolean') return rec.textOutline;
  const cfg = (typeof window !== 'undefined' && window.p5ExportConfig) || {};
  if (typeof cfg.svgTextOutlines === 'boolean') return cfg.svgTextOutlines;
  return true;
}

/**
 * Convert one recorded `text()` call into glyph outline paths on the c2s
 * recorder. Uses p5 2.0's `font.textToPaths()`, which re-derives alignment
 * from the renderer's live text state — so we temporarily restore the state
 * captured at draw time (wrapped in push()/pop() to leave the user's live
 * state untouched), then replay the returned [type, ...coords] commands
 * through canvas2svg's own path API. Going through c2s (rather than building
 * the <path> by hand) means the current transform group and our 8-digit-hex
 * fill normalization both apply for free.
 *
 * Returns true if outlines were emitted (caller should then skip the
 * bracketed fillText), false to fall back to the normal <text> path
 * (system fonts with no outline data, or any failure).
 */
function emitTextOutline(c2s, p, meta, rec) {
  const font = meta && meta.font;
  if (!font || typeof font.textToPaths !== 'function' || !font.data) return false;
  const r = p._renderer;
  if (!r) return false;

  let cmds;
  const wasPaused = rec.paused;
  rec.paused = true;
  try {
    r.push();
    try {
      if (meta.textSize    != null) r.states.textSize    = meta.textSize;
      if (meta.textAlign   != null) r.states.textAlign   = meta.textAlign;
      if (meta.textBaseline!= null) r.states.textBaseline= meta.textBaseline;
      if (meta.textLeading != null) r.states.textLeading = meta.textLeading;
      if (meta.rectMode    != null) r.states.rectMode    = meta.rectMode;
      cmds = font.textToPaths(meta.str, meta.x, meta.y, meta.w, meta.h);
    } finally {
      r.pop();
    }
  } catch (_) {
    return false;
  } finally {
    rec.paused = wasPaused;
  }
  if (!cmds || !cmds.length) return true; // empty string — handled, nothing to draw

  // save()/restore() so our fill/stroke style changes don't leak into the
  // ops that follow this text run (we skip p5's own push/pop in outline mode).
  c2s.save();
  c2s.beginPath();
  for (let i = 0; i < cmds.length; i++) {
    const c = cmds[i];
    switch (c[0]) {
      case 'M': c2s.moveTo(c[1], c[2]); break;
      case 'L': c2s.lineTo(c[1], c[2]); break;
      case 'C': c2s.bezierCurveTo(c[1], c[2], c[3], c[4], c[5], c[6]); break;
      case 'Q': c2s.quadraticCurveTo(c[1], c[2], c[3], c[4]); break;
      case 'Z': c2s.closePath(); break;
      default: break;
    }
  }
  if (meta.fill) {
    c2s.fillStyle = normalizeColorForC2S(meta.fill);
    c2s.fill();
  }
  if (meta.hasStroke && meta.stroke) {
    c2s.strokeStyle = normalizeColorForC2S(meta.stroke);
    if (meta.strokeWeight != null) c2s.lineWidth = meta.strokeWeight;
    c2s.stroke();
  }
  c2s.restore();
  return true;
}

function replayToSVG(p, opts = {}) {
  patchC2S();
  const outlineText = !!opts.outlineText;
  const rec = p._p5ExportSVGRecorder;
  const w = p.width || 100;
  const h = p.height || 100;
  const c2s = new C2S(w, h);
  c2s.setTransform(1, 0, 0, 1, 0, 0);
  if (!rec) return c2s.getSerializedSvg();

  // canvas2svg can't accept a NATIVE CanvasGradient / CanvasPattern as
  // fillStyle (it has its own internal classes for those). For gradients
  // built via `drawingContext.createLinearGradient(…)` etc., the recorder
  // captures the gradient PARAMETERS + addColorStop history in
  // GRADIENT_BY_ID; we materialize them as real SVG `<linearGradient>` /
  // `<radialGradient>` elements in <defs> and reference them via
  // `fill="url(#id)"`. Sketches that use a conic gradient — no SVG
  // equivalent until SVG2 — fall back to the most recent string color.
  let lastStringFill = '#000000';
  let lastStringStroke = '#000000';
  const emittedGradientIds = new Set();

  const xmlnsSVG = 'http://www.w3.org/2000/svg';

  const emitSvgGradient = (meta) => {
    if (!meta || emittedGradientIds.has(meta.id)) return true;
    const defs = c2s.__defs;
    const doc = c2s.__document;
    let el;
    if (meta.kind === 'createLinearGradient') {
      const [x0, y0, x1, y1] = meta.args;
      el = doc.createElementNS(xmlnsSVG, 'linearGradient');
      el.setAttribute('gradientUnits', 'userSpaceOnUse');
      el.setAttribute('x1', String(x0));
      el.setAttribute('y1', String(y0));
      el.setAttribute('x2', String(x1));
      el.setAttribute('y2', String(y1));
    } else if (meta.kind === 'createRadialGradient') {
      const [x0, y0, r0, x1, y1, r1] = meta.args;
      el = doc.createElementNS(xmlnsSVG, 'radialGradient');
      el.setAttribute('gradientUnits', 'userSpaceOnUse');
      el.setAttribute('fx', String(x0));
      el.setAttribute('fy', String(y0));
      el.setAttribute('fr', String(r0));
      el.setAttribute('cx', String(x1));
      el.setAttribute('cy', String(y1));
      el.setAttribute('r',  String(r1));
    } else {
      // Conic gradient — no native SVG element yet. Caller falls back to
      // the last string color.
      return false;
    }
    el.setAttribute('id', meta.id);
    for (const s of meta.stops) {
      const stop = doc.createElementNS(xmlnsSVG, 'stop');
      stop.setAttribute('offset', String(s.offset));
      stop.setAttribute('stop-color', String(s.color));
      el.appendChild(stop);
    }
    defs.appendChild(el);
    emittedGradientIds.add(meta.id);
    return true;
  };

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

  // Freeze a SNAPSHOT of the op log before we start replaying. Otherwise a
  // sketch that keeps drawing while saveSVG() runs would mutate `rec.ops`
  // mid-loop — and worse, our own `markFrameBoundary` could shift earlier
  // ops out from under us, dropping synthetic-vector ops we already pointed
  // a `for`-loop index at.
  const ops = rec.ops.slice();
  // Skip ahead to the most recent opaque full-canvas clear if there is one
  // — every shape drawn before it would be completely covered by the
  // clear anyway, so replaying them just bloats the SVG. Common case: a
  // sketch with `background(r,g,b)` (no alpha) on every frame ends up
  // tens of MB of redundant paths (and 100k+ <path> elements that crash
  // SVG viewers) without this optimization.
  const clearIdx = findLastOpaqueClear(ops, w, h);
  let startIdx = 0;
  if (clearIdx > 0) {
    // p5's `background()` does `push(); resetMatrix(); fillStyle = X;
    // fillRect(0,0,W,H); pop();` — so the opaque fillRect lives inside a
    // save/restore pair. If we start replay AT the fillRect, we miss the
    // matching save, and the subsequent restore will underflow the
    // canvas2svg state stack. Walk backwards from clearIdx with depth
    // counting to find the save that opens the same scope, and start
    // replay there so the stack stays balanced.
    let depth = 0;
    let saveIdx = -1;
    for (let i = clearIdx - 1; i >= 0; i--) {
      if (ops[i][0] === 0) {
        if (ops[i][1] === 'restore') depth++;
        else if (ops[i][1] === 'save') {
          if (depth === 0) { saveIdx = i; break; }
          depth--;
        }
      }
    }
    startIdx = saveIdx >= 0 ? saveIdx : clearIdx;

    // Carry forward the latest style-state values from the dropped region
    // so subsequent ops don't lose the fillStyle / strokeStyle / etc. they
    // implicitly assume is "still set".
    const lastValue = {};
    for (let i = 0; i < startIdx; i++) {
      const op = ops[i];
      if (op[0] === 1 && PRESERVED_STYLE_PROPS.has(op[1])) {
        lastValue[op[1]] = op[2];
      }
    }
    for (const name in lastValue) {
      const v = lastValue[name];
      if (name === 'fillStyle' || name === 'strokeStyle') {
        if (typeof v === 'string') {
          if (name === 'fillStyle') lastStringFill = v;
          else                       lastStringStroke = v;
          c2s[name] = normalizeColorForC2S(v);
        } else {
          // Don't carry a native gradient over to c2s — fall back to the
          // current last-known-string for that channel.
          c2s[name] = name === 'fillStyle' ? lastStringFill : lastStringStroke;
        }
      } else {
        c2s[name] = v;
      }
    }
  }

  // Raster-region state. We support two modes:
  //
  //   PER-REGION (preferred — pattern-plugin emits these):
  //     beginRaster op carries `{ bbox, patternId }`. We reuse ONE full-
  //     canvas offscreen, but CLEAR it on each region entry so it only
  //     contains this region's pixels. On endRaster we crop to bbox,
  //     toDataURL the slice, and emit a `<pattern id="patternId" …>` into
  //     <defs>. Each synthetic vector op references its own patternId as
  //     fill — so each pattern call ends up with its own unique colorful
  //     gradient swatch (the way p5.pattern actually paints, before our
  //     flattening loses the per-call colors).
  //
  //   LEGACY SHARED (user-invoked beginRasterRegion() with no bbox):
  //     ONE accumulating canvas across every region; a single `<image>` at
  //     the end of the SVG. Kept for backwards compat for hybrid sketches
  //     that mark a region manually.
  const liveCanvas = getCanvas(p);
  const rasterW = liveCanvas ? liveCanvas.width  : w * origPD;
  const rasterH = liveCanvas ? liveCanvas.height : h * origPD;

  let regionCanvas = null;   // reused full-canvas, cleared per region
  let regionCtx = null;
  let activeRegion = null;   // { bbox, patternId, hasContent } | null

  let sharedRasterCanvas = null;
  let sharedRasterCtx = null;
  let sharedRasterHasContent = false;

  const xmlns = 'http://www.w3.org/2000/svg';
  const xlink = 'http://www.w3.org/1999/xlink';

  const ensureRegionCanvas = () => {
    if (!regionCanvas) {
      regionCanvas = document.createElement('canvas');
      regionCanvas.width = rasterW;
      regionCanvas.height = rasterH;
      regionCtx = regionCanvas.getContext('2d');
    }
    // Clear and restore p5's per-frame pd transform.
    regionCtx.setTransform(1, 0, 0, 1, 0, 0);
    regionCtx.clearRect(0, 0, regionCanvas.width, regionCanvas.height);
    regionCtx.setTransform(origPD, 0, 0, origPD, 0, 0);
  };

  const ensureSharedRaster = () => {
    if (sharedRasterCanvas) return;
    sharedRasterCanvas = document.createElement('canvas');
    sharedRasterCanvas.width = rasterW;
    sharedRasterCanvas.height = rasterH;
    sharedRasterCtx = sharedRasterCanvas.getContext('2d');
    sharedRasterCtx.setTransform(origPD, 0, 0, origPD, 0, 0);
  };

  /** Crop the region canvas to bbox and emit a per-call `<pattern>` in <defs>. */
  const emitRegionPattern = (region) => {
    if (!region || !region.hasContent || !regionCanvas) return;
    const bb = region.bbox;
    if (!bb) return;
    // Clamp bbox to canvas bounds so partially-off-canvas shapes still work.
    const sx = Math.max(0, Math.floor(bb.x * origPD));
    const sy = Math.max(0, Math.floor(bb.y * origPD));
    const ex = Math.min(regionCanvas.width,  Math.ceil((bb.x + bb.w) * origPD));
    const ey = Math.min(regionCanvas.height, Math.ceil((bb.y + bb.h) * origPD));
    const sw = ex - sx, sh = ey - sy;
    if (sw <= 0 || sh <= 0) return;

    let dataUrl;
    try {
      const slice = document.createElement('canvas');
      slice.width = sw; slice.height = sh;
      slice.getContext('2d').drawImage(regionCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
      dataUrl = slice.toDataURL();
    } catch (_) { return; }

    const defs = c2s.__defs;
    const pat = c2s.__document.createElementNS(xmlns, 'pattern');
    pat.setAttribute('id', region.patternId);
    pat.setAttribute('patternUnits', 'userSpaceOnUse');
    pat.setAttribute('x', String(bb.x));
    pat.setAttribute('y', String(bb.y));
    pat.setAttribute('width',  String(bb.w));
    pat.setAttribute('height', String(bb.h));
    const img = c2s.__document.createElementNS(xmlns, 'image');
    img.setAttribute('x', '0');
    img.setAttribute('y', '0');
    img.setAttribute('width',  String(bb.w));
    img.setAttribute('height', String(bb.h));
    img.setAttributeNS(xlink, 'xlink:href', dataUrl);
    img.setAttribute('href', dataUrl);
    // `preserveAspectRatio="none"` so the slice stretches to fit even when
    // the canvas-clipping math gave us a slightly different aspect than bbox.
    img.setAttribute('preserveAspectRatio', 'none');
    pat.appendChild(img);
    defs.appendChild(pat);
  };

  const emitSharedRaster = () => {
    if (!sharedRasterCanvas || !sharedRasterHasContent) return;
    try {
      const dataUrl = sharedRasterCanvas.toDataURL();
      // Emit BOTH a defs <pattern> (so legacy synthetic-vector code paths
      // that reference it still resolve) AND a free-standing <image> at
      // the SVG root, so user-invoked beginRasterRegion()/endRasterRegion()
      // produces a visible raster layer with no shapes referencing it.
      const defs = c2s.__defs;
      const pat = c2s.__document.createElementNS(xmlns, 'pattern');
      pat.setAttribute('id', SHARED_RASTER_PATTERN_ID);
      pat.setAttribute('patternUnits', 'userSpaceOnUse');
      pat.setAttribute('x', '0'); pat.setAttribute('y', '0');
      pat.setAttribute('width', String(w)); pat.setAttribute('height', String(h));
      const patImg = c2s.__document.createElementNS(xmlns, 'image');
      patImg.setAttribute('x', '0'); patImg.setAttribute('y', '0');
      patImg.setAttribute('width', String(w)); patImg.setAttribute('height', String(h));
      patImg.setAttributeNS(xlink, 'xlink:href', dataUrl);
      patImg.setAttribute('href', dataUrl);
      pat.appendChild(patImg);
      defs.appendChild(pat);
      // Free-standing image: appended at the SVG root so it renders ABOVE
      // every vector group. That matches the conceptual layering of a
      // user-marked raster region (an opaque overlay region).
      const rootImg = c2s.__document.createElementNS(xmlns, 'image');
      rootImg.setAttribute('x', '0'); rootImg.setAttribute('y', '0');
      rootImg.setAttribute('width', String(w)); rootImg.setAttribute('height', String(h));
      rootImg.setAttributeNS(xlink, 'xlink:href', dataUrl);
      rootImg.setAttribute('href', dataUrl);
      c2s.__root.appendChild(rootImg);
    } catch (_) { /* CORS-tainted or OOM */ }
  };
  let inRasterRegion = false;
  // When outlining text, we emit glyph paths at `textStart` and then skip
  // the bracketed fillText/strokeText (and the font/fill SET ops p5 wrote
  // for them) until `textEnd`, so we don't get both outlines AND a <text>.
  let skipText = false;

  for (let i = startIdx; i < ops.length; i++) {
    const op = ops[i];

    // Text-run markers (from the wrapped text() — see attachSVGExport).
    if (op[0] === 5) {
      if (op[1] === 'textStart') {
        // Only skip the bracketed draw ops if we actually emitted outlines;
        // otherwise (outline mode off, or a system font with no outline
        // data) fall through so the normal <text> path runs.
        skipText = outlineText ? emitTextOutline(c2s, p, op[2], rec) : false;
      } else if (op[1] === 'textEnd') {
        skipText = false;
      }
      continue;
    }
    if (skipText) continue;

    // Raster-region markers.
    if (op[0] === 2) {
      if (op[1] === 'beginRaster') {
        const meta = op[2];
        if (meta && meta.bbox && meta.patternId) {
          ensureRegionCanvas();
          activeRegion = { bbox: meta.bbox, patternId: meta.patternId, hasContent: false };
        } else {
          ensureSharedRaster();
          activeRegion = null;
        }
        inRasterRegion = true;
      } else if (op[1] === 'endRaster') {
        if (activeRegion) {
          emitRegionPattern(activeRegion);
          activeRegion = null;
        }
        inRasterRegion = false;
      }
      continue;
    }

    // Synthetic vector op (from p5.pattern hooks etc.) — emit on c2s as a
    // shape filled with its own per-call <pattern> (or the shared/legacy
    // pattern, or a solid color, depending on payload).
    if (op[0] === 3) {
      // useSharedPattern: a legacy fallback for synthetic vectors that
      // don't carry their own per-call patternId (older builds; safe
      // no-op for current pattern-plugin output).
      try { replaySyntheticVector(c2s, op[1], op[2], true); } catch (_) {}
      continue;
    }

    const target = inRasterRegion
      ? (activeRegion ? regionCtx : sharedRasterCtx)
      : c2s;
    if (inRasterRegion && op[0] === 0) {
      if (activeRegion) activeRegion.hasContent = true;
      else sharedRasterHasContent = true;
    }

    try {
      if (op[0] === 0) {
        if (op[1] === 'setTransform') {
          const a = op[2];
          if (target === c2s) {
            // For canvas2svg we cancel out p5's setTransform-then-scale
            // pixel-density pair (see big comment above).
            target.setTransform(a[0] * inv, a[1] * inv, a[2] * inv, a[3] * inv, a[4] * inv, a[5] * inv);
          } else {
            // For the raster ctx, replay verbatim — it's a native Canvas2D
            // and we set up its matrix to mirror p5's actual rendering.
            target.setTransform(a[0], a[1], a[2], a[3], a[4], a[5]);
          }
        } else if (
          (op[1] === 'fill' || op[1] === 'stroke' || op[1] === 'clip') &&
          op[2] && op[2][0] && op[2][0].__p5ExportPath2D
        ) {
          // p5 2.3 passes a native Path2D to fill/stroke. Rebuild that path
          // on the destination and invoke the operation without the opaque
          // native object (preserving an optional fill-rule argument).
          replayPath2D(target, op[2][0]);
          const f = target[op[1]];
          if (typeof f === 'function') f.apply(target, op[2].slice(1));
        } else {
          const f = target[op[1]];
          if (typeof f === 'function') f.apply(target, op[2]);
        }
      } else {
        // Translate fillStyle / strokeStyle to rgba() if it's 8-digit hex.
        if (op[1] === 'fillStyle' || op[1] === 'strokeStyle') {
          const v = op[2];
          const isFill = op[1] === 'fillStyle';
          if (typeof v === 'string') {
            if (isFill) lastStringFill = v;
            else        lastStringStroke = v;
            target[op[1]] = target === c2s ? normalizeColorForC2S(v) : v;
          } else if (v && typeof v === 'object' && v.__p5ExportGradId) {
            // Recorded gradient reference. Emit the SVG gradient in defs
            // (idempotent) and set fillStyle to `url(#id)` so the next
            // shape's fill picks up the real gradient.
            const meta = GRADIENT_BY_ID.get(v.__p5ExportGradId);
            const ok = target === c2s && emitSvgGradient(meta);
            if (ok) {
              target[op[1]] = `url(#${meta.id})`;
            } else if (target === c2s) {
              // Conic gradient or no metadata — fall back to last solid.
              target[op[1]] = isFill ? lastStringFill : lastStringStroke;
            }
            // For native targets (rasterCtx) we don't apply the recorded
            // gradient; that gradient was bound to the live ctx and can't
            // be transferred. The rasterized output may be slightly off in
            // gradient regions, but those regions are typically inside
            // explicit raster regions anyway.
          } else {
            // Unknown CanvasGradient (e.g., user-built without going through
            // our recorder proxy) or CanvasPattern — fall back to a solid.
            if (target === c2s) {
              target[op[1]] = isFill ? lastStringFill : lastStringStroke;
            } else {
              try { target[op[1]] = v; } catch (_) {}
            }
          }
        } else if (op[1] === 'globalCompositeOperation') {
          target[op[1]] = op[2];
          // canvas2svg has no SVG mapping for blend modes — stamp CSS
          // `mix-blend-mode` on the current group when writing vector. The
          // native canvas (raster path) honors the property directly.
          if (target === c2s) {
            const mode = op[2];
            const el = c2s.__currentElement;
            if (el && el.setAttribute && mode && mode !== 'source-over') {
              const existing = el.getAttribute('style') || '';
              if (existing.indexOf('mix-blend-mode') === -1) {
                const sep = existing && !existing.trim().endsWith(';') ? ';' : '';
                el.setAttribute('style', existing + sep + 'mix-blend-mode:' + mode);
              }
            }
          }
        } else {
          target[op[1]] = op[2];
        }
      }
    } catch (_) {
      // Skip ops the destination can't replay (gradients, patterns, ImageBitmaps, etc.).
    }
  }
  // Defensive: if the last op was beginRaster with no closing endRaster,
  // still emit whatever we captured so the SVG isn't missing patterns.
  if (activeRegion) emitRegionPattern(activeRegion);
  // Legacy: emit the single shared raster (if used) so old beginRasterRegion
  // calls without bbox metadata still render correctly.
  emitSharedRaster();
  return c2s.getSerializedSvg();
}

function rasterSVG(canvas) {
  const dataUrl = canvas.toDataURL('image/png');
  const w = canvas.width, h = canvas.height;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image href="${dataUrl}" width="${w}" height="${h}"/></svg>`;
}

export function attachSVGExport(p5, fn, lifecycles) {
  // p5 2.4+ owns these names too. Keep its implementations so recorded
  // ShapeCollections and deferred frame capture remain available.
  const nativeSaveSVG = fn.saveSVG;
  const nativeGetSVG = fn.getSVG;
  const isShape = value => value && typeof value.toSVGElement === 'function';
  fn.hasNativeSVG = function () {
    return typeof nativeSaveSVG === 'function' && typeof nativeGetSVG === 'function';
  };
  // Must run before the user's first draw call. p5 2.3 constructs native
  // Path2D objects internally, and their commands are unrecoverable after
  // the fact unless we observe them as they are built.
  patchPath2DRecording();

  /**
   * Use p5's native next-frame/ShapeCollection export when available.
   * Older p5 versions replay accumulated draw history onto canvas2svg.
   *
   * The legacy fallback embeds a PNG for WebGL or `{ raster: true }`.
   *
   * @param {string|object} [filename] Filename or native ShapeCollection.
   * @param {object|string} [opts] Legacy options or native shape filename.
   */
  fn.saveSVG = function (filename, opts = {}) {
    if (isShape(filename)) {
      if (!this.hasNativeSVG()) throw new Error('[p5.export] Native SVG export requires p5.js 2.4+.');
      return nativeSaveSVG.call(this, filename, typeof opts === 'string' ? opts : undefined);
    }
    if (this.hasNativeSVG()) {
      nativeSaveSVG.call(this, filename ? ensureExt(filename, 'svg') : defaultFilename('svg'));
      // Native export records the next draw, including for paused sketches.
      if (!this.isLooping()) return this.redraw();
      return;
    }
    let markup;
    const canRecord = !!this._p5ExportSVGRecorder;
    // Vector replay of an extremely deep op log (e.g., pattern-fill
    // sketches that draw millions of tiny shapes) produces a multi-hundred-
    // megabyte SVG that no viewer can open. Auto-fall-back to whole-canvas
    // raster above this threshold — but count only the ops that will
    // ACTUALLY be replayed as vector after the opaque-clear trim runs and
    // after raster regions are excluded. Otherwise sketches with an opaque
    // background (which keeps just one frame in the SVG) get falsely
    // flagged as "too big" based on the full multi-frame op log.
    // Threshold for falling back to raster on extreme op counts. 2M vector
    // ops keeps the door open for dense line-art sketches (mountain-style
    // hatching, particle clouds) while still catching pathological cases
    // that would balloon to gigabyte-scale SVGs. Callers can override with
    // `{ forceVector: true }` or `{ raster: true }` for explicit control.
    const HUGE_OPS_THRESHOLD = 2000000;
    let vectorOpCount = 0;
    if (canRecord) {
      // Snapshot so the count we measure here matches the one replayToSVG
      // will see (a live array could grow mid-iteration and lie about the
      // vector op count).
      const allOps = this._p5ExportSVGRecorder.ops.slice();
      const logicalW = this.width || 100;
      const logicalH = this.height || 100;
      const clearIdx = findLastOpaqueClear(allOps, logicalW, logicalH);
      // Walk backwards from clearIdx to find the matching save() — that's
      // the actual start of the kept-region in replayToSVG.
      let trimStart = 0;
      if (clearIdx > 0) {
        let depth = 0;
        for (let i = clearIdx - 1; i >= 0; i--) {
          if (allOps[i][0] === 0) {
            if (allOps[i][1] === 'restore') depth++;
            else if (allOps[i][1] === 'save') {
              if (depth === 0) { trimStart = i; break; }
              depth--;
            }
          }
        }
      }
      let inRaster = false;
      for (let i = trimStart; i < allOps.length; i++) {
        const op = allOps[i];
        if (op[0] === 2) {
          if (op[1] === 'beginRaster') inRaster = true;
          else if (op[1] === 'endRaster') inRaster = false;
          continue;
        }
        if (op[0] === 5) continue; // text-run markers aren't draw ops
        if (!inRaster) vectorOpCount++;
      }
    }
    const tooBigForVector =
      canRecord && !opts.forceVector && vectorOpCount > HUGE_OPS_THRESHOLD;

    // Before falling back to raster, BLOCK the download and ask the user
    // what to do (instead of silently producing a giant raster SVG).
    // `{ raster: true }` / `{ forceVector: true }` skip the prompt;
    // `{ silent: true }` keeps the legacy "warn-and-fallback" behavior.
    const willFallBackToRaster =
      !opts.raster && (!canRecord || tooBigForVector);

    if (willFallBackToRaster && !opts.silent && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      const reason = tooBigForVector
        ? `This sketch produced ${vectorOpCount.toLocaleString()} vector ops — too many to render as vector SVG cleanly (viewers crash above ~250k paths).`
        : `This sketch's renderer (likely WEBGL) can't be captured as vector. SVG would only contain a single embedded PNG.`;
      const ok = window.confirm(
        `[p5.export] SVG export problem\n\n` +
        `${reason}\n\n` +
        `Click OK to export a raster-only SVG anyway (a single <image> tag) — useful for archival.\n` +
        `Click Cancel to abort the download.\n\n` +
        `Tips:\n` +
        `  • Wrap expensive draws in beginRasterRegion()/endRasterRegion() for hybrid output.\n` +
        `  • saveSVG('out', { forceVector: true }) — force vector despite the size.\n` +
        `  • saveSVG('out', { silent: true })     — never prompt; matches old behavior.`
      );
      if (!ok) {
        console.info('[p5.export] saveSVG cancelled by user');
        return null;
      }
    }

    if (opts.raster || !canRecord || tooBigForVector) {
      const canvas = getCanvas(this);
      if (!canvas) throw new Error('[p5.export] saveSVG: no canvas found');
      if (tooBigForVector) {
        console.warn(`[p5.export] saveSVG: ${vectorOpCount.toLocaleString()} vector ops — falling back to raster.`);
      } else if (!canRecord && !opts.raster) {
        console.info('[p5.export] saveSVG: WebGL renderer detected — embedding canvas as raster <image> in SVG.');
      }
      markup = rasterSVG(canvas);
    } else {
      markup = replayToSVG(this, { outlineText: resolveTextOutline(this, opts) });
    }
    const blob = new Blob([markup], { type: 'image/svg+xml' });
    downloadBlob(blob, filename ? ensureExt(filename, 'svg') : defaultFilename('svg'));
    return blob;
  };

  /**
   * Return SVG markup without downloading. Native p5 requires a recorded
   * ShapeCollection; the legacy fallback accepts text-outline options.
   * @param {object} [opts]
   */
  fn.getSVG = function (opts = {}) {
    if (isShape(opts)) {
      if (!this.hasNativeSVG()) throw new Error('[p5.export] Native SVG export requires p5.js 2.4+.');
      return nativeGetSVG.call(this, opts);
    }
    if (this.hasNativeSVG()) {
      throw new Error('[p5.export] getSVG(record) requires a p5.ShapeCollection. Use buildShape() to record drawing commands.');
    }
    return this._p5ExportSVGRecorder
      ? replayToSVG(this, { outlineText: resolveTextOutline(this, opts) })
      : '';
  };

  /**
   * Choose how `text()` is exported to SVG:
   *   - 'outline' — convert glyphs to vector <path> outlines. Works for
   *     fonts loaded via loadFont() (system fonts have no outline data and
   *     fall back to <text>). Universal: renders identically everywhere,
   *     no font files needed, but the text is no longer editable as text.
   *   - 'text'    — emit editable <text> with font-family (default). The
   *     font must be present wherever the SVG is opened, or it falls back.
   *
   * Overridden per-call by `saveSVG(name, { outlineText: true/false })`.
   * @param {'outline'|'text'} mode
   */
  fn.setSVGTextMode = function (mode) {
    if (this._p5ExportSVGRecorder) {
      this._p5ExportSVGRecorder.textOutline = mode === 'outline';
    }
  };

  /**
   * Reset the SVG op log. Call this after, say, a transition so the next
   * `saveSVG()` only captures the new content. Frees memory too.
   */
  fn.clearSVGRecording = function () {
    if (this._p5ExportSVGRecorder) this._p5ExportSVGRecorder.clear();
  };

  /**
   * Mark the start of a region whose draw operations should be RASTERIZED
   * (embedded as a single PNG `<image>`) instead of replayed as vector in
   * the SVG. Useful for hybrid output: cheap geometry stays as editable
   * paths while expensive pattern fills / noise textures / 1000-shape
   * builds become a single image. Pair with `endRasterRegion()`.
   *
   * Example:
   *   function setup() {
   *     createCanvas(800, 800);
   *     beginRasterRegion();
   *     rectPattern(0, 0, 800, 800); // p5.pattern noiseGrad — many ops
   *     endRasterRegion();
   *     // subsequent geometry stays vector
   *   }
   */
  fn.beginRasterRegion = function () {
    if (this._p5ExportSVGRecorder) this._p5ExportSVGRecorder.ops.push([2, 'beginRaster']);
  };
  fn.endRasterRegion = function () {
    if (this._p5ExportSVGRecorder) this._p5ExportSVGRecorder.ops.push([2, 'endRaster']);
  };

  /**
   * Convenience helper: run a function inside a raster region.
   * `rasterize(() => { rectPattern(...); })` is shorthand for
   * `beginRasterRegion(); rectPattern(...); endRasterRegion();`.
   */
  fn.rasterize = function (fn) {
    this.beginRasterRegion();
    try { return fn.call(this); }
    finally { this.endRasterRegion(); }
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

  // Install the recorder RIGHT AFTER createCanvas runs so the rest of the
  // user's setup() — including background(), pattern fills, and any other
  // drawing — gets captured too. The earlier postsetup-only install missed
  // setup's content entirely, leaving the SVG with only what draw() drew.
  // p5 calls createCanvas internally if the user doesn't, so this catches
  // every sketch.
  //
  // We ALSO call wrapPatternPlugin here — once the renderer exists we know
  // p5.pattern is loaded (if it ever will be) and we can re-bind window
  // globals immediately. Doing it here (instead of in a lifecycle hook)
  // makes the p5 1.x compatibility path work without relying on the order
  // in which registerMethod-style hooks fire vs. user setup().
  const origCreateCanvas = fn.createCanvas;
  if (typeof origCreateCanvas === 'function') {
    fn.createCanvas = function (...args) {
      const result = origCreateCanvas.apply(this, args);
      this._p5ExportSVGRecorder = null;
      installRecorder(this);
      try { wrapPatternPlugin(p5, this); } catch (_) { /* p5.pattern not loaded; fine */ }
      return result;
    };
  }

  // Wrap text() so each call is bracketed in the op log with the state the
  // SVG exporter needs to reconstruct glyph outlines on demand (the actual
  // font object, size, alignment, and resolved fill/stroke). The inner
  // fillText/strokeText still record normally for the default <text> path;
  // in outline mode the replay emits paths and skips that bracket instead.
  // Capturing only references + a few numbers here keeps recording cheap —
  // the (relatively expensive) glyph tessellation happens lazily at export.
  const origText = fn.text;
  if (typeof origText === 'function') {
    fn.text = function (str, x, y, w, h) {
      const rec = this._p5ExportSVGRecorder;
      const r = this._renderer;
      if (!rec || !r || !r.states) return origText.apply(this, arguments);

      const s = r.states;
      // p5 2.0 stores textFont as a wrapper `{ font, family, size }`; the
      // actual p5.Font (or a plain family string) lives on `.font`.
      const fontObj = s.textFont && s.textFont.font;
      const meta = {
        str, x, y, w, h,
        font: fontObj,                    // p5.Font (outlineable) or a string
        textSize: s.textSize,
        textAlign: s.textAlign,
        textBaseline: s.textBaseline,
        textLeading: s.textLeading,
        rectMode: s.rectMode,
        strokeWeight: s.strokeWeight,
        hasStroke: !!(s.strokeColor && s.strokeSet),
        fill: null,
        stroke: null
      };
      rec.ops.push([5, 'textStart', meta]);
      let result;
      try {
        result = origText.apply(this, arguments);
        // Read the colors p5 actually applied to the context for this draw.
        meta.fill = this.drawingContext.fillStyle;
        if (meta.hasStroke) meta.stroke = this.drawingContext.strokeStyle;
      } finally {
        rec.ops.push([5, 'textEnd']);
      }
      return result;
    };
  }

  if (lifecycles && typeof lifecycles === 'object') {
    // Hook p5.pattern's drawing functions BEFORE user setup runs, so when
    // the sketch calls rectPattern/ellipsePattern/etc. our wrappers emit a
    // synthetic vector op into the recorder alongside the rasterized noise.
    // p5.pattern's <script defer> has executed by presetup; the wrap is
    // idempotent so re-running is harmless.
    const prevPresetup = lifecycles.presetup;
    lifecycles.presetup = function () {
      if (typeof prevPresetup === 'function') prevPresetup.call(this);
      // Pass the instance so wrapPatternPlugin can also overwrite the
      // global-mode bound window functions p5 cached at construction time.
      try { wrapPatternPlugin(p5, this); } catch (_) { /* p5.pattern not loaded; fine */ }
    };

    // Belt-and-suspenders: also try installing in postsetup in case some
    // edge case bypassed our createCanvas wrapper (e.g., user assigning
    // the renderer directly).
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
