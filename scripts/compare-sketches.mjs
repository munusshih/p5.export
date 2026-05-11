/**
 * Visual comparison + export-coverage harness.
 *
 * For each sketch URL: load the page WITHOUT modifying its source. A
 * page.route() handler injects `<script src="/dist/p5.export.min.js">`
 * into the HTML response on the fly, so the test mirrors what a user
 * gets by adding a single script tag.
 *
 * For each sketch we capture:
 *   • <name>/canvas.png — live canvas snapshot
 *   • <name>/<format>.<status>.<ext> — saveImage/saveSVG outputs, where
 *     <status> is `ok` (file produced) or `fail.<reason>` (no file).
 *
 * Names are descriptive, not the upstream sketch IDs, so the report is
 * scannable at a glance.
 */
import { chromium } from 'playwright';
import { spawn } from 'child_process';
import { writeFileSync, mkdirSync, existsSync, readFileSync, rmSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { setTimeout as sleep } from 'timers/promises';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const outDir = resolve(repoRoot, 'tmp');
// Wipe stale outputs so each run is reproducible.
if (existsSync(outDir)) rmSync(outDir, { recursive: true });
mkdirSync(outDir, { recursive: true });

// [url, displayName, waitMs] — display name matches the folder name on disk.
const sketches = [
  ['/examples/index.html',                          'demo',                   2000],
  ['/examples/test.html',                           'self-tests',             3000],
  ['/examples/hybrid-test/index.html',              'hybrid-noise',           1500],
  ['/examples/snowy-mountains/index.html',          'snowy-mountains',        4000],
  ['/examples/cross-stitch/index.html',             'cross-stitch',           4000],
  ['/examples/brutalist-construction/index.html',   'brutalist-construction', 4000],
  ['/examples/julia-fractal/index.html',            'julia-fractal',          4000],
  ['/examples/flip-tokens/index.html',              'flip-tokens',            4000],
  ['/examples/hurricane-spiral/index.html',         'hurricane-spiral',       4000],
  ['/examples/particle-image/index.html',           'particle-image',         4000]
];

// Spin up Vite to serve the project.
const vite = spawn('npx', ['vite', '--port', '5173'], {
  cwd: repoRoot,
  stdio: ['ignore', 'pipe', 'pipe']
});
await new Promise((res) => {
  const onData = (chunk) => {
    if (chunk.toString().includes('Local:')) { vite.stdout.off('data', onData); res(); }
  };
  vite.stdout.on('data', onData);
  setTimeout(res, 4000);
});

// Read the bundle once — we'll string-inject it as a single <script>
// (using src= against the Vite dev server works too, but bundling-in
// guarantees the script is present even if the sketch has weird CSP).
const bundleTag = `<script src="/dist/p5.export.min.js"></script>`;

const browser = await chromium.launch();
const summary = []; // { name, status, formats: { png, jpg, webp, svg } }

// Intercept ONLY the test page itself (not subsequent assets); we read
// the original HTML, inject our bundle just inside <head>, and return.
function makeRouteHandler(pagePath) {
  return async (route) => {
    const fullUrl = route.request().url();
    // Only rewrite the navigation request (the .html document).
    if (route.request().resourceType() !== 'document') return route.continue();
    if (!fullUrl.endsWith(pagePath)) return route.continue();
    try {
      const r = await route.fetch();
      let body = await r.text();
      // Inject the bundle script as the FIRST child of <head>, so it
      // initializes before any of the sketch's own <script> tags. If
      // the page has no <head>, prepend a minimal one.
      if (/<head[^>]*>/i.test(body)) {
        body = body.replace(/<head([^>]*)>/i, `<head$1>${bundleTag}`);
      } else if (/<html[^>]*>/i.test(body)) {
        body = body.replace(/<html([^>]*)>/i, `<html$1><head>${bundleTag}</head>`);
      } else {
        body = `<head>${bundleTag}</head>` + body;
      }
      return route.fulfill({
        status: r.status(),
        headers: { ...r.headers(), 'content-type': 'text/html; charset=utf-8' },
        body
      });
    } catch (_) {
      return route.continue();
    }
  };
}

async function runOne(url, slug, waitMs) {
  console.log(`\n── ${slug} ──────────────`);
  const sketchDir = resolve(outDir, slug);
  mkdirSync(sketchDir, { recursive: true });

  const ctx = await browser.newContext({
    viewport: { width: 1200, height: 1200 },
    deviceScaleFactor: 2
  });
  await ctx.route('**/*.html', makeRouteHandler(url));
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push('console.error: ' + msg.text());
  });
  let crashed = false;
  page.on('crash', () => { crashed = true; });

  await page.goto(`http://localhost:5173${url}`, { waitUntil: 'networkidle' });
  await sleep(waitMs);

  // Sketch / library readiness snapshot.
  const env = await page.evaluate(() => {
    const inst = window.p5 && window.p5.instance;
    return {
      hasP5: !!window.p5,
      p5Version: window.p5 && window.p5.VERSION,
      hasInstance: !!inst,
      hasCanvas: !!document.querySelector('canvas'),
      hasSaveSVG: typeof window.saveSVG === 'function',
      hasSaveImage: typeof window.saveImage === 'function',
      hasSavePDF: typeof window.savePDF === 'function',
      registerAddonAvailable: !!(window.p5 && window.p5.registerAddon),
      recorder: !!(inst && inst._p5ExportSVGRecorder)
    };
  });
  console.log(`  p5: v${env.p5Version || '?'} | registerAddon: ${env.registerAddonAvailable ? 'yes' : 'NO (p5 1.x compat path)'} | recorder: ${env.recorder ? 'yes' : 'no'}`);

  const status = { name: slug, formats: {}, errors: pageErrors.slice(), env };

  // 1. Canvas snapshot.
  const canvasInfo = await page.evaluate(() => {
    const c = document.querySelector('canvas');
    if (!c) return null;
    return { dataUrl: c.toDataURL('image/png'), w: c.width, h: c.height };
  });
  if (canvasInfo) {
    const buf = Buffer.from(canvasInfo.dataUrl.split(',')[1], 'base64');
    writeFileSync(resolve(sketchDir, 'canvas.png'), buf);
    console.log(`  canvas.png   ${(buf.length / 1024).toFixed(1)} kB  (${canvasInfo.w}×${canvasInfo.h})`);
  } else {
    console.log('  no canvas found');
    status.errors.push('no canvas element');
  }

  // 2. Run each export format inside the page.
  // Intercept blob downloads so we get the bytes without filesystem dialogs.
  async function tryExport(callExpr) {
    return page.evaluate(({ callExpr }) => new Promise((resolve) => {
      const origClick = HTMLAnchorElement.prototype.click;
      let resolved = false;
      const settle = (v) => { if (!resolved) { resolved = true; resolve(v); } };
      const fromBlob = async (blob, filename) => {
        const buf = await blob.arrayBuffer();
        const u8 = new Uint8Array(buf);
        let binary = '';
        for (let i = 0; i < u8.length; i++) binary += String.fromCharCode(u8[i]);
        return { ok: true, mime: blob.type, base64: btoa(binary), filename };
      };
      HTMLAnchorElement.prototype.click = function () {
        if (!resolved && this.download && this.href.startsWith('blob:')) {
          fetch(this.href)
            .then((r) => r.blob())
            .then((blob) => fromBlob(blob, this.download).then(settle))
            .catch((e) => settle({ ok: false, err: 'fetch failed: ' + e.message }));
          HTMLAnchorElement.prototype.click = origClick;
          return;
        }
        return origClick.call(this);
      };
      try {
        // eslint-disable-next-line no-new-func
        const ret = new Function('return ' + callExpr)();
        // Async export — wait on the promise too.
        Promise.resolve(ret)
          .then((value) => {
            if (resolved) return;
            if (value && value instanceof Blob) {
              fromBlob(value, 'returned-blob').then(settle);
            }
          })
          .catch((e) => settle({ ok: false, err: 'export threw: ' + e.message }));
      } catch (e) {
        settle({ ok: false, err: e.message });
        return;
      }
      setTimeout(() => settle({ ok: false, err: 'timeout (no blob download)' }), 12000);
    }), { callExpr });
  }

  const exports = [
    { key: 'png',  ext: 'png',  callExpr: `window.saveImage && window.saveImage('png', 'out')` },
    { key: 'jpg',  ext: 'jpg',  callExpr: `window.saveImage && window.saveImage('jpg', 'out')` },
    { key: 'webp', ext: 'webp', callExpr: `window.saveImage && window.saveImage('webp', 'out')` },
    { key: 'svg',  ext: 'svg',  callExpr: `window.saveSVG && window.saveSVG('out')` }
  ];

  for (const e of exports) {
    const fnName = e.key === 'svg' ? 'saveSVG' : 'saveImage';
    const fnPresent = await page.evaluate((n) => typeof window[n] === 'function', fnName);
    if (!fnPresent) {
      status.formats[e.key] = { status: 'skip', reason: `${fnName} not defined` };
      console.log(`  ${e.key.padEnd(4)} SKIP — ${fnName} not on window`);
      continue;
    }
    const r = await tryExport(e.callExpr);
    if (r.ok && r.base64) {
      const buf = Buffer.from(r.base64, 'base64');
      const fileName = `${e.key}.ok.${e.ext}`;
      writeFileSync(resolve(sketchDir, fileName), buf);
      status.formats[e.key] = { status: 'ok', bytes: buf.length, mime: r.mime };
      const extra = e.key === 'svg' ? (() => {
        const t = buf.toString('utf8');
        const paths = (t.match(/<path\b/g) || []).length;
        const images = (t.match(/<image\b/g) || []).length;
        const patterns = (t.match(/<pattern\b/g) || []).length;
        return ` | paths:${paths} images:${images} patterns:${patterns}`;
      })() : '';
      console.log(`  ${e.key.padEnd(4)} OK   ${(buf.length / 1024).toFixed(1)} kB${extra}`);
    } else {
      const reason = (r.err || 'unknown').slice(0, 80);
      const fileName = `${e.key}.fail.txt`;
      writeFileSync(resolve(sketchDir, fileName), `reason: ${reason}\nerrors:\n${pageErrors.join('\n')}\n`);
      status.formats[e.key] = { status: 'fail', reason };
      console.log(`  ${e.key.padEnd(4)} FAIL — ${reason}`);
    }
  }

  // 3. Render the exported SVG (if any) to PNG so we can eyeball vs canvas.
  if (status.formats.svg && status.formats.svg.status === 'ok') {
    const svgMarkup = readFileSync(resolve(sketchDir, 'svg.ok.svg')).toString('utf8');
    await page.setContent(`<!doctype html><html><body style="margin:0">${svgMarkup}</body></html>`);
    await sleep(200);
    const png = await page.screenshot({ omitBackground: false, type: 'png' });
    writeFileSync(resolve(sketchDir, 'svg-rendered.png'), png);
  }

  if (pageErrors.length) {
    writeFileSync(resolve(sketchDir, 'page-errors.txt'), pageErrors.join('\n') + '\n');
    console.log(`  ⚠ ${pageErrors.length} page error(s) — see page-errors.txt`);
  }
  summary.push(status);

  try { await page.close(); } catch (_) {}
  try { await ctx.close(); } catch (_) {}
}

for (const [url, slug, waitMs] of sketches) {
  try {
    await runOne(url, slug, waitMs);
  } catch (err) {
    const sketchDir = resolve(outDir, slug);
    try { mkdirSync(sketchDir, { recursive: true }); } catch (_) {}
    writeFileSync(resolve(sketchDir, 'harness-error.txt'), String(err && err.stack || err));
    console.log(`  ✖ harness error: ${(err && err.message) || err}`);
    summary.push({ name: slug, formats: {}, errors: [String(err && err.message || err)], env: {} });
  }
}

await browser.close();
vite.kill('SIGTERM');

// Console summary table + machine-readable JSON.
console.log('\n── summary ──');
const lines = [
  ['sketch', 'p5', 'png', 'jpg', 'webp', 'svg(paths/imgs)', 'errors']
];
for (const s of summary) {
  const errs = s.errors.length ? `${s.errors.length}` : '';
  const cell = (k) => {
    const f = s.formats[k];
    if (!f) return '—';
    if (f.status === 'ok') return `ok ${(f.bytes/1024).toFixed(0)}k`;
    if (f.status === 'skip') return 'skip';
    return 'FAIL';
  };
  lines.push([
    s.name,
    s.env.p5Version || '?',
    cell('png'),
    cell('jpg'),
    cell('webp'),
    cell('svg'),
    errs
  ]);
}
const widths = lines[0].map((_, i) => Math.max(...lines.map((row) => String(row[i]).length)));
for (const row of lines) {
  console.log(row.map((c, i) => String(c).padEnd(widths[i])).join('  '));
}
writeFileSync(resolve(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(`\nFull summary at tmp/summary.json. Per-sketch artifacts under tmp/<name>/.`);
