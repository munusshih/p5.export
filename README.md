# p5.export

A [p5.js 2.0](https://p5js.org) addon for one-line exports — **PNG, JPG, WebP, SVG, PDF, GIF, WebM, MP4** — with an auto-mounted floating GUI. Drop one `<script>` tag in your HTML and write a normal p5 sketch; the panel appears on its own and every sketch gets new export functions on the prototype.

## The full demo, in two scripts

```html
<!doctype html>
<script src="https://cdn.jsdelivr.net/npm/p5.export/dist/p5.export.full.min.js"></script>
<script src="sketch.js"></script>
```

```js
// sketch.js — totally standard p5
function setup() {
  createCanvas(800, 500);
}

function draw() {
  background(20);
  circle(mouseX, mouseY, 50);
}
```

That's it. The bundled script includes p5.js itself and auto-mounts the export GUI after your `setup()` runs. No `createExportGUI()`, no `keyPressed()`, no CSS sidecar.

## Install

**Drop-in, p5 included** — one script, includes p5.js 2.x:

```html
<script src="https://cdn.jsdelivr.net/npm/p5.export/dist/p5.export.full.min.js"></script>
```

**Slim drop-in, bring your own p5:**

```html
<script src="https://cdn.jsdelivr.net/npm/p5@2.0.0/lib/p5.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/p5.export/dist/p5.export.min.js"></script>
```

**Via npm + a bundler:**

```bash
npm install p5.export
```

```js
import 'p5';          // your usual import
import 'p5.export';   // auto-registers against the global p5
```

## Disabling the auto-GUI

If you want to mount the panel yourself (or skip it entirely), set a global flag *before* the addon script loads:

```html
<script>window.p5Export = { autoGUI: false };</script>
<script src="…p5.export.full.min.js"></script>
```

Then call `createExportGUI({ title, filename, parent, collapsed })` manually whenever you want it, or use the export functions (`savePNG()`, `recordGIF()`, etc.) directly.

## API

All methods are added to the p5 prototype, so in **global mode** they're available as bare functions, and in **instance mode** as methods on `p`.

### Single-shot exports

| Function | What it does |
| --- | --- |
| `savePNG(filename?)` | Download canvas as PNG |
| `saveJPG(filename?, quality=0.92)` | Download canvas as JPEG |
| `saveWebP(filename?, quality=0.92)` | Download canvas as WebP |
| `saveSVG(filename?)` | True vector SVG of the current frame (P2D sketches). No mode-switching required. |
| `getSVG()` | Same as `saveSVG` but returns the serialized markup as a string instead of downloading |
| `savePDF(filename?, opts?)` | Single-page PDF via jsPDF |
| `saveImage(format, filename?, quality?)` | Generic image save |

### Recording

| Function | What it does |
| --- | --- |
| `recordGIF({ fps, duration, maxColors, filename, onProgress })` | Start a GIF recording. Returns a recorder; auto-stops when `duration` is reached. |
| `stopGIF()` | Stop the active GIF recording and download. |
| `recordVideo({ format, fps, bitsPerSecond, duration, filename })` | Start MediaRecorder-based capture. `format` is `'webm'` or `'mp4'`. |
| `recordWebM(opts?)` / `recordMP4(opts?)` | Shorthands. |
| `stopVideo()` | Stop the active recording and download. |

### GUI

A draggable panel with format dropdown, filename, duration / fps inputs, and Save / Record / Stop buttons. It auto-mounts in `postsetup`; the optional API is for customization:

```js
createExportGUI({
  title: 'Export',
  filename: 'mySketch',
  collapsed: false,
  parent: document.body
});  // idempotent — returns the existing panel if one is already mounted

removeExportGUI();  // tear it down
```

See `examples/` for the full demo.

## SVG (true vector, no mode switch)

Write a totally normal p5 sketch — no `SVG` constant, no `createCanvas(w, h, SVG)`, no separate library to install. When you call `saveSVG()`, the addon swaps p5's drawing context for [canvas2svg](https://github.com/gliffy/canvas2svg), replays `draw()` once into it, serializes the result, and downloads a real vector file.

```js
function setup() {
  createCanvas(800, 600);
}

function draw() {
  background(20);
  noFill(); stroke(255); strokeWeight(2);
  circle(mouseX, mouseY, 50);
}

function keyPressed() {
  if (key === 'S') saveSVG('art');           // real vector .svg
  if (key === 'G') console.log(getSVG());    // serialized markup string
}
```

**Caveats:**
- P2D sketches only. WebGL sketches throw a clear error from `saveSVG`.
- The snapshot re-runs `draw()` once into the SVG context, so sketches that build up state across many frames without clearing the background snapshot only the current frame's output.
- Pixel-level reads (`get()`, `pixels[]`) won't render into the SVG.

## Notes on formats

- **MP4** support depends on the browser's MediaRecorder: Safari supports it natively; Chromium-based browsers may fall back to WebM (a warning is logged).
- **GIF** encoding happens on the main thread via [gifenc](https://github.com/mattdesl/gifenc). Long recordings at high fps will allocate a lot of memory — drop `maxColors` or `fps` if needed.
- **PDF** is powered by jspdf (optional peer dep — installed only when you need it; loaded from `window.jspdf` on the drop-in path).
- **SVG** uses canvas2svg under the hood. P2D sketches only.

## Develop

```bash
npm install
npm run build    # produces dist/p5.export.js (ESM, slim)
                 #          dist/p5.export.min.js (UMD, slim, CSS inlined)
                 #          dist/p5.export.full.min.js (UMD + p5 bundled, drop-in)
npm run dev      # serves examples/index.html — run `npm run build` first
```

## License

MIT
