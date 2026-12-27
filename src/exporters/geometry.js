import { isWebGL } from '../utils/canvas.js';
import { downloadBlob, ensureExt } from '../utils/download.js';
import { validateMesh, geometryInfo, writeSTL, writeOBJ } from './geometry-data.js';

function drawFunction(p) {
  if (typeof p.draw === 'function') return { callback: p.draw, receiver: p };
  if (p._isGlobal && typeof window !== 'undefined' && typeof window.draw === 'function') {
    return { callback: window.draw, receiver: window };
  }
  return null;
}

/** Collect geometry without clearing the visible canvas or replacing draw(). */
function buildExportGeometry(p, callback, receiver) {
  if (callback.constructor?.name === 'AsyncFunction') throw new Error('[p5.export] Geometry callbacks must be synchronous');
  if (!isWebGL(p) || typeof p.buildGeometry !== 'function') {
    throw new Error('[p5.export] Scene capture requires a WEBGL sketch with buildGeometry(). Pass an existing geometry on older p5 versions.');
  }
  const renderer = p._renderer;
  if (renderer.geometryBuilder) throw new Error('[p5.export] Finish the current buildGeometry() before exporting');
  const restored = [];
  let ownedBuilder;
  p.push();
  try {
    for (const name of ['background', 'clear']) {
      if (typeof renderer[name] !== 'function') continue;
      const descriptor = Object.getOwnPropertyDescriptor(renderer, name);
      Object.defineProperty(renderer, name, { configurable: true, writable: true, value() { return this; } });
      restored.push(() => descriptor ? Object.defineProperty(renderer, name, descriptor) : delete renderer[name]);
    }
    p.resetMatrix();
    return p.buildGeometry(() => {
      ownedBuilder = renderer.geometryBuilder;
      const result = callback.call(receiver);
      if (result && typeof result.then === 'function') throw new Error('[p5.export] Geometry callbacks must be synchronous');
    });
  } finally {
    // p5 leaves its builder active if a geometry callback throws.
    try {
      if (ownedBuilder && renderer.geometryBuilder === ownedBuilder && typeof renderer.endGeometry === 'function') {
        try { renderer.endGeometry(); } finally { renderer.geometryBuilder = undefined; }
      }
    } finally {
      for (const restore of restored.reverse()) restore();
      p.pop();
    }
  }
}

function resolveGeometry(p, source) {
  if (source && Array.isArray(source.vertices) && Array.isArray(source.faces)) return source;
  if (typeof source === 'function') return buildExportGeometry(p, source, p);
  if (source != null) throw new Error('[p5.export] Expected a geometry or a synchronous scene callback');
  const draw = drawFunction(p);
  if (!draw) throw new Error('[p5.export] No draw() scene to capture. Use setExportGeometry(geometryOrCallback) for setup-only artwork.');
  return buildExportGeometry(p, draw.callback, draw.receiver);
}

function saveGeometry(p, format, source, filename, opts) {
  if (typeof source === 'string' || source == null) {
    if (filename && typeof filename === 'object') opts = filename;
    filename = typeof source === 'string' ? source : typeof filename === 'string' ? filename : undefined;
    source = p._p5ExportGeometrySource;
  }
  const geometry = resolveGeometry(p, source);
  const mesh = validateMesh(geometry);
  const name = ensureExt(filename || 'sketch', format);
  const blob = format === 'stl' ? writeSTL(mesh, name, opts) : writeOBJ(mesh, geometry);
  blob.geometryInfo = geometryInfo(mesh);
  downloadBlob(blob, name);
  return blob;
}

export function attachGeometryExports(p5, fn) {
  /** Register an existing geometry or a pure scene callback for GUI exports. */
  fn.setExportGeometry = function (source) {
    if (source != null && typeof source !== 'function' && !(Array.isArray(source.vertices) && Array.isArray(source.faces))) {
      throw new Error('[p5.export] setExportGeometry expects a geometry, a synchronous callback, or null');
    }
    this._p5ExportGeometrySource = source;
    return this;
  };
  /** saveSTL(geometryOrCallback, filename, opts) or saveSTL(filename, opts). */
  fn.saveSTL = function (source, filename, opts = {}) {
    return saveGeometry(this, 'stl', source, filename, opts);
  };
  /** saveOBJ(geometryOrCallback, filename) or saveOBJ(filename). */
  fn.saveOBJ = function (source, filename) {
    return saveGeometry(this, 'obj', source, filename, {});
  };
}
