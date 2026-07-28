/**
 * Regression test for p5 2.3+'s Path2D-based primitive renderer.
 *
 * Prior to the sidecar Path2D recorder, ctx.stroke(path) was logged with an
 * opaque native object (`{}`), producing an SVG with transforms but no rings.
 */
import { chromium } from 'playwright';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createServer } from 'http';
import { readFile } from 'fs/promises';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = 5181;
const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, `http://${request.headers.host}`).pathname;
    if (pathname === '/') {
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end('<!doctype html><title>p5.export SVG regression</title>');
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
  const path2DPage = await browser.newPage();
  const path2DErrors = [];
  path2DPage.on('pageerror', error => path2DErrors.push(error.message));

  await path2DPage.goto(baseURL);
  await path2DPage.setContent(`
    <script src="/node_modules/p5/lib/p5.js"></script>
    <script src="/dist/p5.export.min.js?path2d-regression"></script>
    <script>
      function setup() {
        createCanvas(400, 400);
        angleMode(DEGREES);
      }
      function draw() {
        background(245);
        translate(width / 2, height / 2);
        rotate(frameCount * 0.15);
        noFill();
        stroke(30, 80);
        strokeWeight(1.5);
        for (let i = 0; i < 36; i++) {
          rotate(10);
          const distance = 70 + sin(frameCount + i * 12) * 20;
          const size = 80 + cos(frameCount * 0.7 + i * 8) * 25;
          circle(distance, 0, size);
        }
        fill(30);
        noStroke();
        circle(0, 0, 8);
      }
    </script>
  `, { waitUntil: 'load' });

  await path2DPage.waitForFunction(() => (
    window.p5 && window.p5.instance &&
    window.p5.instance.frameCount >= 2 &&
    typeof window.getSVG === 'function'
  ));

  const path2DResult = await path2DPage.evaluate(async () => {
    const svg = window.getSVG();
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const paths = [...doc.querySelectorAll('path[d]')];
    const centerDot = paths.at(-1);
    const image = new Image();
    const imageURL = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    image.src = imageURL;
    await image.decode();
    const rendered = document.createElement('canvas');
    rendered.width = 400;
    rendered.height = 400;
    const renderedContext = rendered.getContext('2d');
    renderedContext.drawImage(image, 0, 0);
    const centerPixel = [...renderedContext.getImageData(200, 200, 1, 1).data];
    URL.revokeObjectURL(imageURL);
    return {
      version: window.p5.VERSION,
      pathCount: paths.length,
      parserError: doc.querySelector('parsererror')?.textContent || '',
      allHaveGeometry: paths.every(path => path.getAttribute('d').trim().length > 0),
      hasStroke: paths.some(path => path.getAttribute('stroke') !== 'none'),
      hasFill: paths.some(path => path.getAttribute('fill') !== 'none'),
      centerDot: centerDot && {
        d: centerDot.getAttribute('d'),
        arcCount: (centerDot.getAttribute('d').match(/\bA\b/g) || []).length,
        fill: centerDot.getAttribute('fill'),
        stroke: centerDot.getAttribute('stroke')
      },
      centerPixel
    };
  });

  if (path2DErrors.length) throw new Error(`Path2D browser errors:\n${path2DErrors.join('\n')}`);
  if (path2DResult.parserError) throw new Error(`Invalid Path2D SVG: ${path2DResult.parserError}`);
  if (path2DResult.pathCount !== 37) {
    throw new Error(`Expected 37 Path2D vector paths, got ${path2DResult.pathCount}`);
  }
  if (!path2DResult.allHaveGeometry || !path2DResult.hasStroke || !path2DResult.hasFill) {
    throw new Error(`Incomplete Path2D SVG geometry: ${JSON.stringify(path2DResult)}`);
  }
  if (
    !path2DResult.centerDot ||
    path2DResult.centerDot.arcCount !== 2 ||
    path2DResult.centerDot.fill === 'none' ||
    path2DResult.centerDot.stroke !== 'none' ||
    path2DResult.centerPixel[0] > 50 ||
    path2DResult.centerPixel[3] !== 255
  ) {
    throw new Error(`Center dot is not visibly filled: ${JSON.stringify({
      path: path2DResult.centerDot,
      pixel: path2DResult.centerPixel
    })}`);
  }

  // Exercise the original recorder path independently. This is how p5
  // primitives were rendered before the native Path2D transition, and it
  // remains available to sketches using drawingContext directly.
  const canvas2DPage = await browser.newPage();
  const canvas2DErrors = [];
  canvas2DPage.on('pageerror', error => canvas2DErrors.push(error.message));
  await canvas2DPage.goto(baseURL);
  await canvas2DPage.setContent(`
    <script src="/node_modules/p5/lib/p5.js"></script>
    <script src="/dist/p5.export.min.js?canvas2d-regression"></script>
    <script>
      function setup() {
        createCanvas(120, 100);
        background(245);
        noFill();
        stroke(20, 80, 160, 128);
        strokeWeight(3);

        // Classic Canvas2D path: no native Path2D argument.
        drawingContext.beginPath();
        drawingContext.ellipse(60, 50, 30, 20, Math.PI / 8, 0, TWO_PI);
        drawingContext.closePath();
        drawingContext.stroke();
        noLoop();
      }
    </script>
  `, { waitUntil: 'load' });

  await canvas2DPage.waitForFunction(() => (
    window.p5 && window.p5.instance &&
    window.p5.instance._setupDone &&
    typeof window.getSVG === 'function'
  ));

  const canvas2DResult = await canvas2DPage.evaluate(() => {
    const svg = window.getSVG();
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const paths = [...doc.querySelectorAll('path[d]')];
    return {
      pathCount: paths.length,
      parserError: doc.querySelector('parsererror')?.textContent || '',
      hasGeometry: paths.length === 1 && /\bA\b/.test(paths[0].getAttribute('d') || ''),
      hasStroke: paths.length === 1 && paths[0].getAttribute('stroke') !== 'none',
      hasRasterImage: !!doc.querySelector('image')
    };
  });

  if (canvas2DErrors.length) throw new Error(`Canvas2D browser errors:\n${canvas2DErrors.join('\n')}`);
  if (canvas2DResult.parserError) throw new Error(`Invalid Canvas2D SVG: ${canvas2DResult.parserError}`);
  if (
    canvas2DResult.pathCount !== 1 ||
    !canvas2DResult.hasGeometry ||
    !canvas2DResult.hasStroke ||
    canvas2DResult.hasRasterImage
  ) {
    throw new Error(`Incomplete classic Canvas2D SVG geometry: ${JSON.stringify(canvas2DResult)}`);
  }

  console.log(`PASS p5 ${path2DResult.version} Path2D: exported 36 rings + 1 visible center dot as 37 SVG paths`);
  console.log('PASS classic Canvas2D: exported ellipse as 1 SVG path');
} finally {
  if (browser) await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
