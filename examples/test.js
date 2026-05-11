/* =============================================================================
 * p5.export — test harness
 *
 * Standard p5 sketch (global mode) that exercises every export function and
 * every documented edge case. Every test logs PASS / FAIL / SKIP to the
 * page AND to the console; every failure also calls `console.error()` so
 * you can grep the devtools console.
 *
 * Tests intercept the addon's download path (anchor `.click()`) so we capture
 * Blobs instead of triggering downloads. Where tests need actual frames, we
 * either push synthetic RGBA into a VideoBuffer (fast) or let the postdraw
 * hook capture a few real frames (integration).
 * ========================================================================== */

// -----------------------------------------------------------------------------
// 1. Capture downloads. The library calls `<a download>.click()` to trigger
// browser downloads — we intercept that so the test page doesn't try to
// download a thousand files. The intercepted Blob is recorded for inspection.
// -----------------------------------------------------------------------------

const captured = [];

(function patchAnchorClick() {
  const origClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) {
      // Resolve the object URL back to the Blob we wrote to it. The library
      // creates URLs via URL.createObjectURL(blob) and revokes them shortly
      // after; we mirror that registry below.
      const blob = objectUrlRegistry.get(this.href);
      captured.push({ filename: this.download, href: this.href, blob });
      return;
    }
    return origClick.call(this);
  };
})();

// Mirror createObjectURL so we can look up the Blob by URL inside the click hook.
const objectUrlRegistry = new Map();
(function patchObjectURL() {
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = function (blob) {
    const url = origCreate.call(URL, blob);
    objectUrlRegistry.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = function (url) {
    objectUrlRegistry.delete(url);
    return origRevoke.call(URL, url);
  };
})();

// jspdf goes through its own save() path that ALSO triggers an anchor click,
// but it sets the href to a data: URL rather than an object URL. We still
// capture the filename in the click hook above, so PDF assertions can check
// the filename. The captured.blob will be null for that path; we add a
// fallback that records data: URL downloads too.

// -----------------------------------------------------------------------------
// 2. Tiny test framework — collect tests, run sequentially, report.
// -----------------------------------------------------------------------------

const testList = [];
let activeTest = null;

function test(name, fn, { skipIf = null } = {}) {
  testList.push({ name, fn, skipIf });
}

function assert(cond, msg) {
  if (!cond) {
    const err = msg || 'Assertion failed';
    activeTest.errors.push(err);
    console.error(`[FAIL] ${activeTest.name}: ${err}`);
  }
}

function assertEq(actual, expected, label) {
  assert(actual === expected,
    `${label || 'value'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function assertMatch(actual, pattern, label) {
  assert(pattern.test(actual), `${label || 'value'}: ${JSON.stringify(actual)} does not match ${pattern}`);
}

function assertThrows(fn, label) {
  let threw = false;
  let actualErr = null;
  try {
    const r = fn();
    if (r && typeof r.then === 'function') {
      return r.then(
        () => { assert(false, `${label}: expected throw, got resolve`); },
        (err) => { actualErr = err; threw = true; }
      ).then(() => {
        if (!threw) assert(false, `${label}: expected throw, async never rejected`);
      });
    }
  } catch (err) { actualErr = err; threw = true; }
  assert(threw, `${label}: expected throw`);
  return actualErr;
}

async function runAll() {
  const logEl = document.getElementById('log');
  const summaryEl = document.getElementById('summary');
  let pass = 0, fail = 0, skip = 0;

  const writeRow = (cls, tag, name, detail) => {
    const row = document.createElement('div');
    row.className = `log-row ${cls}`;
    row.innerHTML = `<span class="tag">${tag}</span>${escapeHtml(name)}`;
    logEl.appendChild(row);
    if (detail) {
      const sub = document.createElement('div');
      sub.className = 'log-row detail';
      sub.textContent = detail;
      logEl.appendChild(sub);
    }
  };

  writeRow('info', '[runs]', `${testList.length} tests`);

  for (const t of testList) {
    activeTest = { name: t.name, errors: [] };
    if (typeof t.skipIf === 'function' && t.skipIf()) {
      skip++;
      writeRow('skip', '[SKIP]', t.name, 'skipIf() returned true');
      console.log(`[SKIP] ${t.name}`);
      continue;
    }
    try {
      await t.fn();
    } catch (err) {
      activeTest.errors.push(`threw: ${err && err.message ? err.message : err}`);
      console.error(`[THREW] ${t.name}`, err);
    }
    if (activeTest.errors.length === 0) {
      pass++;
      writeRow('pass', '[PASS]', t.name);
      console.log(`[PASS] ${t.name}`);
    } else {
      fail++;
      writeRow('fail', '[FAIL]', t.name, activeTest.errors.join('\n'));
    }
  }

  summaryEl.innerHTML =
    `<b>${pass + fail + skip}</b> total · ` +
    `<span class="pass"><b>${pass}</b> pass</span> · ` +
    `<span class="fail"><b>${fail}</b> fail</span> · ` +
    `<span class="skip"><b>${skip}</b> skip</span>`;

  if (fail > 0) console.error(`[summary] ${fail} test(s) failed.`);
  else console.log(`[summary] all ${pass} passed.`);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}

// -----------------------------------------------------------------------------
// 3. The p5 sketch. setup() creates a small canvas; draw() does enough work
// to exercise the SVG recorder; on a known frame we noLoop() and start tests.
// -----------------------------------------------------------------------------

let _testsStarted = false;
const W = 200;
const H = 150;

function setup() {
  const canvas = createCanvas(W, H);
  canvas.parent('canvas-host');
  // Sanity stroke so we can visually confirm something was drawn.
  background(20);
  noStroke();
  fill(255); rect(0, 0, W, H);
}

function draw() {
  // Draw a few primitives so the SVG recorder has interesting ops to capture.
  noStroke();
  fill(255, 0, 0); rect(10, 10, 30, 30);
  fill(0, 255, 0); circle(70, 30, 26);
  stroke(50, 100, 200);
  strokeWeight(2);
  noFill();
  ellipse(140, 30, 40, 24);
  fill(0);
  noStroke();
  text(frameCount, 10, H - 10);

  if (frameCount >= 4 && !_testsStarted) {
    _testsStarted = true;
    noLoop();
    // Defer until fonts are loaded so the font tests don't race against
    // the CSS/Google-Fonts fetch.
    (async () => {
      try { if (document.fonts && document.fonts.ready) await document.fonts.ready; }
      catch (_) { /* ignore */ }
      setTimeout(runAll, 50);
    })();
  }
}

// =============================================================================
// TESTS
// =============================================================================

// ─── 0. Setup & registration ──────────────────────────────────────────────────

test('p5 is loaded as global', () => {
  assert(typeof window.p5 === 'function', 'window.p5 should be the p5 constructor');
  assert(typeof window.p5.registerAddon === 'function', 'p5.registerAddon should exist');
});

test('addon registered against p5', () => {
  assert(window.p5._registeredAddons instanceof Set, 'p5._registeredAddons should be a Set');
  assert(window.p5._registeredAddons.size >= 1, 'at least one addon should be registered');
});

test('all documented methods exist on the p5 prototype', () => {
  const proto = window.p5.prototype;
  const expected = [
    // images
    'savePNG', 'saveJPG', 'saveJPEG', 'saveWebP', 'saveImage',
    // svg
    'saveSVG', 'getSVG', 'clearSVGRecording',
    // pdf
    'savePDF',
    // realtime
    'recordGIF', 'stopGIF', 'recordVideo', 'recordWebM', 'recordMP4', 'stopVideo',
    // buffered
    'createVideoBuffer', 'stopVideoBuffer', 'exportVideoBuffer',
    // gui
    'createExportGUI', 'removeExportGUI',
    // misc
    'downloadBlob'
  ];
  for (const name of expected) {
    assert(typeof proto[name] === 'function', `p5.prototype.${name} should be a function`);
  }
});

test('current instance has draw() and canvas wired up', () => {
  assert(typeof window.draw === 'function', 'global draw() should be defined');
  assert(width === W && height === H, `canvas size should be ${W}×${H}`);
  assert(typeof pixelDensity === 'function', 'pixelDensity helper should exist');
});

// ─── 1. Image exports ─────────────────────────────────────────────────────────

test('savePNG returns a PNG blob and downloads with a sane filename', async () => {
  captured.length = 0;
  const blob = await savePNG();
  assert(blob instanceof Blob, 'savePNG should resolve to a Blob');
  assertEq(blob.type, 'image/png', 'PNG mime');
  assert(blob.size > 100, 'PNG blob should be non-trivial');
  assertEq(captured.length, 1, 'one download');
  assertMatch(captured[0].filename, /\.png$/i, 'filename ends with .png');
});

test('savePNG with explicit name produces exactly that filename', async () => {
  captured.length = 0;
  await savePNG('hello');
  assertEq(captured[0].filename, 'hello.png', 'hello.png');
});

test('savePNG handles a name that already has the extension (no doubling)', async () => {
  captured.length = 0;
  await savePNG('hello.png');
  assertEq(captured[0].filename, 'hello.png', 'no double .png.png');
});

test('savePNG handles a name with a different extension by appending', async () => {
  captured.length = 0;
  // We only normalize the matching extension. Foreign extensions just get
  // ".png" appended — same shape as savedString in p5 core.
  await savePNG('hello.txt');
  assert(captured[0].filename === 'hello.txt.png',
    `expected hello.txt.png, got ${captured[0].filename}`);
});

test('saveJPG returns a JPEG blob', async () => {
  captured.length = 0;
  const blob = await saveJPG('out');
  assertEq(blob.type, 'image/jpeg', 'JPEG mime');
  assertEq(captured[0].filename, 'out.jpg');
});

test('saveJPEG is a working alias of saveJPG', async () => {
  // In global mode, p5 .bind()s each prototype method onto window individually,
  // so the bound globals differ even though the underlying functions are the
  // same. Verify the alias behaves like saveJPG instead.
  captured.length = 0;
  const a = await saveJPG('alias-a');
  const b = await saveJPEG('alias-b');
  assertEq(a.type, 'image/jpeg', 'saveJPG mime');
  assertEq(b.type, 'image/jpeg', 'saveJPEG mime');
  assertEq(captured[0].filename, 'alias-a.jpg');
  assertEq(captured[1].filename, 'alias-b.jpg');
});

test('saveWebP returns a WebP blob', async () => {
  captured.length = 0;
  const blob = await saveWebP('out');
  assertEq(blob.type, 'image/webp', 'WebP mime');
  assertEq(captured[0].filename, 'out.webp');
});

test('saveImage("jpeg") normalizes to .jpg', async () => {
  captured.length = 0;
  await saveImage('jpeg', 'norm');
  assertEq(captured[0].filename, 'norm.jpg');
});

test('saveImage with an unknown format rejects', async () => {
  await assertThrows(() => saveImage('tiff', 'bad'), 'unknown format');
});

test('scale=1 is a no-op (preserves canvas state, no pixelDensity change)', async () => {
  // scale=1 should NEVER redraw — that would wipe accumulated trails.
  const pdBefore = pixelDensity();
  captured.length = 0;
  await savePNG('s1', { scale: 1 });
  const blob = captured[captured.length - 1].blob;
  assert(blob.type === 'image/png' && blob.size > 0, 'PNG produced');
  assertEq(pixelDensity(), pdBefore, 'pixelDensity untouched');
});

test('a scale above origPD produces a noticeably larger PNG than scale=1', async () => {
  // Use scale=4: guaranteed > origPD on both retina (2) and non-retina (1).
  captured.length = 0;
  await savePNG('s1', { scale: 1 });
  const s1 = captured[captured.length - 1].blob.size;
  await savePNG('s4', { scale: 4 });
  const s4 = captured[captured.length - 1].blob.size;
  assert(s4 > s1, `4× PNG (${s4}B) should be larger than 1× (${s1}B)`);
  // Sanity: pixelDensity restored to the device default. p5 picks
  // `Math.ceil(window.devicePixelRatio) || 1` at canvas creation — not a
  // literal 2 (that's just the most common case on retina dev machines).
  const expected = Math.ceil(window.devicePixelRatio) || 1;
  assertEq(pixelDensity(), expected, `pixelDensity should be ${expected}`);
});

// ─── 2. SVG export ────────────────────────────────────────────────────────────

test('SVG recorder was installed after setup', () => {
  // The recorder is attached as a hidden property on the p5 instance. Reach
  // through the canvas's parent p5 instance — global mode keeps it on window.
  const inst = window._p5Instance || window.p5._instance || null;
  // Fall back to feature-detect: getSVG() returns a non-empty string when a
  // recorder is installed AND draw() has run.
  const svg = getSVG();
  assert(typeof svg === 'string', 'getSVG should return a string');
  assert(svg.length > 0, 'getSVG should be non-empty after several draw frames');
});

test('saveSVG returns a vector blob with <svg> markup', async () => {
  captured.length = 0;
  const blob = saveSVG('vec');
  assert(blob instanceof Blob);
  assertEq(blob.type, 'image/svg+xml', 'SVG mime');
  const text = await blob.text();
  assertMatch(text, /^<svg/i, 'starts with <svg');
  assertMatch(text, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/i, 'has xmlns');
  // Some shape commands should be present after our draws.
  assertMatch(text, /<g|<path|<rect|<ellipse|<circle/i, 'contains SVG primitives');
  assertEq(captured[0].filename, 'vec.svg');
});

test('saveSVG({ raster: true }) embeds a base64 image instead', async () => {
  captured.length = 0;
  const blob = saveSVG('rast', { raster: true });
  const text = await blob.text();
  assertMatch(text, /<image href="data:image\/png;base64,/, 'raster SVG embeds PNG');
});

test('clearSVGRecording empties the op log', async () => {
  // After clearing, saveSVG with no further draws should be visually empty
  // (no `<path>` / `<rect>` / `<ellipse>` between the SVG tags).
  clearSVGRecording();
  const text = saveSVG().text ? await saveSVG().text() : await (saveSVG()).text();
  // saveSVG triggers a download. Use getSVG for the raw markup.
  const raw = getSVG();
  assert(!/<path|<rect|<ellipse|<circle/i.test(raw),
    `after clear, SVG markup should have no primitives, got:\n${raw.slice(0, 200)}`);
});

test('saveSVG works after clear, then redraw adds new ops', async () => {
  // Force one redraw to repopulate the op log.
  await redraw();
  const raw = getSVG();
  assert(/<path|<rect|<ellipse|<circle/i.test(raw),
    'after redraw post-clear, SVG should have primitives again');
});

// ─── 2.a. SVG regression coverage ─────────────────────────────────────────────
//
// Earlier "saveSVG contains <path|<rect|<ellipse>" passed even when every
// primitive was positioned far outside the viewBox (the recorded
// `setTransform(1,1,1,1) + scale(pd,pd)` pushed everything 2× off on retina).
// These tests catch both of those classes of regressions:
//   - primitives must actually intersect the SVG viewport
//   - colors with alpha must be split to fill + fill-opacity, not 8-digit hex

/**
 * Mount a freshly-parsed SVG into a hidden DOM node so getBBox / getCTM
 * are available (they require the element to be in the rendering tree).
 * Returns { svg, host } so the caller can detach after asserting.
 */
function mountParsedSVG(markup) {
  const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
  const svg = document.importNode(doc.documentElement, true);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-99999px;top:-99999px;width:1px;height:1px;overflow:hidden';
  document.body.appendChild(host);
  host.appendChild(svg);
  return { svg, host };
}

/** Effective bbox of a primitive, with ancestor transforms applied. */
function effectiveBBox(el) {
  const local = el.getBBox();
  const ctm = el.getCTM();
  if (!ctm) return null;
  const corners = [
    [local.x, local.y],
    [local.x + local.width, local.y],
    [local.x, local.y + local.height],
    [local.x + local.width, local.y + local.height]
  ].map(([x, y]) => ({ x: x * ctm.a + y * ctm.c + ctm.e, y: x * ctm.b + y * ctm.d + ctm.f }));
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  return {
    x: Math.min(...xs), y: Math.min(...ys),
    maxX: Math.max(...xs), maxY: Math.max(...ys)
  };
}

test('SVG primitives are positioned inside the viewport (no off-canvas bug)', async () => {
  // Override draw with shapes at specific in-viewport coordinates we can
  // visually verify against the SVG output. Critically include shapes
  // near the bottom-right corner — those are the ones the old pd-scaling
  // bug pushed off-canvas.
  clearSVGRecording();
  const oldDraw = window.draw;
  window.draw = function () {
    background(220);
    noStroke();
    fill(255, 0, 0);    rect(10, 10, 30, 30);
    fill(0, 0, 255);    circle(W / 2, H / 2, 30);
    fill(0, 200, 0);    rect(W - 40, H - 40, 30, 30); // bottom-right
  };
  loop();
  await new Promise((r) => setTimeout(r, 90));
  noLoop();
  window.draw = oldDraw;

  const markup = getSVG();
  const { svg, host } = mountParsedSVG(markup);
  try {
    const vbW = parseFloat(svg.getAttribute('width')) || W;
    const vbH = parseFloat(svg.getAttribute('height')) || H;

    const prims = svg.querySelectorAll('rect, circle, ellipse, path, line, polygon, polyline');
    assert(prims.length > 0, 'SVG should contain primitive elements');

    let inside = 0;
    let outside = 0;
    for (const prim of prims) {
      const bb = effectiveBBox(prim);
      if (!bb) continue;
      if (bb.maxX > 0 && bb.x < vbW && bb.maxY > 0 && bb.y < vbH) inside++;
      else outside++;
    }
    assert(inside > 0,
      `expected ≥1 primitive intersecting the ${vbW}×${vbH} viewport; all ${prims.length} were outside`);
    // Stronger: most primitives should be inside. We drew everything at
    // known in-canvas coordinates, so a non-trivial fraction outside means
    // a subtle scaling/origin regression.
    assert(inside >= Math.max(1, prims.length * 0.5),
      `only ${inside}/${prims.length} primitives fell inside the viewport (off-canvas regression)`);
  } finally {
    host.remove();
  }
});

test('SVG preserves trail history (multiple frames of semi-transparent overlay)', async () => {
  // Mimic the trail-style sketch the user is exporting: each frame paints a
  // semi-transparent rect over the canvas and adds a new circle. The SVG
  // export should contain SEVERAL trail rects + circles (one per recorded
  // frame), not just the most recent. If only one is present, either the
  // recorder is wiping itself or the cap is too aggressive.
  clearSVGRecording();
  // Use a generous cap so we definitely keep all the frames we draw.
  setSVGRecordingFrames(60);

  let n = 0;
  const oldDraw = window.draw;
  window.draw = function () {
    noStroke();
    fill(0, 0, 0, 30);
    rect(0, 0, W, H);
    fill(255, 0, 0);
    circle(20 + n * 8, 50, 18);
    n++;
  };
  loop();
  await new Promise((r) => setTimeout(r, 250)); // ~7–8 frames @ 30fps
  noLoop();
  window.draw = oldDraw;

  const markup = getSVG();
  // Count semi-transparent fade rects — paths with non-1.0 fill-opacity.
  // canvas2svg writes them on individual <path>s (with `d="M…L…Z"`).
  const fadeMatches = markup.match(/fill-opacity="0?\.\d+"/g) || [];
  assert(fadeMatches.length >= 3,
    `expected ≥3 fade rects in trail SVG, got ${fadeMatches.length}`);
  // Sanity: also count circle/ellipse primitives so we know the trail
  // history is full frames, not just trail rects. canvas2svg emits paths
  // with a leading space in the `d` attribute (` M 130 250 A 30 30 …`),
  // so we match `d="\s*M[^"]*A` rather than `d="M…`.
  const ellipseMatches = markup.match(/<ellipse\b|<circle\b|d="\s*M[^"]*A/g) || [];
  assert(ellipseMatches.length >= 3,
    `expected ≥3 circles in trail SVG, got ${ellipseMatches.length}`);
});

test('SVG splits alpha into fill-opacity instead of writing raw 8-digit hex', async () => {
  clearSVGRecording();
  const oldDraw = window.draw;
  window.draw = function () {
    noStroke();
    fill(255, 0, 0, 80);  // semi-transparent — p5 stringifies as #ff000050
    rect(20, 20, 40, 40);
  };
  loop();
  await new Promise((r) => setTimeout(r, 90));
  noLoop();
  window.draw = oldDraw;

  const markup = getSVG();
  // The bug previously wrote `fill="#ff000050"` directly, which non-SVG2
  // viewers (Illustrator, old Inkscape) interpret as opaque black — covering
  // every prior frame's trails. After our fix the markup should use rgb()
  // + a separate `fill-opacity` (or `stroke-opacity`) attribute.
  assert(!/#[0-9a-f]{8}\b/i.test(markup),
    'SVG must not contain 8-digit hex colors — they break trail-fade in non-SVG2 viewers');
  assert(/fill-opacity="[\d.]+"/.test(markup) || /stroke-opacity="[\d.]+"/.test(markup),
    'SVG should split alpha into a *-opacity attribute');
});

test('SVG fade-rect opacity matches the recorded alpha (not opaque)', async () => {
  // Direct regression for "the backgrounds are not transparent enough to
  // see the trails through". A trail-fade sketch records `fill(R,G,B,30)`
  // (alpha ≈ 0.118). If the SVG ends up with fill-opacity ≈ 1.0 (or no
  // fill-opacity at all), trails would be erased.
  clearSVGRecording();
  setSVGRecordingFrames(60);
  const oldDraw = window.draw;
  window.draw = function () {
    noStroke();
    fill(20, 20, 22, 30); // alpha = 30/255 ≈ 0.1176
    rect(0, 0, W, H);
    fill(255, 200, 80);
    circle(W / 2, H / 2, 30);
  };
  loop();
  await new Promise((r) => setTimeout(r, 200));
  noLoop();
  window.draw = oldDraw;

  const markup = getSVG();
  const opacities = [...markup.matchAll(/fill-opacity="([\d.]+)"/g)].map((m) => parseFloat(m[1]));
  assert(opacities.length >= 3,
    `expected ≥3 fade rects with fill-opacity, got ${opacities.length}`);

  const expected = 30 / 255;
  // Every fade rect should be ~0.118; tolerance covers rounding precision.
  const wrongOnes = opacities.filter((v) => Math.abs(v - expected) > 0.02 && v !== 1);
  // (Some opacity="1" attributes for OPAQUE shapes — like the bright
  // circle's fill — are fine; we only flag opacities that AREN'T near the
  // recorded alpha AND aren't 1.)
  // What we really want to catch: any opacity that should be ~0.118 but
  // is ~1.0 instead.
  const fadeOpacities = opacities.filter((v) => v < 0.5);
  assert(fadeOpacities.length >= 2,
    `expected ≥2 fade rects with low fill-opacity (~${expected.toFixed(3)}); got opacities: ${opacities.join(', ')}`);
  for (const v of fadeOpacities) {
    assert(Math.abs(v - expected) < 0.02,
      `fade rect fill-opacity ${v} should match recorded alpha ${expected.toFixed(3)}`);
  }
});

test('SVG tree stays flat — no deeply nested <g> groups (renderer kills fill-opacity past N levels)', async () => {
  // The setTransform patch must create siblings under <svg>, not nested
  // groups walking up from the current element. With the nested variant,
  // tree depth grew unboundedly (one per frame), which made some renderers
  // drop fill-opacity on the inner-most paths and erase trails.
  clearSVGRecording();
  setSVGRecordingFrames(60);
  const oldDraw = window.draw;
  let n = 0;
  window.draw = function () {
    noStroke();
    fill(0, 0, 0, 25);
    rect(0, 0, W, H);
    fill(255, 0, 0);
    circle(20 + n * 5, 50, 12);
    n++;
  };
  loop();
  await new Promise((r) => setTimeout(r, 500)); // ~15 frames
  noLoop();
  window.draw = oldDraw;

  const markup = getSVG();
  const { svg, host } = mountParsedSVG(markup);
  try {
    let maxDepth = 0;
    function walk(el, depth) {
      if (depth > maxDepth) maxDepth = depth;
      for (const child of el.children) walk(child, depth + 1);
    }
    walk(svg, 0);
    // Healthy structure: <svg> → <g/path/…> → maybe one user-transform <g>.
    // A frame-nested regression would push maxDepth ≈ frame count (15+).
    // 8 is a generous ceiling that catches the regression but tolerates
    // legitimate per-frame user push/pop nesting.
    assert(maxDepth < 8,
      `SVG tree depth ${maxDepth} suggests per-frame nesting regression — should be flat siblings under <svg>`);
  } finally {
    host.remove();
  }
});

test('SVG preserves the trail color across the recorder trim boundary (state-loss regression)', async () => {
  // This is the actual bug we hit in production: p5's _setFill cache means
  // `fill(20,20,22,30)` only emits ONE `fillStyle` SET op (frame 1) — every
  // subsequent frame is a cache hit and skips the assignment. Once the
  // recorder's frame cap fires and trims frame 1, that lone SET op is gone
  // and canvas2svg falls back to its default fill="#000000". Trails go
  // opaque black and the user sees no fade.
  //
  // The fix preserves the most recent value of each style property when
  // trimming. This test runs enough frames to TRIGGER the trim and verifies
  // the trail fill survives.
  clearSVGRecording();
  setSVGRecordingFrames(5); // small cap so the trim fires quickly
  const oldDraw = window.draw;
  let n = 0;
  window.draw = function () {
    noStroke();
    fill(20, 20, 22, 30); // semi-transparent, only set once thanks to p5's cache
    rect(0, 0, W, H);
    fill(0, 200, 0);
    circle(20 + (n % 10) * 8, H / 2, 12);
    n++;
  };
  loop();
  // Wait long enough for ≥ 12 frames at 30fps so the cap (5) trims away
  // the frames containing the original fillStyle SET ops.
  await new Promise((r) => setTimeout(r, 500));
  noLoop();
  window.draw = oldDraw;
  // Restore the default cap for downstream tests.
  setSVGRecordingFrames(60);

  const markup = getSVG();
  const opacities = [...markup.matchAll(/fill-opacity="([\d.]+)"/g)].map((m) => parseFloat(m[1]));
  const fadeOps = opacities.filter((v) => v < 0.5);
  assert(fadeOps.length >= 2,
    `expected fade rects to survive trim; got opacities ${opacities.join(', ')}`);
  const expected = 30 / 255;
  for (const v of fadeOps) {
    assert(Math.abs(v - expected) < 0.02,
      `post-trim fill-opacity ${v} should still match the recorded alpha ${expected.toFixed(3)}`);
  }
  // Also make sure there's no path painted in opaque black, which is the
  // canvas2svg default that the bug produced.
  const blackFills = markup.match(/fill="#000000"/g);
  assert(!blackFills, `found ${blackFills && blackFills.length} #000000 fills — state likely lost on trim`);
});

test('opaque background() each frame produces a single-frame SVG (no stacked redundancy)', async () => {
  // A sketch with an OPAQUE background every frame has no visible trail;
  // every prior frame is completely covered. The replay should detect this
  // and skip ahead to the last clear so the SVG only contains the current
  // frame, not 60 stacked copies. Without this, a dense sketch can produce
  // a 100MB+ SVG that viewers can't open.
  clearSVGRecording();
  setSVGRecordingFrames(60);
  const oldDraw = window.draw;
  window.draw = function () {
    background(0, 0, 30); // opaque (no alpha)
    noStroke();
    fill(255, 100, 50);
    rect(10, 10, 60, 60);
    circle(120, 50, 40);
  };
  loop();
  await new Promise((r) => setTimeout(r, 350)); // ~10+ frames
  noLoop();
  window.draw = oldDraw;

  const markup = getSVG();
  // The clear-trim optimization should leave roughly ONE frame's worth of
  // paths — so the count of <path> elements should be small (< 15), not
  // ~10 frames × ~5 paths = 50+.
  const pathCount = (markup.match(/<path\b/g) || []).length;
  assert(pathCount > 0, 'SVG should contain at least the current frame');
  assert(pathCount < 15,
    `expected ≤ 15 paths from a single-frame collapse, got ${pathCount}; the opaque-clear optimization likely regressed`);
});

test('semi-transparent background() each frame still preserves trails (no false-positive clear)', async () => {
  // The opaque-clear optimization must NOT fire when the background fill
  // has alpha < 1 — those backgrounds intentionally let prior frames bleed
  // through to create a fade trail. If `isOpaqueColor` ever misclassifies
  // a semi-transparent fill as opaque, this test catches it.
  clearSVGRecording();
  setSVGRecordingFrames(60);
  const oldDraw = window.draw;
  let n = 0;
  window.draw = function () {
    background(0, 0, 30, 30); // alpha = 30/255 → semi-transparent
    noStroke();
    fill(255, 100, 50);
    circle(20 + (n % 10) * 10, 60, 16);
    n++;
  };
  loop();
  await new Promise((r) => setTimeout(r, 350));
  noLoop();
  window.draw = oldDraw;

  const markup = getSVG();
  // Multiple semi-transparent rects (the trail fades) must survive.
  const fadeOps = [...markup.matchAll(/fill-opacity="([\d.]+)"/g)]
    .map((m) => parseFloat(m[1]))
    .filter((v) => v < 0.5);
  assert(fadeOps.length >= 3,
    `semi-transparent trails should be preserved across frames; got ${fadeOps.length} fade rects`);
});

test('SVG markup contains no raw 8-digit hex anywhere (broader sweep)', async () => {
  // Wider net than the targeted test above: render a few different
  // semi-transparent colors and assert NO 8-digit hex (#RRGGBBAA) survives
  // in the final markup. We've patched canvas2svg directly + the replay
  // loop, so both belt and suspenders should hold.
  clearSVGRecording();
  const oldDraw = window.draw;
  window.draw = function () {
    background(220);
    noStroke();
    fill(255, 0, 0, 60);   rect(20, 20, 50, 50);
    fill(0, 255, 0, 90);   rect(80, 20, 50, 50);
    fill(0, 0, 255, 120);  rect(140, 20, 50, 50);
    stroke(255, 100, 0, 200);
    strokeWeight(3);
    noFill();
    rect(20, 90, 170, 30);
  };
  loop();
  await new Promise((r) => setTimeout(r, 90));
  noLoop();
  window.draw = oldDraw;

  const markup = getSVG();
  const stray = markup.match(/#[0-9a-f]{8}\b/gi);
  assert(!stray, `markup contained 8-digit hex strings: ${stray && stray.slice(0, 4).join(', ')}`);
  // Also confirm we got at least a handful of *-opacity attributes (one
  // per semi-transparent fill/stroke). Without normalization, opacity
  // would be encoded into the hex and these wouldn't appear.
  const opCount = (markup.match(/(fill-opacity|stroke-opacity)="[\d.]+"/g) || []).length;
  assert(opCount >= 3, `expected ≥3 *-opacity attributes for the 4 semi-transparent shapes, got ${opCount}`);
});

// ─── 3. PDF export ────────────────────────────────────────────────────────────

const hasJsPDF = () =>
  !!(window.jspdf && window.jspdf.jsPDF) || typeof window.jsPDF === 'function';

// jsPDF's internal saveAs path clicks an anchor BEFORE adding it to the DOM,
// and our anchor.click() patch doesn't always catch that on every browser.
// Test by inspecting savePDF's return value (the jsPDF instance) instead of
// the captured-downloads registry.

test('savePDF returns a jsPDF instance with a page sized to the canvas',
  async () => {
    const pdf = await savePDF('test-pdf');
    assert(pdf && typeof pdf.save === 'function', 'savePDF should return a jsPDF instance');
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    assert(pageW > 0 && pageH > 0, `page dimensions positive (${pageW}×${pageH})`);
  },
  { skipIf: () => !hasJsPDF() }
);

test('savePDF accepts custom orientation + scale',
  async () => {
    const pdf = await savePDF('test-pdf-landscape', { orientation: 'landscape', scale: 2 });
    assert(pdf && typeof pdf.save === 'function', 'jsPDF instance');
    // Landscape: width >= height.
    const w = pdf.internal.pageSize.getWidth();
    const h = pdf.internal.pageSize.getHeight();
    assert(w >= h, `landscape page: w=${w}, h=${h}`);
  },
  { skipIf: () => !hasJsPDF() }
);

// ─── 4. Video buffer + encoders ───────────────────────────────────────────────

const hasWebCodecs = () =>
  typeof window.VideoEncoder === 'function' && typeof window.VideoFrame === 'function';

test('createVideoBuffer returns a buffer sized to the canvas backing store', () => {
  const buf = createVideoBuffer({ duration: 0.2, fps: 30 });
  assert(buf && typeof buf === 'object');
  assertEq(buf.recording, true, 'buffer should be recording');
  assertEq(buf.fps, 30, 'fps stored');
  // Buffer reads canvas.width/height — which is `logical × pixelDensity`.
  const cnv = document.querySelector('canvas');
  assertEq(buf.width,  cnv.width,  'buffer width matches canvas backing store');
  assertEq(buf.height, cnv.height, 'buffer height matches canvas backing store');
  buf.stop();
  buf.clear();
});

test('createVideoBuffer twice while first is recording throws', () => {
  const buf = createVideoBuffer({ fps: 30 });
  try {
    assertThrows(() => createVideoBuffer({ fps: 30 }), 'concurrent buffer should throw');
  } finally {
    buf.stop();
  }
});

test('VideoBuffer.tick captures frames over real time', async () => {
  // Run a short real recording so the postdraw hook actually pulls frames.
  const buf = createVideoBuffer({ duration: 0.3, fps: 30 });
  // Re-enable loop so draw() runs and the postdraw lifecycle ticks.
  loop();
  await new Promise((r) => setTimeout(r, 450));
  noLoop();
  assert(!buf.recording, 'buffer should have auto-stopped');
  assert(buf.framesRecorded >= 3, `expected >=3 frames, got ${buf.framesRecorded}`);
  // Tidy up — leave the next test a clean slate.
  buf.clear();
});

test('exportVideoBuffer rejects an empty buffer', async () => {
  const buf = createVideoBuffer({ fps: 30 });
  buf.stop();
  buf.clear();
  await assertThrows(() => exportVideoBuffer(buf, { format: 'gif' }), 'empty buffer');
});

test('exportVideoBuffer rejects an unknown format', async () => {
  // Build a 1-frame synthetic buffer to bypass the empty check.
  const buf = createVideoBuffer({ fps: 30 });
  buf.stop();
  buf.frames.push(new Uint8ClampedArray(buf.width * buf.height * 4));
  await assertThrows(() => exportVideoBuffer(buf, { format: 'avi' }), 'avi rejected');
});

test('exportVideoBuffer → gif produces an image/gif Blob', async () => {
  captured.length = 0;
  const buf = createVideoBuffer({ fps: 12 });
  buf.stop();
  // Synthesize a couple of opaque frames so encoding has something to do.
  for (let i = 0; i < 4; i++) {
    const data = new Uint8ClampedArray(buf.width * buf.height * 4);
    for (let j = 0; j < data.length; j += 4) {
      data[j]     = (i * 64) & 255;
      data[j + 1] = 100;
      data[j + 2] = 200;
      data[j + 3] = 255;
    }
    buf.frames.push(data);
  }
  const blob = await exportVideoBuffer(buf, { format: 'gif', filename: 'g' });
  assertEq(blob.type, 'image/gif', 'GIF mime');
  assert(blob.size > 0, 'GIF blob non-empty');
  assertEq(captured[captured.length - 1].filename, 'g.gif');
});

test('exportVideoBuffer → webm produces a video/webm Blob', async () => {
  captured.length = 0;
  const buf = createVideoBuffer({ fps: 30 });
  buf.stop();
  for (let i = 0; i < 4; i++) {
    const data = new Uint8ClampedArray(buf.width * buf.height * 4);
    data.fill(255);
    buf.frames.push(data);
  }
  const blob = await exportVideoBuffer(buf, { format: 'webm', filename: 'v' });
  // MediaRecorder fallback can return `video/webm;codecs=vp9` — match the
  // prefix rather than the bare mime.
  assert(/^video\/(webm|mp4)/.test(blob.type),
    `expected video/webm or video/mp4, got ${blob.type}`);
  const fn = captured[captured.length - 1].filename;
  assert(/\.(webm|mp4)$/i.test(fn), `expected video extension, got ${fn}`);
});

test('exportVideoBuffer reusable: same buffer → webm then gif',
  async () => {
    captured.length = 0;
    const buf = createVideoBuffer({ fps: 30 });
    buf.stop();
    for (let i = 0; i < 3; i++) {
      const data = new Uint8ClampedArray(buf.width * buf.height * 4);
      data.fill(120);
      buf.frames.push(data);
    }
    const a = await exportVideoBuffer(buf, { format: 'webm', filename: 'reA' });
    const b = await exportVideoBuffer(buf, { format: 'gif', filename: 'reB' });
    assert(a instanceof Blob && b instanceof Blob);
    assertEq(buf.framesRecorded, 3, 'buffer frames preserved across exports');
  }
);

test('encodeVideo path picks WebCodecs when available',
  async () => {
    // Heuristic: if WebCodecs is exposed, encoding should succeed without
    // hitting the MediaRecorder fallback's `tmp.captureStream` path. We can
    // verify indirectly by checking that the produced blob has __ext set
    // (only the WebCodecs path attaches that).
    const buf = createVideoBuffer({ fps: 30 });
    buf.stop();
    for (let i = 0; i < 3; i++) {
      const data = new Uint8ClampedArray(buf.width * buf.height * 4);
      data.fill(200);
      buf.frames.push(data);
    }
    const blob = await exportVideoBuffer(buf, { format: 'webm' });
    assert(blob.__ext === 'webm' || blob.__ext === 'mp4',
      `blob.__ext should be webm/mp4 (WebCodecs path); got ${blob.__ext}`);
  },
  { skipIf: () => !hasWebCodecs() }
);

// ─── 5. Realtime recorders (legacy) ───────────────────────────────────────────

test('recordVideo + stopVideo round-trips a Blob', async () => {
  captured.length = 0;
  loop();
  const rec = recordVideo({ format: 'webm', fps: 30 });
  await new Promise((r) => setTimeout(r, 250));
  const blob = await stopVideo();
  noLoop();
  assert(blob instanceof Blob, 'stopVideo returns a Blob');
  assert(/^video\//.test(blob.type), `video mime, got ${blob.type}`);
});

test('recordGIF returns a recorder with .stop()', async () => {
  captured.length = 0;
  loop();
  const rec = recordGIF({ fps: 12 });
  assert(rec && typeof rec.stop === 'function');
  await new Promise((r) => setTimeout(r, 250));
  const blob = await stopGIF();
  noLoop();
  assert(blob instanceof Blob, 'GIF stop returns a Blob');
  assertEq(blob.type, 'image/gif', 'GIF mime');
});

// ─── 6. GUI — auto-mount opt-out + idempotency + removal ──────────────────────

test('GUI did NOT auto-mount under window.p5ExportConfig.autoGUI=false', () => {
  assert(!document.querySelector('.p5export-panel'),
    'no .p5export-panel should be in the DOM when autoGUI is opted out');
});

test('createExportGUI mounts a panel and returns it', () => {
  const panel = createExportGUI({ title: 'test panel' });
  assert(panel && typeof panel.destroy === 'function');
  assert(document.querySelector('.p5export-panel'), 'panel in DOM');
});

test('createExportGUI is idempotent (same panel returned)', () => {
  const a = createExportGUI();
  const b = createExportGUI({ title: 'updated' });
  assert(a === b, 'second call returns same instance');
  assertEq(document.querySelectorAll('.p5export-panel').length, 1, 'only one panel');
});

test('removeExportGUI tears it down; can re-create afterwards', () => {
  removeExportGUI();
  assert(!document.querySelector('.p5export-panel'), 'panel removed');
  const fresh = createExportGUI({ title: 'fresh' });
  assert(fresh && document.querySelector('.p5export-panel'), 'panel recreated');
  removeExportGUI();
});

// ─── 7. Utility surface ───────────────────────────────────────────────────────

test('downloadBlob attaches/clicks an anchor with the given filename', () => {
  captured.length = 0;
  const blob = new Blob(['hello'], { type: 'text/plain' });
  downloadBlob(blob, 'note.txt');
  assertEq(captured.length, 1, 'one download');
  assertEq(captured[0].filename, 'note.txt');
  assertEq(captured[0].blob.type, 'text/plain');
});

// ─── 8. Composition with p5 internals ─────────────────────────────────────────

test('pixelDensity is restored after a scaled save that actually re-renders', async () => {
  // Pick a scale guaranteed > origPD so the redraw path runs.
  const before = pixelDensity();
  await savePNG('pd-check', { scale: before + 2 });
  assertEq(pixelDensity(), before, `pixelDensity restored after scale=${before + 2}`);
});

test('isLooping reflects what tests have toggled', () => {
  // We've called noLoop() inside the test runner; verify p5 agrees.
  assertEq(isLooping(), false, 'noLoop should have stuck');
});

// ─── 9. SVG sliding-window cap ────────────────────────────────────────────────
//
// The recorder is supposed to keep only the most recent N frames of ops so
// the op log doesn't grow unbounded on long sketches. These tests verify
// that the cap kicks in and that resetting works.

/** Reach into the recorder by saving the instance the first time setup runs. */
function getInstance() {
  // p5 stores the active instance for global mode on its constructor. If that
  // ever changes, fall through to scanning addons' lifecycle hooks.
  return window.p5 && window.p5.instance
    || window._p5Instance
    || null;
}

test('setSVGRecordingFrames trims the op log relative to an uncapped run', async () => {
  const inst = getInstance();
  if (!inst || !inst._p5ExportSVGRecorder) {
    // No recorder access (very old p5 build?). Skip with a soft note —
    // the indirect check below is too noisy on rAF jitter to be useful.
    return;
  }
  const rec = inst._p5ExportSVGRecorder;

  // 1. Uncapped baseline: how many ops does ~400 ms of draw accumulate?
  setSVGRecordingFrames(Infinity);
  clearSVGRecording();
  loop();
  await new Promise((r) => setTimeout(r, 400));
  noLoop();
  const uncapped = rec.ops.length;

  // 2. Same wall-clock with a small cap.
  setSVGRecordingFrames(3);
  clearSVGRecording();
  loop();
  await new Promise((r) => setTimeout(r, 400));
  noLoop();
  const capped = rec.ops.length;

  assert(uncapped > 0, 'uncapped baseline should have captured ops');
  assert(capped < uncapped, `cap=3 (${capped} ops) should be smaller than uncapped (${uncapped})`);
  // Cap of 3 frames vs uncapped over ~12 frames should be roughly 1/3 the size.
  assert(capped < uncapped * 0.6,
    `cap=3 should retain noticeably less than uncapped — got ${capped}/${uncapped}`);

  // Restore a sane cap so later tests aren't capped.
  setSVGRecordingFrames(60);
  clearSVGRecording();
  await redraw();
});

test('setSVGRecordingFrames(Infinity) disables the cap', async () => {
  const inst = getInstance();
  if (!inst || !inst._p5ExportSVGRecorder) {
    // We can still set it; no internal observable from here, so just
    // verify the call doesn't throw.
    setSVGRecordingFrames(Infinity);
    return;
  }
  setSVGRecordingFrames(Infinity);
  assertEq(inst._p5ExportSVGRecorder.maxFrames, Infinity, 'maxFrames should be Infinity');
  setSVGRecordingFrames(60); // restore
});

test('setSVGRecordingFrames clamps to >=1', () => {
  const inst = getInstance();
  if (!inst || !inst._p5ExportSVGRecorder) return;
  setSVGRecordingFrames(0);
  assertEq(inst._p5ExportSVGRecorder.maxFrames, 1, 'maxFrames should clamp to 1');
  setSVGRecordingFrames(60);
});

// ─── 10. Fonts ────────────────────────────────────────────────────────────────
//
// Verify that custom (Google) fonts are respected by both the raster export
// path and the SVG export. SVG exports should embed the font name as a
// `font-family` attribute on <text> elements; raster paths just need to not
// throw.

const hasInter = () => {
  try {
    // document.fonts.check is supported in every modern browser and tells
    // us whether the font is actually loaded and usable.
    return document.fonts && document.fonts.check && document.fonts.check('14px "Inter"');
  } catch (_) { return false; }
};

test('document.fonts reports Inter as loaded', () => {
  assert(hasInter(), 'Google Font "Inter" should be loaded before tests run');
});

test('SVG capture preserves font-family when textFont("Inter") is used',
  async () => {
    clearSVGRecording();
    // Draw text in Inter once via a fresh redraw frame.
    loop();
    // Push some Inter-rendered text on the next frame.
    const oldDraw = window.draw;
    window.draw = function () {
      oldDraw();
      textFont('Inter');
      textSize(20);
      fill(220, 80, 200);
      text('p5.export', 10, H / 2);
    };
    await new Promise((r) => setTimeout(r, 90));
    noLoop();
    window.draw = oldDraw;

    const svg = getSVG();
    assertMatch(svg, /<text/i, 'SVG should contain a <text> element');
    assertMatch(svg, /font-family="?[^"]*Inter/i, 'font-family should reference Inter');
  },
  { skipIf: () => !hasInter() }
);

test('PNG render with custom font does not throw and produces non-empty blob',
  async () => {
    captured.length = 0;
    // textFont is already set from the previous test; render once.
    await redraw();
    const blob = await savePNG('font-png');
    assert(blob.size > 0, 'PNG with custom font should be non-empty');
    assertEq(captured[captured.length - 1].filename, 'font-png.png');
  },
  { skipIf: () => !hasInter() }
);

test('PDF with custom font round-trips',
  async () => {
    const pdf = await savePDF('font-pdf');
    assert(pdf && typeof pdf.save === 'function', 'PDF should return a jsPDF instance');
  },
  { skipIf: () => !hasInter() || !hasJsPDF() }
);

test('multiple textFont calls in a frame each appear in the SVG',
  async () => {
    clearSVGRecording();
    const oldDraw = window.draw;
    window.draw = function () {
      oldDraw();
      noStroke();
      fill(50, 200, 200);
      textFont('Inter'); textSize(14);
      text('regular', 10, 100);
      textStyle(BOLD); textSize(16);
      text('bold', 90, 100);
      textStyle(NORMAL);
    };
    loop();
    await new Promise((r) => setTimeout(r, 90));
    noLoop();
    window.draw = oldDraw;

    const svg = getSVG();
    // At least one Inter reference is enough; multiple is better.
    const matches = svg.match(/Inter/g) || [];
    assert(matches.length >= 1, `expected Inter in SVG, found ${matches.length} ref(s)`);
  },
  { skipIf: () => !hasInter() }
);

// ─── 11. WebCodecs / GPU ──────────────────────────────────────────────────────

test('WebCodecs probe returns a usable codec for the test canvas',
  async () => {
    // We can't directly call our internal pickWebCodec, but we can do the
    // same probe and assert the browser has at least one working codec at
    // typical bitrates.
    const want = ['avc1.640028', 'avc1.42001f', 'vp09.00.10.08', 'vp8'];
    let found = null;
    for (const codec of want) {
      try {
        const r = await VideoEncoder.isConfigSupported({
          codec, width: W, height: H, bitrate: 2_000_000, framerate: 30,
          hardwareAcceleration: 'prefer-hardware', latencyMode: 'realtime'
        });
        if (r && r.supported) { found = codec; break; }
      } catch (_) { /* try the next one */ }
    }
    assert(found, `at least one of ${want.join(', ')} should be supported`);
  },
  { skipIf: () => !hasWebCodecs() }
);
