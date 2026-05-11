/**
 * Probe what the SVG recorder is ACTUALLY capturing for the demo sketch.
 * Dumps the first 60 ops and any unique fillStyle/strokeStyle values it saw.
 */
import { chromium } from 'playwright';
import { spawn } from 'child_process';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { setTimeout as sleep } from 'timers/promises';

const __dirname = dirname(fileURLToPath(import.meta.url));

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
const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
page.on('console', (msg) => console.log('[browser]', msg.text()));
await page.goto('http://localhost:5173/examples/index.html', { waitUntil: 'networkidle' });
await sleep(800);

const report = await page.evaluate(() => {
  const inst = window.p5 && window.p5.instance;
  const rec = inst && inst._p5ExportSVGRecorder;
  if (!rec) return { error: 'no recorder' };
  const ops = rec.ops;

  // CRITICAL: verify the proxy is actually in place on the renderer at THIS
  // exact moment. If something replaced renderer.drawingContext after our
  // install, fill assignments would bypass us.
  const renderer = inst._renderer;
  const liveCtx = renderer.drawingContext;
  const isProxy = liveCtx === rec.proxy;
  // Try setting fillStyle directly and see if our recorder picks it up.
  const beforeLen = rec.ops.length;
  liveCtx.fillStyle = '#deadbe7f'; // 8-digit hex test value
  const afterLen = rec.ops.length;
  const newOps = rec.ops.slice(beforeLen);
  // Also directly test going through p5's _setFill path.
  const beforeLen2 = rec.ops.length;
  renderer._setFill('#cafebabe'); // forces a cache miss
  const afterLen2 = rec.ops.length;
  const setFillOps = rec.ops.slice(beforeLen2);
  // What does p5 think drawingContext is currently?
  const instCtx = inst.drawingContext;
  const instIsProxy = instCtx === rec.proxy;
  // Collect every distinct fillStyle / strokeStyle / lineWidth value.
  const fillStyles = new Set();
  const strokeStyles = new Set();
  for (const op of ops) {
    if (op[0] === 1) {
      if (op[1] === 'fillStyle') fillStyles.add(String(op[2]));
      else if (op[1] === 'strokeStyle') strokeStyles.add(String(op[2]));
    }
  }
  // Also check what p5 stringifies the trail color to, NOW.
  const probeFill = (() => {
    const c = window.color(20, 20, 22, 30);
    return c.toString();
  })();
  return {
    opCount: ops.length,
    fillStyles: [...fillStyles],
    strokeStyles: [...strokeStyles],
    probeFill,
    isProxy_renderer: isProxy,
    isProxy_instance: instIsProxy,
    direct_setFillStyle_recorded: newOps,
    _setFill_recorded: setFillOps,
    pixelDensity: inst.pixelDensity(),
    p5Version: window.p5.VERSION
  };
});

console.log(JSON.stringify(report, null, 2));

await browser.close();
vite.kill('SIGTERM');
