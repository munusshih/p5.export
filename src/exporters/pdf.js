import { defaultFilename, ensureExt } from '../utils/download.js';
import { getCanvas } from '../utils/canvas.js';
import { withPixelDensity, highResViaReplay } from '../utils/scale.js';

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

// jspdf is heavy (it ships html2canvas + dompurify). To keep the core
// bundle slim — especially the UMD drop-in build — it's marked external
// and loaded on first use, either from a pre-included global or via a
// dynamic ESM import.
let _jsPDFPromise = null;
function loadJsPDF() {
  if (_jsPDFPromise) return _jsPDFPromise;
  _jsPDFPromise = (async () => {
    if (typeof window !== 'undefined') {
      if (window.jspdf && window.jspdf.jsPDF) return window.jspdf.jsPDF;
      if (window.jsPDF) return window.jsPDF;
    }
    try {
      const mod = await import('jspdf');
      if (mod && mod.jsPDF) return mod.jsPDF;
    } catch (_) { /* fall through to the helpful error below */ }
    throw new Error(
      '[p5.export] savePDF requires jspdf. Install it (npm i jspdf) or include ' +
      '<script src="https://cdn.jsdelivr.net/npm/jspdf@2/dist/jspdf.umd.min.js"></script> before your sketch.'
    );
  })();
  return _jsPDFPromise;
}

/**
 * PDF export. Embeds the rasterized canvas at its native pixel size on a
 * page that matches the canvas dimensions (in points, 1:1 with pixels —
 * keeps the math obvious for creative-coding output).
 */
export function attachPDFExport(p5, fn) {
  /**
   * Save the current canvas as a single-page PDF.
   *
   * @param {string} [filename]
   * @param {object} [opts]
   * @param {'p'|'l'|'portrait'|'landscape'} [opts.orientation]
   * @param {'pt'|'mm'|'cm'|'in'} [opts.unit='pt']
   * @param {[number, number]|string} [opts.format]   jspdf page format (e.g. 'a4'); defaults to canvas size
   * @param {'png'|'jpeg'|'webp'} [opts.imageFormat='png']
   * @param {number} [opts.quality]   for JPEG/WebP
   * @param {number} [opts.scale]     1..4 — render the embedded raster at higher pixelDensity
   */
  fn.savePDF = async function (filename, opts = {}) {
    const canvas = getCanvas(this);
    if (!canvas) throw new Error('[p5.export] savePDF: no canvas found');

    const jsPDF = await loadJsPDF();
    const imageFormat = (opts.imageFormat || 'png').toUpperCase();
    const mime = imageFormat === 'JPEG' ? 'image/jpeg'
              : imageFormat === 'WEBP' ? 'image/webp'
              : 'image/png';

    // The page is sized off the LOGICAL canvas dimensions, regardless of
    // scale — `scale` just bumps the embedded raster's pixel density so the
    // PDF prints crisper. Resolve the source dataURL via the same priority
    // ladder as the image exports: live canvas → op-replay (preserves
    // trails at high res) → withPixelDensity redraw fallback.
    const wLogical = canvas.width;
    const hLogical = canvas.height;
    const fmt = imageFormat === 'JPEG' ? 'jpg' : imageFormat === 'WEBP' ? 'webp' : 'png';
    const scale = opts.scale;
    let dataUrl;
    if (!scale || scale <= 1 || scale <= (this.pixelDensity ? this.pixelDensity() : 1)) {
      dataUrl = canvas.toDataURL(mime, opts.quality);
    } else {
      const replayed = await highResViaReplay(this, scale, fmt, opts.quality);
      if (replayed) {
        dataUrl = await blobToDataURL(replayed);
      } else {
        dataUrl = await withPixelDensity(this, scale, () => getCanvas(this).toDataURL(mime, opts.quality));
      }
    }

    const unit = opts.unit || 'pt';
    const orientation = opts.orientation || (wLogical >= hLogical ? 'l' : 'p');
    const format = opts.format || [wLogical, hLogical];

    const pdf = new jsPDF({ orientation, unit, format });
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();

    // Fit-to-page while preserving aspect ratio.
    const fit = Math.min(pageW / wLogical, pageH / hLogical);
    const drawW = wLogical * fit;
    const drawH = hLogical * fit;
    const x = (pageW - drawW) / 2;
    const y = (pageH - drawH) / 2;

    pdf.addImage(dataUrl, imageFormat, x, y, drawW, drawH);
    pdf.save(filename ? ensureExt(filename, 'pdf') : defaultFilename('pdf'));
    return pdf;
  };
}
