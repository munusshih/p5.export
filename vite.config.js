import { defineConfig } from 'vite';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * p5.export is an ADD-ON. We never bundle p5 itself — users bring their
 * own (p5 1.x or 2.x, from a CDN or local copy). This means our build
 * only emits the slim ESM + UMD bundles; the page is expected to load
 * p5 before our script.
 *
 * Two outputs:
 *   - p5.export.js        — ESM, for module bundlers / `import 'p5.export'`
 *   - p5.export.min.js    — UMD, drop-in `<script>` (after the p5 script)
 */
export default defineConfig({
  root: '.',
  server: {
    open: '/examples/index.html'
  },
  build: {
    lib: {
      entry: resolve(__dirname, 'src/index.js'),
      name: 'p5Export',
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
