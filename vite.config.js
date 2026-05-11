import { defineConfig } from 'vite';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { readFileSync, writeFileSync, statSync } from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * After Vite emits the slim UMD, concatenate p5's minified bundle in front
 * of it to produce `dist/p5.export.full.min.js` — the one-script drop-in
 * users include in their HTML with no p5 sidecar required.
 *
 * Concatenation works because both bundles are IIFE UMDs that self-attach
 * to `window`: p5 sets `window.p5`, then our addon runs and finds it.
 */
function bundleP5FullPlugin() {
  return {
    name: 'p5-export:bundle-full',
    apply: 'build',
    closeBundle() {
      const p5Path = resolve(__dirname, 'node_modules/p5/lib/p5.min.js');
      const addonPath = resolve(__dirname, 'dist/p5.export.min.js');
      const outPath = resolve(__dirname, 'dist/p5.export.full.min.js');
      const banner = '/*! p5.export full — bundles p5.js 2.x + the p5.export addon. */\n';
      writeFileSync(
        outPath,
        banner + readFileSync(p5Path, 'utf8') + '\n' + readFileSync(addonPath, 'utf8')
      );
      const kb = (statSync(outPath).size / 1024).toFixed(1);
      // eslint-disable-next-line no-console
      console.log(`dist/p5.export.full.min.js  ${kb} kB  (p5 + addon, drop-in)`);
    }
  };
}

export default defineConfig({
  root: '.',
  server: {
    open: '/examples/index.html'
  },
  plugins: [bundleP5FullPlugin()],
  build: {
    lib: {
      entry: resolve(__dirname, 'src/index.js'),
      name: 'p5Export',
      // ESM:   p5.export.js          (slim, p5 external — for bundlers)
      // UMD:   p5.export.min.js      (slim, drop-in <script> with p5 separate)
      // FULL:  p5.export.full.min.js (UMD + bundled p5; emitted by the plugin above)
      fileName: (format) => format === 'es' ? 'p5.export.js' : 'p5.export.min.js',
      formats: ['es', 'umd']
    },
    rollupOptions: {
      external: ['p5', 'jspdf'],
      output: {
        globals: { p5: 'p5', jspdf: 'jspdf' },
        exports: 'named'
      }
    },
    sourcemap: true,
    emptyOutDir: true
  }
});
