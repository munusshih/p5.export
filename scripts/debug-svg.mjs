/**
 * Standalone SVG debug harness.
 *
 * Reproduces what `replayToSVG` does in src/exporters/svg.js against a
 * synthetic op log that mimics what p5's trail-style demo records, then
 * writes the result to ../tmp/debug.svg. Lets us inspect the actual SVG
 * we'd be downloading WITHOUT round-tripping through a browser.
 */
import { JSDOM } from 'jsdom';
import { writeFileSync, mkdirSync, existsSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// 1) Set up a minimal DOM so canvas2svg has `document` available.
const { window } = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.window = window;
globalThis.document = window.document;
globalThis.XMLSerializer = window.XMLSerializer;
globalThis.SVGElement = window.SVGElement;

// 2) Pull in canvas2svg from node_modules — it's CommonJS so require-style.
const { default: C2SDefault, ...C2SModule } = await import('canvas2svg');
const C2S = C2SDefault || C2SModule.default || C2SModule;

// 3) Apply the SVG patches from our svg.js, copy-pasted verbatim.
let _c2sPatched = false;
function patchC2S() {
  if (_c2sPatched) return;
  _c2sPatched = true;

  C2S.prototype.setTransform = function (a, b, c, d, e, f) {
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
    const toCanvas = (ang) => {
      const lx = rx * Math.cos(ang); const ly = ry * Math.sin(ang);
      return { x: x + lx * cosR - ly * sinR, y: y + lx * sinR + ly * cosR };
    };
    const start = toCanvas(startAngle), end = toCanvas(endAngle);
    let diff = endAngle - startAngle; if (diff < 0) diff += TAU;
    const sweepFlag = ccw ? 0 : 1;
    const largeArcFlag = ccw ? (diff > Math.PI ? 0 : 1) : (diff > Math.PI ? 1 : 0);
    const rotDeg = rotation * 180 / Math.PI;
    this.lineTo(start.x, start.y);
    this.__addPathCommand('A ' + rx + ' ' + ry + ' ' + rotDeg + ' ' + largeArcFlag + ' ' + sweepFlag + ' ' + end.x + ' ' + end.y);
    this.__currentPosition = { x: end.x, y: end.y };
  };

  delete C2S.prototype.globalCompositeOperation;

  // The "defense in depth" hex normalization.
  const origApply = C2S.prototype.__applyStyleToCurrentElement;
  const HEX8 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;
  const hexToRgba = (v) => {
    if (typeof v !== 'string') return v;
    const m = HEX8.exec(v); if (!m) return v;
    const a = Math.round((parseInt(m[4], 16) / 255) * 1000) / 1000;
    return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})`;
  };
  C2S.prototype.__applyStyleToCurrentElement = function (type) {
    const origFill = this.fillStyle;
    const origStroke = this.strokeStyle;
    if (typeof origFill === 'string') this.fillStyle = hexToRgba(origFill);
    if (typeof origStroke === 'string') this.strokeStyle = hexToRgba(origStroke);
    try {
      return origApply.call(this, type);
    } finally {
      this.fillStyle = origFill;
      this.strokeStyle = origStroke;
    }
  };
}

function normalizeColorForC2S(value) {
  if (typeof value !== 'string') return value;
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
  if (!m) return value;
  const a = parseInt(m[4], 16) / 255;
  return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})`;
}

// 4) Build a synthetic op log mimicking the demo sketch over 5 frames.
//    Trail rect (fill 20,20,22,30) + bright circle each frame.
const W = 800, H = 500, PD = 2;
const ops = [];
function pushCall(name, ...args)  { ops.push([0, name, args]); }
function pushSet(name, value)     { ops.push([1, name, value]); }

// CRITICAL: faithfully reproduce p5's _setFill cache behavior. Only the
// FIRST frame's fill assignments are recorded — subsequent frames see the
// same value and p5 skips the assignment ("cache hit"), so no SET op
// reaches the recorder.
let cachedFill = '#FFFFFF';
let cachedStroke = '#000000';
function setFillCached(value) {
  if (value !== cachedFill) { pushSet('fillStyle', value); cachedFill = value; }
}
function setStrokeCached(value) {
  if (value !== cachedStroke) { pushSet('strokeStyle', value); cachedStroke = value; }
}

// Mimic the EXACT op log from the demo: trail rect uses fill(),
// circle/lines use stroke() (no fill). After frame 1, fillStyle is cached
// and never re-assigned.
for (let f = 0; f < 5; f++) {
  pushCall('setTransform', 1, 0, 0, 1, 0, 0);
  pushCall('scale', PD, PD);

  // Trail rect — fill(20, 20, 22, 30).
  setFillCached('#1414161e');
  pushCall('beginPath');
  pushCall('rect', 0, 0, W, H);
  pushCall('fill');

  // Stroked circle — fillStyle untouched, fill state empty.
  setStrokeCached('#ffc850');
  pushSet('lineWidth', 2);
  pushCall('beginPath');
  pushCall('ellipse', 100 + f * 60, H / 2, 30, 30, 0, 0, Math.PI * 2);
  pushCall('closePath');
  pushCall('stroke');

  // Stroked lines — fillStyle still untouched.
  setStrokeCached('#ff5078');
  pushCall('beginPath');
  pushCall('moveTo', 0, 0);
  pushCall('lineTo', 0, H);
  pushCall('stroke');
  pushCall('beginPath');
  pushCall('moveTo', 0, 0);
  pushCall('lineTo', W, 0);
  pushCall('stroke');
}

console.log('TOTAL OPS:', ops.length);
console.log('SETS:');
ops.filter(o => o[0] === 1).forEach((o, i) => console.log(` #${i}:`, o));
console.log('---');

// 5) Replay using the same logic as src/exporters/svg.js
patchC2S();
const c2s = new C2S(W, H);
c2s.setTransform(1, 0, 0, 1, 0, 0);
const inv = 1 / PD;
for (const op of ops) {
  try {
    if (op[0] === 0) {
      if (op[1] === 'setTransform') {
        const a = op[2];
        c2s.setTransform(a[0] * inv, a[1] * inv, a[2] * inv, a[3] * inv, a[4] * inv, a[5] * inv);
      } else {
        const fn = c2s[op[1]];
        if (typeof fn === 'function') fn.apply(c2s, op[2]);
      }
    } else {
      if (op[1] === 'fillStyle' || op[1] === 'strokeStyle') {
        c2s[op[1]] = normalizeColorForC2S(op[2]);
      } else {
        c2s[op[1]] = op[2];
      }
    }
  } catch (e) {
    console.error('replay op threw:', op, e.message);
  }
}

const markup = c2s.getSerializedSvg();

// 6) Write to disk for inspection.
const outDir = resolve(__dirname, '..', 'tmp');
if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
const outPath = join(outDir, 'debug.svg');
writeFileSync(outPath, markup);

// 7) Summarize the structure for the terminal.
const fillMatches = [...markup.matchAll(/<path[^>]*\bfill="([^"]+)"[^>]*\bfill-opacity="([^"]+)"/g)];
const standaloneFills = [...markup.matchAll(/<path[^>]*\bfill="([^"]+)"(?![^>]*\bfill-opacity)/g)];
const stray8 = markup.match(/#[0-9a-f]{8}\b/gi);
const gCount = (markup.match(/<g\b/g) || []).length;
const pathCount = (markup.match(/<path\b/g) || []).length;
const rectCount = (markup.match(/<rect\b/g) || []).length;

console.log('Wrote', outPath);
console.log('-- structure summary --');
console.log('  <g>     elements:', gCount);
console.log('  <path>  elements:', pathCount);
console.log('  <rect>  elements:', rectCount);
console.log('  stray 8-digit hex:', stray8 || 'none');
console.log('  fills WITH fill-opacity:', fillMatches.length,
  fillMatches.slice(0, 3).map((m) => `${m[1]} @ ${m[2]}`).join(' | '));
console.log('  fills WITHOUT fill-opacity:', standaloneFills.length,
  standaloneFills.slice(0, 3).map((m) => m[1]).join(' | '));
console.log('-- first 600 chars of markup --');
console.log(markup.slice(0, 600));
