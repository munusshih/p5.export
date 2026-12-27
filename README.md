# p5.export

<p align="center">
  <img src="https://raw.githubusercontent.com/munusshih/p5.export/main/p5.export.png" alt="p5.export panel previewing an animated p5.js sketch" width="900">
</p>

[![npm version](https://img.shields.io/npm/v/%40munusshih%2Fp5.export?logo=npm&color=cb3837)](https://www.npmjs.com/package/@munusshih/p5.export)
[![npm downloads](https://img.shields.io/npm/dm/%40munusshih%2Fp5.export?logo=npm)](https://www.npmjs.com/package/@munusshih/p5.export)
[![license](https://img.shields.io/npm/l/%40munusshih%2Fp5.export)](./LICENSE)
[![publish status](https://github.com/munusshih/p5.export/actions/workflows/publish-npm.yml/badge.svg?branch=main)](https://github.com/munusshih/p5.export/actions/workflows/publish-npm.yml)

A [p5.js](https://p5js.org) add-on for one-line exports — **PNG, JPG, WebP, animated WebP, GIF, MP4, WebM, SVG, PDF, STL, OBJ** — with an optional floating GUI panel.

Works with **p5.js 1.x and 2.x**. p5 is brought by you (CDN or bundler); this package only ships the add-on.

## Install

### Drop-in `<script>`

```html
<script src="https://unpkg.com/p5@latest/lib/p5.min.js"></script>
<script src="https://unpkg.com/@munusshih/p5.export@latest"></script>
<script src="sketch.js"></script>
```

`@latest` follows npm's current `latest` release. For a reproducible production
site, replace it with the exact version shown by the npm badge above, for
example:

```html
<script src="https://unpkg.com/@munusshih/p5.export@0.1.0-beta.8/dist/p5.export.min.js"></script>
```

### npm + bundler

```bash
npm install @munusshih/p5.export
```

```js
import 'p5';          // however you bring p5 onto the page
import '@munusshih/p5.export';   // auto-registers
```

This auto-registers even under bundlers: p5 2.x's ESM build never assigns
`window.p5`, so the add-on falls back to resolving `p5` as a module. For
**guaranteed registration order** (recommended for instance-mode sketches or
strict bundlers), register explicitly instead:

```js
import p5 from 'p5';
import { register } from '@munusshih/p5.export';

register(p5);   // before you create the sketch / define setup()
```

That's it. The GUI auto-mounts after `setup()` runs. Disable it with `window.p5ExportConfig = { autoGUI: false }` declared before this script loads, or remove it later with `removeExportGUI()`.

## API

Every export attaches to the p5 prototype, so the calls work like any other p5 function — global mode or instance mode.

### Images

```js
savePNG('artwork')            // 'artwork.png'
saveJPG('artwork', { quality: 0.9 })
saveWebP('artwork')
saveImage('png', 'artwork', { scale: 2 })   // any of png/jpg/webp/jpeg

// `scale` re-renders at 1×–4× pixelDensity. Trails / fade overlays are
// preserved by replaying the recorded draw history (no `redraw()` reset).
savePNG('big', { scale: 4 })
```

### Vector

```js
saveSVG('artwork')

savePDF('artwork')
savePDF('artwork', { scale: 2 })
```

On **p5.js 2.4+**, `saveSVG()` uses [p5's native SVG export](https://p5js.org/reference/p5/saveSVG/). It captures the next complete `draw()` frame, rather than accumulated canvas history. Paused sketches are redrawn once to complete the export. The GUI uses the same native export automatically. Native SVG support is experimental and follows p5's supported drawing features.

Native shape exports work too:

```js
const artwork = buildShape(() => {
  circle(100, 100, 80);
});
saveSVG(artwork, 'artwork.svg'); // export immediately
const markup = getSVG(artwork); // SVG string without downloading
```

`getSVG()` requires a recorded shape on p5.js 2.4+. On older p5 versions, the addon retains its Canvas2D replay exporter, including `getSVG()` without arguments. The legacy options and controls below apply only to that fallback.

The legacy exporter records Canvas2D drawing calls, including trails, gradients, and line dashes. WebGL uses raster-in-SVG and prompts before exporting unless `{ silent: true }` or `{ raster: true }` is passed. Use `{ forceVector: true }` to skip the legacy size threshold.

#### Legacy text and fonts (p5.js before 2.4)

By default `text()` is exported as **vector glyph outlines**, which render identically everywhere with no fonts installed. This is the default because fonts loaded via `loadFont()` are drawn by p5 in a way `canvas2svg` can't capture as `<text>` — they'd otherwise drop out of the SVG entirely. Outlining works for fonts loaded from an uncompressed `.ttf`/`.otf` (p5 can't read glyph data from `.woff2`); system/string fonts have no outline data and fall back to `<text>`.

Pass `{ outlineText: false }` to keep text as **editable `<text>`** instead (font-family reference; the font must be available wherever the SVG is opened, or it falls back).

```js
saveSVG('poster', { outlineText: false });  // per-call, keep editable <text>
setSVGTextMode('text');                      // make editable <text> the default for this sketch
// also: window.p5ExportConfig = { svgTextOutlines: false } before the sketch loads
```

In the export GUI, pick **SVG (vector)**; **Outline (vector)** is ticked by default — untick it for editable `<text>`. See `examples/fonts/` for a multi-typeface demo.

For dense sketches whose vector replay would balloon past 2 million ops, the export falls back to raster-in-SVG and asks the user to confirm. To force vector regardless of size, pass `{ forceVector: true }`.

#### Legacy hybrid SVG (p5.js before 2.4)

Mark expensive sections of your draw so they get rasterised inside the otherwise-vector SVG:

```js
function setup() {
  createCanvas(800, 800);
  // …vector shapes…
  beginRasterRegion();
  for (let i = 0; i < 8000; i++) {
    fill(random(255), random(255), random(255), 80);
    rect(random(width), random(height), 2, 2);
  }
  endRasterRegion();
  // …more vector shapes on top…
}
```

### Video (record once, export to multiple formats)

```js
// Starts immediately. By default, export timing follows the rate set by
// frameRate(), so a frameRate(1) sketch remains one frame per second.
const buffer = createVideoBuffer({ duration: 3 });

// Record a sharper 2× render. Set fps only when you intentionally want to
// override the sketch's target frame rate.
const hiResBuffer = createVideoBuffer({ duration: 3, scale: 2, fps: 30 });

// later, after the buffer auto-stops or you call `stopVideoBuffer()`:
await exportVideoBuffer(buffer, { format: 'mp4',  filename: 'clip' });
await exportVideoBuffer(buffer, { format: 'webm', filename: 'clip' });
await exportVideoBuffer(buffer, { format: 'webp', filename: 'clip' });  // animated WebP
await exportVideoBuffer(buffer, { format: 'gif',  filename: 'clip' });
```

Frames are captured in real RGBA at the sketch's target frame rate. Set `scale` from 1–4 to render the recording at that pixel density instead of enlarging the encoded pixels afterward. `exportVideoBuffer()` is re-callable on the same buffer — no re-recording — so users can pick the format they want from the GUI without losing the take.

You can also do a one-shot `recordVideo({ format: 'mp4', duration: 3, filename: 'clip' })` if you don't need the multi-format buffer.

### 3D meshes (STL / OBJ)

For ordinary WEBGL sketches, select **STL**, **STL (binary 3D)**, or **OBJ** in the GUI and export. The addon collects mesh geometry using p5's `buildGeometry()` and reports the triangle count.

```js
saveSTL('scene');                        // capture draw() as ASCII STL
saveSTL('scene', { binary: true });      // compact binary STL
saveOBJ('scene');
```

Automatic capture runs a synchronous geometry pass through `draw()` without advancing `frameCount` or changing loop state. It can execute your own animation updates or other side effects in `draw()` again. For stateful sketches, setup-only artwork, or a specific model, register an existing geometry or a drawing callback:

```js
const model = buildGeometry(() => sphere(50));
setExportGeometry(model);                // GUI exports this model
// Or register the mesh drawing instructions, separate from animation logic:
setExportGeometry(() => { box(50); translate(70, 0, 0); sphere(20); });
setExportGeometry(null);                 // return to automatic draw() capture

saveSTL(model, 'sphere.stl');             // explicit geometry still works
saveSTL(model, 'sphere', { binary: true });
saveOBJ(() => { sphere(50); }, 'sphere');
```

All mesh exports return a Blob with `geometryInfo` (vertex/triangle counts, bounds, skipped zero-area faces). Coordinates and units follow the sketch; STL is unitless. OBJ preserves available per-vertex UVs and normals. Empty meshes, invalid indices, non-finite coordinates, and malformed OBJ attributes are rejected before downloading. Zero-area triangles at primitive poles are skipped; this does not repair topology or guarantee a watertight printable solid.

**These are mesh exports:** materials, texture images, lighting, cameras, lines, and shader displacement are not baked into STL/OBJ. Use PNG or video for the rendered appearance. Asynchronous drawing callbacks and nested geometry capture are not supported. On older p5 versions without `buildGeometry()`, pass or register existing `{ vertices, faces }` geometry; the portable writers do not require native `saveStl`/`saveObj` methods.

### GUI

The panel auto-mounts post-setup. You can also drive it manually:

```js
createExportGUI({ title: 'my sketch', filename: 'artwork', collapsed: false });
removeExportGUI();
```

Drag from the header to move it. The two tabs (Image / Video) share the same compact form. The Video tab includes a 1×–4× recording scale and shows a low-res preview with a scrubbable timeline before you commit to encoding.

## Browser support

| Feature | Chrome | Firefox | Safari |
|---|---|---|---|
| PNG / JPG / WebP image | ✓ | ✓ | ✓ (WebP 16+) |
| SVG (native on p5.js 2.4+, replay on older versions) | ✓ | ✓ | ✓ |
| PDF | ✓ | ✓ | ✓ |
| GIF | ✓ | ✓ | ✓ |
| Animated WebP | ✓ | ✓ | ✓ (16+) |
| MP4 (WebCodecs / MediaRecorder) | ✓ | partial | partial |
| WebM (WebCodecs / MediaRecorder) | ✓ | ✓ | partial |
| STL / OBJ (p5 2.x WEBGL) | ✓ | ✓ | ✓ |

MP4 falls back to WebM automatically if the browser's `MediaRecorder` can't encode H.264.

## Notes

- **p5 1.x**: image, GIF, WebM/MP4, PDF, SVG, and the GUI all work. The SVG path uses a getter-based rebind on the prototype globals so `p5.pattern` and similar 1.x add-ons keep working through the recorder.
- **STL/OBJ** require a `p5.Geometry`, which only exists in p5 2.x's WEBGL renderer.
- The GUI's status row uses the `hidden` attribute, so empty messages take no vertical space.
- On p5.js before 2.4, the vector SVG recorder caps at 60 frames of draw history by default. Override with `setSVGRecordingFrames(n)` (use `Infinity` to keep everything; expect memory growth on long-running sketches). Native SVG export captures a single frame.

## Develop

```bash
npm install
npm run build           # writes dist/p5.export.js + dist/p5.export.min.js
npm run dev             # Vite dev server; opens the live GUI preview
npm run dev:gui         # explicitly open /test/manual/gui-preview.html
npm run test:sketches   # headless harness over examples/ — exports each format
npm run test:svg-path2d # p5 2.3+ vector primitive regression
npm run test:webp       # sanity test for the animated WebP encoder
npm run test:geometry   # validation, actual Three.js imports, GUI, five p5 versions
```

Every push to `main` finds the highest published `0.1.0-beta.N`, publishes the
next beta number, and assigns it to npm's `latest` tag. The workflow then reads
`@munusshih/p5.export@latest` back from npm and fails unless it matches the
version just published. Publishing uses npm Trusted Publishing (OIDC), with no
long-lived npm token. Configure the package's trusted publisher on npmjs.com
with these exact values:

- Provider: **GitHub Actions**
- Organization or user: **munusshih**
- Repository: **p5.export**
- Workflow filename: **publish-npm.yml**
- Environment: leave blank
- Allowed action: **npm publish**

The workflow filename is matched exactly by npm and lives at
`.github/workflows/publish-npm.yml`.

## License

[MIT](./LICENSE)
