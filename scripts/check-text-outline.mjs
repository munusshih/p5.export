// One-off check: load the multi-font example, export the SVG both ways
// (default <text> and outline paths), and write both files to tmp/ so we
// can eyeball the difference and confirm outline mode emits <path> glyphs
// with no <text> font-family dependence.
import { chromium } from 'playwright';
import { spawn } from 'child_process';
import { writeFileSync, mkdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const outDir = resolve(repoRoot, 'tmp');
mkdirSync(outDir, { recursive: true });

const vite = spawn('npx', ['vite', '--port', '5179'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res) => {
  const onData = (c) => { if (c.toString().includes('Local:')) { vite.stdout.off('data', onData); res(); } };
  vite.stdout.on('data', onData);
  setTimeout(res, 4000);
});

const browser = await chromium.launch();
const page = await browser.newPage();
page.on('console', (m) => console.log('  [page]', m.text()));
page.on('pageerror', (e) => console.log('  [pageerror]', e.message));

await page.goto('http://localhost:5179/examples/fonts/index.html', { waitUntil: 'networkidle' });
// Wait until the async setup() has loaded fonts and drawn once.
await page.waitForFunction(() => {
  const inst = window.p5 && window.p5.instance;
  return inst && typeof inst.getSVG === 'function' && inst._setupDone;
}, { timeout: 15000 });
await page.waitForTimeout(500);

const { textSvg, outlineSvg } = await page.evaluate(() => {
  const p = window.p5.instance;
  return {
    textSvg: p.getSVG({ outlineText: false }),
    outlineSvg: p.getSVG({ outlineText: true })
  };
});

writeFileSync(resolve(outDir, 'fonts-text.svg'), textSvg);
writeFileSync(resolve(outDir, 'fonts-outline.svg'), outlineSvg);

const count = (s, re) => (s.match(re) || []).length;
console.log('\n--- default (<text>) mode ---');
console.log('  <text> elements :', count(textSvg, /<text\b/g));
console.log('  <path> elements :', count(textSvg, /<path\b/g));
console.log('  font-family refs:', count(textSvg, /font-family/g));
console.log('--- outline mode ---');
console.log('  <text> elements :', count(outlineSvg, /<text\b/g));
console.log('  <path> elements :', count(outlineSvg, /<path\b/g));
console.log('  font-family refs:', count(outlineSvg, /font-family/g));
console.log('\nWrote tmp/fonts-text.svg and tmp/fonts-outline.svg');

await browser.close();
vite.kill();
process.exit(0);
