/**
 * Trigger a browser download for a Blob. The temporary anchor is removed
 * synchronously after click; the object URL is revoked on the next tick.
 *
 * @param {Blob} blob
 * @param {string} filename
 */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Stamp a filename with the current timestamp when the user didn't supply
 * one. Format: `sketch-2026-05-10T12-34-56.png`.
 */
export function defaultFilename(ext, base = 'sketch') {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').replace(/Z$/, '');
  return `${base}-${ts}.${ext}`;
}

/**
 * Append `.ext` if the user-supplied name doesn't already end in it.
 */
export function ensureExt(filename, ext) {
  const lower = filename.toLowerCase();
  return lower.endsWith('.' + ext.toLowerCase()) ? filename : `${filename}.${ext}`;
}
