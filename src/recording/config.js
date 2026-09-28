/**
 * Use the sketch's requested frame rate unless the caller explicitly asks
 * for a different export rate. `frameRate()` reports a rolling measured
 * value, which can briefly be zero or noisy, while `getTargetFrameRate()` is
 * the rate set by `frameRate(n)` and is therefore the value we want here.
 * p5 1.x exposes the same value as `_targetFrameRate` on older releases.
 */
export function resolveBufferFps(p, requestedFps) {
  let fps = requestedFps;
  if (fps == null && typeof p.getTargetFrameRate === 'function') {
    fps = p.getTargetFrameRate();
  }
  if (fps == null) fps = p._targetFrameRate;
  fps = Number(fps);
  return Number.isFinite(fps) && fps > 0 ? fps : 30;
}

/**
 * Switch the sketch to a requested recording pixel density and return an
 * idempotent restore callback. The buffer is constructed after this runs so
 * its frame dimensions reflect the scaled canvas.
 */
export function applyRecordingScale(p, scale) {
  const origPixelDensity = typeof p.pixelDensity === 'function' ? p.pixelDensity() : 1;
  const targetPixelDensity = Number(scale);
  const needsScale = Number.isFinite(targetPixelDensity)
    && targetPixelDensity > 0
    && targetPixelDensity !== origPixelDensity;

  if (!needsScale) return () => {};

  p.pixelDensity(targetPixelDensity);
  if (typeof p.redraw === 'function') p.redraw();

  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    p.pixelDensity(origPixelDensity);
    if (typeof p.redraw === 'function') p.redraw();
  };
}
