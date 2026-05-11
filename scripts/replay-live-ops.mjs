/**
 * Capture the LIVE op log from the demo, then replay it offline through our
 * exact replay logic. Isolates whether the bug is in capture or in replay.
 */
import { chromium } from 'playwright';
import { spawn } from 'child_process';
import { writeFileSync } from 'fs';
import { JSDOM } from 'jsdom';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
const __dirname = dirname(fileURLToPath(import.meta.url));

const vite = spawn('npx', ['vite', '--port', '5173'], {
  cwd: resolve(__dirname, '..'),
  stdio: ['ignore', 'pipe', 'pipe']
});
await new Promise((r) => setTimeout(r, 4000));

// 1) Capture live op log.
const browser = await chromium.launch();
const ctx = await browser.newContext({ deviceScaleFactor: 2 });
const page = await ctx.newPage();
await page.goto('http://localhost:5173/examples/index.html', { waitUntil: 'networkidle' });
await new Promise((r) => setTimeout(r, 600));
const ops = await page.evaluate(() => {
  const rec = window.p5.instance._p5ExportSVGRecorder;
  return rec.ops.map((op) => {
    // Serialize args so they cross the boundary.
    if (op[0] === 0) return [0, op[1], Array.from(op[2])];
    return [1, op[1], op[2]];
  });
});
await browser.close();
vite.kill();
console.log('Captured', ops.length, 'live ops');

// Dump first 6 ops + every SET op for inspection.
console.log('\nFirst 12 ops:');
ops.slice(0, 12).forEach((o, i) => console.log(' #' + i, JSON.stringify(o)));
console.log('\nAll SET ops:');
ops.filter((o) => o[0] === 1).forEach((o, i) => console.log(' #' + i, JSON.stringify(o)));

// 2) Replay offline.
const { window } = new JSDOM('<!doctype html>');
globalThis.window = window;
globalThis.document = window.document;
globalThis.XMLSerializer = window.XMLSerializer;
globalThis.SVGElement = window.SVGElement;

const { default: C2SDefault, ...C2SModule } = await import('canvas2svg');
const C2S = C2SDefault || C2SModule.default || C2SModule;

// Apply patches (verbatim copy from src/exporters/svg.js)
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
  delete C2S.prototype.globalCompositeOperation;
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

patchC2S();
const c2s = new C2S(800, 500);
c2s.setTransform(1, 0, 0, 1, 0, 0);
const inv = 1 / 2;
let i = 0;
for (const op of ops) {
  i++;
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
    console.error('threw on op', i, op, e.message);
    break;
  }
}

const markup = c2s.getSerializedSvg();
const outPath = resolve(__dirname, '..', 'tmp', 'live-replayed.svg');
writeFileSync(outPath, markup);

const fillOps = [...markup.matchAll(/fill-opacity="([\d.]+)"/g)].map((m) => parseFloat(m[1]));
const hex8 = markup.match(/#[0-9a-f]{8}\b/gi);
console.log('\nReplayed-offline SVG:');
console.log('  wrote', outPath, `(${markup.length} bytes)`);
console.log('  fill-opacity values (first 10):', fillOps.slice(0, 10));
console.log('  stray 8-digit hex:', hex8 || 'none');
console.log('  first 600 chars:', markup.slice(0, 600));
