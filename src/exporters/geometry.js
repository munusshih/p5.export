/**
 * WebGL geometry exports — STL and OBJ — leaning entirely on the native
 * p5.Geometry methods (`saveStl` / `saveObj`) shipped with p5 2.0.
 *
 * Why "lean"? p5 already implements the encoders correctly; re-rolling
 * them would only diverge from upstream. Our value here is:
 *   - surface them as top-level `saveSTL()` / `saveOBJ()` on the
 *     instance (consistent with the rest of the addon's API);
 *   - emit a clear error when called on a P2D sketch (no Geometry);
 *   - accept either a Geometry directly OR a `buildGeometry`-callback
 *     so users can describe the model inline without setting up scaffolding.
 *
 * Typical use:
 *   // 1) Build geometry once and export it
 *   const myModel = buildGeometry(() => sphere(50));
 *   saveSTL(myModel, 'sphere.stl');
 *
 *   // 2) Build + export in one call
 *   saveSTL(() => { sphere(50); cone(20, 40); }, 'scene.stl');
 *
 *   // 3) Same with binary STL (smaller file)
 *   saveSTL(myModel, 'sphere.stl', { binary: true });
 */
import { isWebGL } from '../utils/canvas.js';

function resolveGeometry(p, source) {
  // Already a Geometry-like object — has `vertices` + `faces` per p5 spec.
  if (source && Array.isArray(source.vertices) && Array.isArray(source.faces)) {
    return source;
  }
  // Build callback: use `buildGeometry` if available (p5 2.0).
  if (typeof source === 'function' && typeof p.buildGeometry === 'function') {
    return p.buildGeometry(source);
  }
  return null;
}

export function attachGeometryExports(p5, fn) {
  /**
   * Export a `p5.Geometry` (or a `buildGeometry`-style callback) as STL.
   * Only useful in WEBGL mode — calling this on a P2D sketch with no
   * geometry argument throws.
   *
   * @param {p5.Geometry|(() => void)} source
   * @param {string} [filename]
   * @param {{ binary?: boolean }} [opts]
   */
  fn.saveSTL = function (source, filename, opts = {}) {
    const geom = resolveGeometry(this, source);
    if (!geom || typeof geom.saveStl !== 'function') {
      const hint = isWebGL(this)
        ? 'Pass a p5.Geometry (from buildGeometry / loadModel) or a buildGeometry-style callback.'
        : 'STL is a 3D format; this sketch is P2D. Use a WEBGL renderer (createCanvas(w, h, WEBGL)) and pass a p5.Geometry.';
      throw new Error('[p5.export] saveSTL: no exportable geometry. ' + hint);
    }
    const name = filename || 'sketch.stl';
    geom.saveStl(name, { binary: !!opts.binary });
  };

  /**
   * Export a `p5.Geometry` (or a `buildGeometry`-style callback) as OBJ.
   *
   * @param {p5.Geometry|(() => void)} source
   * @param {string} [filename]
   */
  fn.saveOBJ = function (source, filename) {
    const geom = resolveGeometry(this, source);
    if (!geom || typeof geom.saveObj !== 'function') {
      const hint = isWebGL(this)
        ? 'Pass a p5.Geometry (from buildGeometry / loadModel) or a buildGeometry-style callback.'
        : 'OBJ is a 3D format; this sketch is P2D. Use a WEBGL renderer and pass a p5.Geometry.';
      throw new Error('[p5.export] saveOBJ: no exportable geometry. ' + hint);
    }
    const name = filename || 'sketch.obj';
    geom.saveObj(name);
  };
}
