/**
 * Spin up the actual examples/index.html demo in a headless Chromium,
 * let it run for ~1 second so the trail accumulates, call `saveSVG()`
 * from inside the page, and write the resulting blob to ../tmp/live.svg
 * for analysis. This is the actual SVG bytes a real browser produces —
 * not a simulation.
 */
import { chromium } from 'playwright';
import { spawn } from 'child_process';
import { writeFileSync, mkdirSync, existsSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { setTimeout as sleep } from 'timers/promises';

const __dirname = dirname(fileURLToPath(import.meta.url));

// 1) Start the Vite dev server in the background.
const vite = spawn('npx', ['vite', '--port', '5173'], {
  cwd: resolve(__dirname, '..'),
  stdio: ['ignore', 'pipe', 'pipe']
});
await new Promise((res) => {
  const onData = (chunk) => {
    if (chunk.toString().includes('Local:')) {
      vite.stdout.off('data', onData);
      res();
    }
  };
  vite.stdout.on('data', onData);
  setTimeout(res, 4000); // safety timeout
});

// 2) Launch headless Chromium and load the demo.
const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 1200, height: 800 },
  deviceScaleFactor: 2 // simulate retina
});
const page = await ctx.newPage();
page.on('console', (msg) => console.log('[browser]', msg.type(), msg.text()));
page.on('pageerror', (err) => console.error('[browser:error]', err.message));

await page.goto('http://localhost:5173/examples/index.html', { waitUntil: 'networkidle' });

// 3) Wait long enough for async setup (image load) + several draw frames.
await sleep(2500);

// 4) Inside the page, call saveSVG() but intercept the download to get the markup.
const { markup, recSnapshot } = await page.evaluate(() => {
  // Snapshot the recorder state RIGHT BEFORE saveSVG runs.
  const inst = window.p5 && window.p5.instance;
  const rec = inst && inst._p5ExportSVGRecorder;
  const sets = rec ? rec.ops.filter((o) => o[0] === 1) : [];
  const fillSets = sets.filter((o) => o[1] === 'fillStyle');
  const strokeSets = sets.filter((o) => o[1] === 'strokeStyle');
  const recSnapshot = {
    opCount: rec ? rec.ops.length : 0,
    fillStyleSets: fillSets.length,
    strokeStyleSets: strokeSets.length,
    distinctFillStyles: [...new Set(fillSets.map((o) => String(o[2])))],
    distinctStrokeStyles: [...new Set(strokeSets.map((o) => String(o[2])))]
  };

  return new Promise((resolve, reject) => {
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && this.href.startsWith('blob:')) {
        fetch(this.href).then((r) => r.text()).then((markup) => resolve({ markup, recSnapshot })).catch(reject);
        HTMLAnchorElement.prototype.click = origClick;
        return;
      }
      return origClick.call(this);
    };
    try {
      window.saveSVG('live');
    } catch (e) {
      reject(e);
    }
  });
});
console.log('recorder snapshot at saveSVG time:', JSON.stringify(recSnapshot, null, 2));

// 5) Save to disk.
const outDir = resolve(__dirname, '..', 'tmp');
if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
const outPath = resolve(outDir, 'live.svg');
writeFileSync(outPath, markup);
console.log('Wrote', outPath, `(${markup.length} bytes)`);

// 6) Structure summary.
const groups = (markup.match(/<g\b/g) || []).length;
const paths = (markup.match(/<path\b/g) || []).length;
const fillOps = [...markup.matchAll(/fill-opacity="([\d.]+)"/g)].map((m) => parseFloat(m[1]));
const strokeOps = [...markup.matchAll(/stroke-opacity="([\d.]+)"/g)].map((m) => parseFloat(m[1]));
const hex8 = markup.match(/#[0-9a-f]{8}\b/gi);
console.log('groups :', groups);
console.log('paths  :', paths);
console.log('fill-opacity values (first 8):', fillOps.slice(0, 8));
console.log('stroke-opacity values (first 8):', strokeOps.slice(0, 8));
console.log('stray 8-digit hex:', hex8 || 'none');
console.log('---first <g> with content---');
const firstFrame = markup.match(/<g transform[^>]*>[\s\S]*?<\/g>/);
console.log(firstFrame ? firstFrame[0].slice(0, 600) : 'no transformed group');

await browser.close();
vite.kill('SIGTERM');
