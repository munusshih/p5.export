import { chromium } from 'playwright';
import { spawn } from 'child_process';
import { writeFileSync, existsSync, mkdirSync } from 'fs';
import { setTimeout as sleep } from 'timers/promises';

// Standalone sanity test for the animated WebP encoder.
// Spins Vite, navigates to a same-origin page that imports the encoder
// module directly, runs an 8-frame synthetic gradient through it, and
// asserts the resulting blob is a valid animated WebP.

const vite = spawn('npx', ['vite', '--port', '5174'], {
  cwd: '/Users/munusshih/code/p5-export',
  stdio: ['ignore', 'pipe', 'pipe']
});
await new Promise((res) => {
  const onData = (chunk) => {
    if (chunk.toString().includes('Local:')) { vite.stdout.off('data', onData); res(); }
  };
  vite.stdout.on('data', onData);
  setTimeout(res, 4000);
});

if (!existsSync('/Users/munusshih/code/p5-export/tmp')) {
  mkdirSync('/Users/munusshih/code/p5-export/tmp', { recursive: true });
}
writeFileSync('/Users/munusshih/code/p5-export/tmp/webp-test.html', `<!doctype html><body><canvas id=c width=64 height=64></canvas>
<script type="module">
  import { encodeAnimatedWebP } from '/src/recording/webp.js';
  const W=64,H=64,N=8;
  const c = document.getElementById('c').getContext('2d');
  const frames = [];
  for (let i = 0; i < N; i++) {
    c.fillStyle = 'hsl(' + (i * 360 / N) + ', 80%, 50%)';
    c.fillRect(0, 0, W, H);
    const data = c.getImageData(0, 0, W, H).data;
    frames.push(new Uint8ClampedArray(data));
  }
  const blob = await encodeAnimatedWebP({ frames, width: W, height: H, fps: 8 }, { quality: 0.85 });
  const u8 = new Uint8Array(await blob.arrayBuffer());
  const magic = String.fromCharCode(u8[0],u8[1],u8[2],u8[3]) + '+' +
                String.fromCharCode(u8[8],u8[9],u8[10],u8[11]);
  const isVP8X = String.fromCharCode(u8[12],u8[13],u8[14],u8[15]) === 'VP8X';
  const animFlag = isVP8X ? (u8[20] & 0x02) === 0x02 : false;
  let bin = ''; for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  window.__webpResult = { size: u8.length, magic, isVP8X, animFlag, base64: btoa(bin) };
</script>`);

const browser = await chromium.launch();
const page = await browser.newPage();
page.on('pageerror', (e) => console.error('PAGEERR', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.error('CONSOLE.ERR', m.text()); });

await page.goto('http://localhost:5174/tmp/webp-test.html');
await sleep(2000);
const result = await page.evaluate(() => window.__webpResult);
if (!result) { console.error('encoder produced no result'); process.exit(1); }
console.log(`size: ${result.size}B  magic: ${JSON.stringify(result.magic)}  VP8X: ${result.isVP8X}  animFlag: ${result.animFlag}`);

writeFileSync('/Users/munusshih/code/p5-export/tmp/webp-encoder-test.webp', Buffer.from(result.base64, 'base64'));
console.log('wrote tmp/webp-encoder-test.webp');

const ok = result.magic === 'RIFF+WEBP' && result.isVP8X && result.animFlag && result.size > 200;
console.log(ok ? 'PASS' : 'FAIL');

await browser.close();
vite.kill('SIGTERM');
process.exit(ok ? 0 : 1);
