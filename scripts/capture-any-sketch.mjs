/**
 * Generic SVG capture for any sketch served by the dev server.
 *
 *   node scripts/capture-any-sketch.mjs <relative-url> [out-name]
 *
 * Example:
 *   node scripts/capture-any-sketch.mjs /examples/sketch2917606/index.html 2917606
 */
import { chromium } from 'playwright';
import { spawn } from 'child_process';
import { writeFileSync, mkdirSync, existsSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { setTimeout as sleep } from 'timers/promises';

const __dirname = dirname(fileURLToPath(import.meta.url));
const url = process.argv[2] || '/examples/index.html';
const outName = process.argv[3] || 'sketch';

const vite = spawn('npx', ['vite', '--port', '5173'], {
  cwd: resolve(__dirname, '..'),
  stdio: ['ignore', 'pipe', 'pipe']
});
await new Promise((res) => {
  const onData = (chunk) => {
    if (chunk.toString().includes('Local:')) { vite.stdout.off('data', onData); res(); }
  };
  vite.stdout.on('data', onData);
  setTimeout(res, 4000);
});

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1200, height: 1200 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
page.on('console', (msg) => console.log('[browser]', msg.type(), msg.text()));
page.on('pageerror', (err) => console.error('[pageerror]', err.message, err.stack ? '\n' + err.stack.split('\n').slice(0, 6).join('\n') : ''));
await page.goto(`http://localhost:5173${url}`, { waitUntil: 'networkidle' });

// Wait long enough for setup + ≥ several draw frames.
await sleep(3000);

const { markup, recSnapshot, err } = await page.evaluate(() => {
  const inst = window.p5 && window.p5.instance;
  if (!inst) return { err: 'no p5 instance' };
  const rec = inst._p5ExportSVGRecorder;
  const recSnapshot = rec ? {
    opCount: rec.ops.length,
    fillStyleSets: rec.ops.filter((o) => o[0] === 1 && o[1] === 'fillStyle').length,
    strokeStyleSets: rec.ops.filter((o) => o[0] === 1 && o[1] === 'strokeStyle').length,
    distinctFillStyles: [...new Set(rec.ops.filter((o) => o[0] === 1 && o[1] === 'fillStyle').map((o) => String(o[2])))].slice(0, 10),
    distinctCalls: [...new Set(rec.ops.filter((o) => o[0] === 0).map((o) => o[1]))]
  } : null;
  return new Promise((resolve) => {
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && this.href.startsWith('blob:')) {
        fetch(this.href).then((r) => r.text()).then((markup) => resolve({ markup, recSnapshot })).catch((e) => resolve({ err: e.message, recSnapshot }));
        HTMLAnchorElement.prototype.click = origClick;
        return;
      }
      return origClick.call(this);
    };
    try {
      window.saveSVG('out');
    } catch (e) {
      resolve({ err: e.message, recSnapshot });
    }
  });
});

console.log('\nrecorder snapshot:', JSON.stringify(recSnapshot, null, 2));
if (err) {
  console.error('error:', err);
} else {
  const outDir = resolve(__dirname, '..', 'tmp');
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
  const outPath = resolve(outDir, `${outName}.svg`);
  writeFileSync(outPath, markup);
  const groups = (markup.match(/<g\b/g) || []).length;
  const paths = (markup.match(/<path\b/g) || []).length;
  const rects = (markup.match(/<rect\b/g) || []).length;
  const ellipses = (markup.match(/<ellipse\b/g) || []).length;
  const images = (markup.match(/<image\b/g) || []).length;
  const fillOps = (markup.match(/fill-opacity=/g) || []).length;
  const strokeOps = (markup.match(/stroke-opacity=/g) || []).length;
  const blends = (markup.match(/mix-blend-mode/g) || []).length;
  const hex8 = markup.match(/#[0-9a-f]{8}\b/gi);
  console.log(`\nwrote ${outPath} (${(markup.length / 1024).toFixed(1)} kB)`);
  console.log(`  groups: ${groups}, paths: ${paths}, rects: ${rects}, ellipses: ${ellipses}, images: ${images}`);
  console.log(`  fill-opacity refs: ${fillOps}, stroke-opacity refs: ${strokeOps}, mix-blend-mode refs: ${blends}`);
  console.log(`  stray 8-digit hex: ${hex8 || 'none'}`);
}

await browser.close();
vite.kill('SIGTERM');
