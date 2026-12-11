import { chromium } from 'playwright';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createServer } from 'http';
import { readFile } from 'fs/promises';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = 5182;
// Pin the experimental native API independently of the legacy regression fixture.
const nativeP5 = process.env.P5_NATIVE_TEST_FILE
  ? await readFile(process.env.P5_NATIVE_TEST_FILE, 'utf8')
  : await (async () => {
    const result = await fetch('https://cdn.jsdelivr.net/npm/p5@2.4.0/lib/p5.min.js');
    if (!result.ok) throw new Error(`Could not load p5 2.4: ${result.status}`);
    return result.text();
  })();
const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, `http://${request.headers.host}`).pathname;
    if (pathname === '/') {
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end('<!doctype html><title>p5.export SVG regression</title>');
      return;
    }
    if (pathname === '/native-p5.js') {
      response.setHeader('content-type', 'text/javascript');
      response.end(nativeP5);
      return;
    }
    const file = resolve(repoRoot, `.${pathname}`);
    if (!file.startsWith(`${repoRoot}/`)) throw new Error('Invalid path');
    response.setHeader('content-type', 'text/javascript; charset=utf-8');
    response.end(await readFile(file));
  } catch (_) {
    response.statusCode = 404;
    response.end('Not found');
  }
});

let browser;
try {
  const baseURL = `http://127.0.0.1:${port}/`;
  await new Promise((resolveReady, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolveReady);
  });

  try {
    browser = await chromium.launch({
      headless: true,
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
        ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
        : {})
    });
  } catch (error) {
    const systemChrome = process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      : null;
    if (!systemChrome || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) throw error;
    browser = await chromium.launch({ headless: true, executablePath: systemChrome });
  }

  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(baseURL);
  await page.setContent(`
    <script src="/native-p5.js"></script>
    <script src="/dist/p5.export.min.js"></script>
    <script>
      function setup() { createCanvas(200, 200); noLoop(); }
      function draw() { background(255); fill('red'); circle(100, 100, 80); }
    </script>
  `);
  await page.waitForFunction(() => window.p5?.instance?.frameCount >= 1);
  const result = await page.evaluate(() => {
    const record = buildShape(() => { fill('blue'); rect(10, 20, 30, 40); });
    window.nativeTestRecord = record;
    const svg = getSVG(record);
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    return {
      native: hasNativeSVG(),
      valid: !doc.querySelector('parsererror'),
      rects: doc.querySelectorAll('rect').length
    };
  });
  if (!result.native || !result.valid || result.rects !== 1) {
    throw new Error(`Native shape serialization failed: ${JSON.stringify(result)}`);
  }
  const shapeDownload = page.waitForEvent('download');
  await page.evaluate(() => saveSVG(window.nativeTestRecord, 'shape.svg'));
  if ((await shapeDownload).suggestedFilename() !== 'shape.svg') throw new Error('Wrong shape filename');
  const before = await page.evaluate(() => frameCount);
  const frameDownload = page.waitForEvent('download');
  await page.evaluate(() => saveSVG('paused-frame'));
  const download = await frameDownload;
  if (download.suggestedFilename() !== 'paused-frame.svg') throw new Error('Wrong frame filename');
  const xml = await readFile(await download.path(), 'utf8');
  const frame = await page.evaluate(xml => {
    const doc = new DOMParser().parseFromString(xml, 'image/svg+xml');
    return { valid: !doc.querySelector('parsererror'), circles: doc.querySelectorAll('circle').length, count: frameCount, looping: isLooping() };
  }, xml);
  if (!frame.valid || frame.circles !== 1 || frame.count !== before + 1 || frame.looping) {
    throw new Error(`Paused frame export failed: ${JSON.stringify(frame)}`);
  }
  await page.selectOption('[data-el="imageFormat"]', 'svg');
  if (!await page.locator('[data-el="svgOutlineRow"]').isHidden()) throw new Error('Legacy outline option visible');
  const guiDownload = page.waitForEvent('download');
  await page.locator('[data-action="saveImage"]').click();
  await guiDownload;
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('PASS p5 2.4: native shape serialization/download, paused frame capture, GUI export');
} finally {
  if (browser) await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
