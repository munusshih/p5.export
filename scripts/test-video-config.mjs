import assert from 'node:assert/strict';
import { applyRecordingScale, resolveBufferFps } from '../src/recording/config.js';

class FakeCanvas {
  constructor(width = 40, height = 24) {
    this.logicalWidth = width;
    this.logicalHeight = height;
    this.width = width;
    this.height = height;
  }
}

function makeSketch(targetFps, { legacy = false } = {}) {
  const sketch = {
    canvas: new FakeCanvas(),
    _pixelDensity: 1,
    _targetFrameRate: targetFps,
    pixelDensity(value) {
      if (value == null) return this._pixelDensity;
      this._pixelDensity = value;
      this.canvas.width = this.canvas.logicalWidth * value;
      this.canvas.height = this.canvas.logicalHeight * value;
      return this;
    },
    redraw() {}
  };
  if (!legacy) sketch.getTargetFrameRate = () => targetFps;
  return sketch;
}

const slowSketch = makeSketch(1);
assert.equal(resolveBufferFps(slowSketch), 1, 'defaults to the sketch target frame rate');

const legacySketch = makeSketch(2, { legacy: true });
assert.equal(resolveBufferFps(legacySketch), 2, 'supports the p5 1.x target frame-rate field');
assert.equal(resolveBufferFps(legacySketch, 12), 12, 'an explicit frame rate still wins');

const scaledSketch = makeSketch(1);
const restorePixelDensity = applyRecordingScale(scaledSketch, 2);
assert.deepEqual(
  [scaledSketch.canvas.width, scaledSketch.canvas.height],
  [80, 48],
  'scales the canvas before frame capture'
);
restorePixelDensity();
assert.equal(scaledSketch.pixelDensity(), 1, 'restores the original pixel density');
restorePixelDensity();
assert.equal(scaledSketch.pixelDensity(), 1, 'restoration is idempotent');

console.log('Video frame-rate and scale configuration passed.');
