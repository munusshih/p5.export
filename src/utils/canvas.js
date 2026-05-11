/**
 * Resolve the underlying HTMLCanvasElement from a p5 instance, regardless of
 * whether the user is in global or instance mode and whether they passed in
 * a p5.Graphics object.
 *
 * @param {any} p   p5 instance, p5.Graphics, or HTMLCanvasElement
 */
export function getCanvas(p) {
  if (!p) return getGlobalCanvas();
  if (p instanceof HTMLCanvasElement) return p;
  // p5.Graphics / p5 instance both expose .elt or .canvas
  if (p.canvas instanceof HTMLCanvasElement) return p.canvas;
  if (p.elt instanceof HTMLCanvasElement) return p.elt;
  // Fall through — try the global
  return getGlobalCanvas();
}

function getGlobalCanvas() {
  // In global mode, p5 stores the active canvas on the window-bound _renderer.
  // The safest cross-version path: query the DOM for the canvas p5 creates.
  const fromP5 = document.querySelector('canvas.p5Canvas');
  if (fromP5) return fromP5;
  // Last resort
  return document.querySelector('canvas');
}
