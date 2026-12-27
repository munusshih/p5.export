import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { browserHarness, fixture, repoRoot } from './browser-helpers.mjs';

const versions = (process.env.GEOMETRY_VERSIONS || '1.0.0,1.11.11,2.0.0,2.3.1,2.4.0').split(',');
for (const version of versions) await fixture(`p5-${version}.js`, `https://cdn.jsdelivr.net/npm/p5@${version}/lib/p5.min.js`);
await fixture('p5.easycam-1.2.3.js', 'https://cdn.jsdelivr.net/npm/p5.easycam@1.2.3/p5.easycam.min.js');
for (const file of ['build/three.module.js', 'build/three.core.js', 'examples/jsm/loaders/STLLoader.js', 'examples/jsm/loaders/OBJLoader.js']) {
  await fixture(file.split('/').at(-1), `https://cdn.jsdelivr.net/npm/three@0.188.0/${file}`);
}
const harness = await browserHarness();
const results = [];
try {
  for (const version of versions) for (const global of [false, true]) {
    const page = await harness.browser.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const name = `p5 ${version} ${global ? 'global' : 'instance'}`;
    try {
      await page.goto(harness.url);
      const definition = `function(p) {
        p.setup = function(){p.createCanvas(96,80,p.WEBGL);p.pixelDensity(1);p.noLoop();};
        p.draw = function(){
          p.background(220);p.noStroke();p.fill('red');
          p.push();p.translate(20,0,0);p.box(10);p.pop();
          p.push();p.translate(-20,10,0);p.rotateZ(p.HALF_PI);p.scale(2,1,1);p.box(10);p.pop();
        };
      }`;
      await page.setContent(`<script>window.p5ExportConfig={autoGUI:false}</script>
        <script type="importmap">{"imports":{"three":"/tmp/compat-fixtures/three.module.js"}}</script>
        <script src="/tmp/compat-fixtures/p5-${version}.js"></script><script src="/dist/p5.export.min.js"></script>
        <script>${global ? `const define=${definition};define(window);const setupOriginal=setup;window.setup=function(){setupOriginal();window.sketch=p5.instance;};` : `window.sketch=new p5(${definition});`}</script>`);
      await page.waitForFunction(() => window.sketch?._setupDone && window.sketch.frameCount >= 1);
      if (version === '1.11.11') {
        await page.addScriptTag({url:'/tmp/compat-fixtures/p5.easycam-1.2.3.js'});
        await page.evaluate(() => {window.easycam = new Dw.EasyCam(window.sketch._renderer,{distance:150});});
      }
      const result = await page.evaluate(async () => {
        const p = window.sketch;
        // Inspect returned blobs without triggering Chrome's automatic
        // multi-download limit. GUI downloads are tested with real clicks below.
        const originalClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {};
        const { STLLoader } = await import('/tmp/compat-fixtures/STLLoader.js');
        const { OBJLoader } = await import('/tmp/compat-fixtures/OBJLoader.js');
        const canCapture = typeof p.buildGeometry === 'function';
        if (!canCapture) p.setExportGeometry({ vertices: [[0,0,0],[2,0,0],[0,3,0]], faces: [[0,1,2]] });
        const before = { image: p.canvas.toDataURL(), frame: p.frameCount, draw: p.draw, background: p._renderer.background, clear: p._renderer.clear };
        const formats = [];
        for (const format of ['stl', 'binary', 'obj']) {
          const blob = format === 'obj' ? p.saveOBJ('scene') : p.saveSTL('scene', { binary: format === 'binary' });
          let geometries;
          if (format === 'obj') geometries = new OBJLoader().parse(await blob.text()).children.map(child => child.geometry);
          else geometries = [new STLLoader().parse(await blob.arrayBuffer())];
          const min=[Infinity,Infinity,Infinity], max=[-Infinity,-Infinity,-Infinity]; let triangles=0;
          for (const geometry of geometries) {
            geometry.computeBoundingBox();
            const box=geometry.boundingBox;
            for(let axis=0;axis<3;axis++){min[axis]=Math.min(min[axis],box.min.getComponent(axis));max[axis]=Math.max(max[axis],box.max.getComponent(axis));}
            triangles += geometry.getAttribute('position').count / 3;
            if (!Array.from(geometry.getAttribute('normal').array).every(Number.isFinite)) throw new Error('Non-finite imported normals');
          }
          formats.push({format,triangles,min,max,info:blob.geometryInfo});
        }
        const preserved = p.canvas.toDataURL() === before.image && p.frameCount === before.frame && !(typeof p.isLooping === 'function' ? p.isLooping() : p._loop) && p.draw === before.draw && p._renderer.background === before.background && p._renderer.clear === before.clear;
        if (canCapture) {
          p.setExportGeometry(()=>{p.box(10);throw new Error('capture failure')});
          try {p.saveSTL('broken')} catch(error) {if(!error.message.includes('capture failure')) throw error;}
          if(p._renderer.geometryBuilder || p._renderer.background !== before.background) throw new Error('Failed capture corrupted renderer');
          p.setExportGeometry(()=>p.box(10));
          if(p.saveOBJ('recovered').geometryInfo.triangles!==12) throw new Error('Cannot export after callback error');
          for (const primitive of [()=>p.sphere(10,12,8),()=>p.torus(12,3,12,8),()=>p.cone(10,20,12,4)]) {
            const blob=p.saveSTL(primitive,'primitive',{binary:true});
            const imported=new STLLoader().parse(await blob.arrayBuffer());
            if(imported.getAttribute('position').count/3!==blob.geometryInfo.triangles) throw new Error('Primitive face count mismatch');
          }
          let asyncRan=false;
          try {p.saveSTL(async()=>{asyncRan=true;p.box(10)},'async')} catch(error) {if(!/synchronous/.test(error.message)) throw error;}
          if(asyncRan) throw new Error('Async capture started before validation');
          p.setExportGeometry(null);
        }
        p.createExportGUI();
        if(canCapture) {
          p.loop();
          const blob=p.saveSTL('looping');
          if(!p.isLooping() || blob.geometryInfo.triangles!==24) throw new Error('Looping capture changed sketch state');
          p.noLoop();
        }
        HTMLAnchorElement.prototype.click = originalClick;
        return {canCapture,preserved,formats};
      });
      assert.equal(result.preserved, true, 'Geometry export must preserve canvas, draw, frame count, loop, and renderer methods');
      for (const item of result.formats) {
        assert.equal(item.triangles, result.canCapture ? 24 : 1);
        const expected = result.canCapture ? [[-25,-5,-5],[25,20,5]] : [[0,0,0],[2,3,0]];
        for (let axis=0;axis<3;axis++) {
          assert.ok(Math.abs(item.min[axis]-expected[0][axis])<1e-4, `Incorrect transformed min: ${JSON.stringify(item)}`);
          assert.ok(Math.abs(item.max[axis]-expected[1][axis])<1e-4, `Incorrect transformed max: ${JSON.stringify(item)}`);
        }
      }
      for (const format of ['stl','stl-binary','obj']) {
        await page.selectOption('[data-el=imageFormat]', format);
        const download = page.waitForEvent('download');
        await page.locator('[data-action=saveImage]').click();
        const file = await download;
        assert.ok((await readFile(await file.path())).length > 80);
        assert.match(await page.locator('[data-el=imageStatus]').textContent(), /triangles/);
      }
      assert.deepEqual(errors, []);
      results.push({name,status:'pass',...result});
      console.log(`PASS ${name}: Three.js STL/OBJ imports, transforms, scene capture, state recovery, GUI`);
    } catch(error) {
      const status = await page.locator('[data-el=imageStatus]').textContent().catch(()=>'');
      results.push({name,status:'fail',error:error.message,errors,guiStatus:status}); console.error(`FAIL ${name}: ${error.message}; GUI: ${status}; errors: ${errors.join('; ')}`);
    } finally {await page.close();}
  }
} finally {
  await harness.close();
  await writeFile(resolve(repoRoot,'tmp','geometry-results.json'),JSON.stringify(results,null,2));
}
if(results.some(item=>item.status==='fail')) process.exitCode=1;
