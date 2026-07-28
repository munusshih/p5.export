import { defineConfig } from 'vite';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { readFileSync } from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8'));
const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name;
const projectURL = pkg.homepage?.replace(/#readme$/, '') || '';
const banner =
  `/*! ${pkg.name} v${pkg.version} | Created by ${author} | ${pkg.license} License | ${projectURL} */`;

const prependPackageBanner = {
  name: 'prepend-package-banner',
  // generateBundle runs after Vite/esbuild has minified the UMD chunk.
  // Rollup's regular output.banner can be moved inside the UMD wrapper by
  // that minification pass, so prepend it to the final chunk here instead.
  generateBundle(_options, bundle) {
    for (const output of Object.values(bundle)) {
      if (output.type !== 'chunk' || !output.fileName.endsWith('.js')) continue;
      output.code = `${banner}\n${output.code}`;
      // The banner adds one generated line. Keep source-map line positions
      // aligned when Rollup exposes the mutable map on the chunk.
      if (output.map?.mappings) output.map.mappings = `;${output.map.mappings}`;
    }
  }
};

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
  plugins: [prependPackageBanner],
  server: {
    open: '/test/manual/gui-preview.html'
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
