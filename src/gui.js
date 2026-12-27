import css from './gui.css?inline';
import { isWebGL } from './utils/canvas.js';

// Inject the GUI stylesheet on first import so the UMD drop-in needs no
// CSS sidecar.
let _styleInjected = false;
function injectStyles() {
  if (_styleInjected || typeof document === 'undefined') return;
  _styleInjected = true;
  const style = document.createElement('style');
  style.setAttribute('data-p5-export', '');
  style.textContent = css;
  document.head.appendChild(style);
}

const IMAGE_FORMATS = [
  { value: 'png',  label: 'PNG (image)' },
  { value: 'jpg',  label: 'JPG (image)' },
  { value: 'webp', label: 'WebP (image)' },
  { value: 'svg',  label: 'SVG (vector)' },
  { value: 'pdf',  label: 'PDF (vector)' }
];
const WEBGL_FORMATS = [
  { value: 'stl', label: 'STL (3D)' },
  { value: 'stl-binary', label: 'STL (binary 3D)' },
  { value: 'obj', label: 'OBJ (3D)' }
];
const VIDEO_FORMATS = [
  { value: 'webm', label: 'WebM (video)' },
  { value: 'mp4',  label: 'MP4 (video)' },
  { value: 'webp', label: 'WebP (animation)' },
  { value: 'gif',  label: 'GIF (animation)' }
];
const SCALE_OPTIONS = [
  { value: '1', label: '1×' },
  { value: '2', label: '2×' },
  { value: '3', label: '3×' },
  { value: '4', label: '4×' }
];
const SCALE_APPLIES_TO_IMAGE = new Set(['png', 'jpg', 'webp', 'pdf']);

const PLAY_ICON  = '<path d="M2 1.2 L9 5 L2 8.8 Z" fill="currentColor"/>';
const PAUSE_ICON = '<rect x="2" y="1.5" width="2" height="7" rx="0.5" fill="currentColor"/>' +
                   '<rect x="6" y="1.5" width="2" height="7" rx="0.5" fill="currentColor"/>';

// The whole panel as a single HTML template — far easier to scan than the
// imperative `h()` calls we had before. Elements that JS needs to read
// or mutate are tagged with `data-el="…"` and pulled into `this.<name>`
// in the constructor. Click handlers are wired via `data-action="…"`.
const PANEL_HTML = `
<div class="p5export-panel">
  <div class="p5export-header" data-el="header">
    <span class="p5export-title" data-el="title">
      <span class="p5export-brand-mark">p5*</span>
      <span>export</span>
    </span>
    <button class="p5export-toggle" data-el="collapseToggle" data-action="toggleCollapsed" title="Collapse" aria-label="Collapse export panel" aria-expanded="true">−</button>
  </div>

  <div class="p5export-tabs">
    <button class="p5export-tab is-active" data-tab="image">Image</button>
    <button class="p5export-tab" data-tab="video">Video</button>
  </div>

  <div class="p5export-body">
    <!-- IMAGE TAB ─────────────────────────────────────────────────── -->
    <div class="p5export-view" data-view="image">
      <div class="p5export-row">
        <label>Format</label>
        <select class="p5export-select" data-el="imageFormat"></select>
      </div>
      <div class="p5export-row" data-el="imageScaleRow">
        <label>Scale</label>
        <select class="p5export-select" data-el="imageScale"></select>
      </div>
      <div class="p5export-row" data-el="svgOutlineRow" hidden>
        <label>Text</label>
        <label class="p5export-check">
          <input type="checkbox" data-el="svgOutline" checked> Outline (vector)
        </label>
      </div>
      <div class="p5export-row">
        <label>Name</label>
        <input class="p5export-input" type="text" placeholder="filename" data-el="imageFilename">
      </div>
      <div class="p5export-status" data-el="geometryNote" hidden>Mesh only: materials, textures, lights, and camera effects are not included. For stateful sketches, use setExportGeometry().</div>
      <button class="p5export-btn" data-action="saveImage">Export</button>
      <div class="p5export-status" data-el="imageStatus" hidden></div>
    </div>

    <!-- VIDEO TAB ─────────────────────────────────────────────────── -->
    <div class="p5export-view" data-view="video" hidden>
      <div class="p5export-row">
        <label>Format</label>
        <select class="p5export-select" data-el="videoFormat"></select>
      </div>
      <div class="p5export-row">
        <label>Duration</label>
        <input class="p5export-input" type="number" min="0.5" step="0.5" value="3" data-el="videoDuration">
      </div>
      <div class="p5export-row">
        <label>Scale</label>
        <select class="p5export-select" data-el="videoScale"></select>
      </div>
      <div class="p5export-row">
        <label>Name</label>
        <input class="p5export-input" type="text" placeholder="filename" data-el="videoFilename">
      </div>
      <div class="p5export-preview" data-el="previewWrap" hidden>
        <canvas class="p5export-preview-canvas" data-el="previewCanvas"></canvas>
        <div class="p5export-preview-controls">
          <button class="p5export-play" data-action="togglePreview" title="Play / pause">
            <svg viewBox="0 0 10 10" data-el="playIcon">${PLAY_ICON}</svg>
          </button>
          <input class="p5export-timeline" type="range" min="0" max="0" step="1" value="0" data-el="timeline">
          <span class="p5export-time" data-el="timeLabel">0:00</span>
        </div>
      </div>
      <button class="p5export-btn" data-action="videoPrimary" data-el="videoPrimaryBtn">Record</button>
      <button class="p5export-btn is-ghost" data-action="resetVideo" data-el="rerecordBtn" hidden>Re-record</button>
      <div class="p5export-status" data-el="recordedStatus" hidden></div>
    </div>
  </div>
</div>`.trim();

/**
 * The export panel. Two tabs (Image / Video), both built from the
 * `PANEL_HTML` template above. The video tab has three states (idle,
 * recording, recorded) but renders into a single persistent layout —
 * only the primary button text + visibility of preview/rerecord change.
 */
class ExportPanel {
  constructor(p5Instance, opts = {}) {
    injectStyles();
    this.p = p5Instance;
    this.opts = opts;
    this.tab = 'image';
    this.videoState = 'idle';   // 'idle' | 'recording' | 'recorded' | 'encoding'
    this.buffer = null;
    this._statusTimer = null;

    // Parse the template once into a real DOM element.
    this.el = document.createRange()
      .createContextualFragment(PANEL_HTML)
      .firstElementChild;

    // Mirror every `data-el` node as a property on `this` so the rest of
    // the class can read/mutate them by name (`this.imageFormat`, etc.).
    for (const node of this.el.querySelectorAll('[data-el]')) {
      this[node.dataset.el] = node;
    }

    // Hook up declarative event wiring.
    for (const node of this.el.querySelectorAll('[data-action]')) {
      node.addEventListener('click', () => {
        const m = this[`_${node.dataset.action}`];
        if (typeof m === 'function') m.call(this);
      });
    }
    for (const node of this.el.querySelectorAll('[data-tab]')) {
      node.addEventListener('click', () => this._switchTab(node.dataset.tab));
    }

    this._populateOptions();
    this._wireExtras();

    if (this.opts.title) this.title.textContent = this.opts.title;
    if (this.opts.collapsed) this.el.classList.add('is-collapsed');
    this._syncCollapsedState();
    (opts.parent || document.body).appendChild(this.el);
    this._wireDrag();
  }

  // ─── Bootstrapping helpers ─────────────────────────────────────────────

  _populateOptions() {
    const imageFormats = isWebGL(this.p) ? [...IMAGE_FORMATS, ...WEBGL_FORMATS] : IMAGE_FORMATS;
    this.imageFormat.innerHTML  = optionsHTML(imageFormats);
    this.imageScale.innerHTML   = optionsHTML(SCALE_OPTIONS);
    this.videoFormat.innerHTML  = optionsHTML(VIDEO_FORMATS);
    this.videoScale.innerHTML   = optionsHTML(SCALE_OPTIONS);

    if (this.opts.filename) {
      this.imageFilename.value = this.opts.filename;
      this.videoFilename.value = this.opts.filename;
    }
  }

  _wireExtras() {
    this.imageFormat.addEventListener('change', () => this._refreshImageScaleEnabled());
    this._refreshImageScaleEnabled();
    this.timeline.addEventListener('input', () => {
      this._pausePreview();
      this._previewFrame = Number(this.timeline.value);
      this._renderPreviewFrame();
    });
  }

  _toggleCollapsed() {
    this.el.classList.toggle('is-collapsed');
    this._syncCollapsedState();
  }

  _syncCollapsedState() {
    const collapsed = this.el.classList.contains('is-collapsed');
    this.collapseToggle.textContent = collapsed ? '+' : '−';
    this.collapseToggle.title = collapsed ? 'Expand' : 'Collapse';
    this.collapseToggle.setAttribute('aria-label', `${collapsed ? 'Expand' : 'Collapse'} export panel`);
    this.collapseToggle.setAttribute('aria-expanded', String(!collapsed));
  }

  _switchTab(tab) {
    this.tab = tab;
    for (const btn of this.el.querySelectorAll('[data-tab]')) {
      btn.classList.toggle('is-active', btn.dataset.tab === tab);
    }
    for (const view of this.el.querySelectorAll('[data-view]')) {
      view.toggleAttribute('hidden', view.dataset.view !== tab);
    }
  }

  // ─── Image tab ─────────────────────────────────────────────────────────

  /** Scale only applies to raster formats; grey it out for SVG. */
  _refreshImageScaleEnabled() {
    const fmt = this.imageFormat.value;
    const enabled = SCALE_APPLIES_TO_IMAGE.has(fmt);
    this.imageScale.disabled = !enabled;
    this.imageScaleRow.style.opacity = enabled ? '' : '0.45';
    // The "outline text" toggle only makes sense for SVG.
    if (this.svgOutlineRow) this.svgOutlineRow.toggleAttribute('hidden', fmt !== 'svg' || this.p.hasNativeSVG());
    if (this.geometryNote) this.geometryNote.toggleAttribute('hidden', !['stl', 'stl-binary', 'obj'].includes(fmt));
  }

  async _saveImage() {
    const fmt = this.imageFormat.value;
    const name = this.imageFilename.value || undefined;
    const scale = Number(this.imageScale.value) || 1;
    const opts = SCALE_APPLIES_TO_IMAGE.has(fmt) ? { scale } : undefined;
    const tag = `${fmt.toUpperCase()}${opts && scale > 1 ? ` @ ${scale}×` : ''}`;
    this._setStatus(this.imageStatus, `Saving ${tag}…`);
    try {
      if (fmt === 'png')       await this.p.savePNG(name, opts);
      else if (fmt === 'jpg')  await this.p.saveJPG(name, opts);
      else if (fmt === 'webp') await this.p.saveWebP(name, opts);
      else if (fmt === 'svg')  await this.p.saveSVG(name, { outlineText: !!(this.svgOutline && this.svgOutline.checked) });
      else if (fmt === 'pdf')  await this.p.savePDF(name, opts);
      else if (fmt === 'stl' || fmt === 'stl-binary' || fmt === 'obj') {
        const blob = fmt === 'obj' ? this.p.saveOBJ(name) : this.p.saveSTL(name, { binary: fmt === 'stl-binary' });
        this._setStatus(this.imageStatus, `Saved ${fmt === 'obj' ? 'OBJ' : 'STL'}: ${blob.geometryInfo.triangles.toLocaleString()} triangles.`, '', 4000);
        return;
      }
      this._setStatus(this.imageStatus, fmt === 'svg' && this.p.hasNativeSVG() ? 'SVG export queued for the next frame.' : `Saved ${tag}.`, '', 2000);
    } catch (err) {
      console.error(err);
      this._setStatus(this.imageStatus, `Error: ${err.message}`, 'error');
    }
  }

  // ─── Video tab ─────────────────────────────────────────────────────────

  /** Cycle: idle → recording → recorded → encoding → recorded. */
  _videoPrimary() {
    if (this.videoState === 'idle')      return this._startRecording();
    if (this.videoState === 'recording') return this._stopRecording();
    if (this.videoState === 'recorded')  return this._export(this.videoFormat.value);
  }

  _startRecording() {
    const duration = Number(this.videoDuration.value) || undefined;
    const scale = Number(this.videoScale.value) || 1;
    try {
      this.buffer = this.p.createVideoBuffer({ duration, scale });
    } catch (err) {
      console.error(err);
      this._setStatus(this.recordedStatus, `Error: ${err.message}`, 'error');
      return;
    }
    this.videoState = 'recording';
    this._updateVideoState();

    const start = performance.now();
    this._statusTimer = setInterval(() => {
      const elapsed = (performance.now() - start) / 1000;
      const tail = duration ? ` / ${duration.toFixed(1)}s` : '';
      this._setStatus(this.recordedStatus,
        `Recording ${elapsed.toFixed(1)}s${tail} · ${this.buffer.framesRecorded} frames`);
      if (!this.buffer.recording) this._finishRecording();
    }, 100);
  }

  _stopRecording() {
    if (this.buffer) this.buffer.stop();
    this._finishRecording();
  }

  _finishRecording() {
    clearInterval(this._statusTimer);
    this._statusTimer = null;
    if (!this.buffer) return;
    this.videoState = 'recorded';
    this._setStatus(this.recordedStatus, '');
    this._initPreview();
    this._updateVideoState();
  }

  async _export(format) {
    if (!this.buffer) return;
    const name = this.videoFilename.value || undefined;
    const wasState = this.videoState;
    this.videoState = 'encoding';
    this._updateVideoState();
    this._setStatus(this.recordedStatus, `Encoding ${format.toUpperCase()}…`);
    try {
      await this.p.exportVideoBuffer(this.buffer, {
        format, filename: name,
        onProgress: (p) => this._setStatus(this.recordedStatus,
          `Encoding ${format.toUpperCase()}… ${Math.round(p * 100)}%`)
      });
      this._setStatus(this.recordedStatus, `Saved ${format.toUpperCase()}.`, '', 2000);
    } catch (err) {
      console.error(err);
      this._setStatus(this.recordedStatus, `Error: ${err.message}`, 'error');
    } finally {
      this.videoState = wasState;
      this._updateVideoState();
    }
  }

  _resetVideo() {
    this._pausePreview();
    if (this.buffer) this.buffer.clear();
    this.buffer = null;
    this._setStatus(this.recordedStatus, '');
    this.videoState = 'idle';
    this._updateVideoState();
  }

  /** Drive every video-tab visual difference from one place. */
  _updateVideoState() {
    const s = this.videoState;
    const hasRecording = s === 'recorded' || s === 'encoding';
    const formLocked = s === 'recording';

    this.videoFormat.disabled   = formLocked;
    this.videoDuration.disabled = formLocked;
    this.videoScale.disabled    = formLocked;
    this.videoFilename.disabled = formLocked;

    this.previewWrap.toggleAttribute('hidden', !hasRecording);
    this.rerecordBtn.toggleAttribute('hidden', !hasRecording);

    this.videoPrimaryBtn.className = 'p5export-btn' + (s === 'recording' ? ' is-danger' : '');
    this.videoPrimaryBtn.textContent =
      s === 'recording' ? 'Stop' :
      hasRecording      ? 'Export' :
                          'Record';

    const encoding = s === 'encoding';
    this.videoPrimaryBtn.disabled = encoding;
    this.rerecordBtn.disabled     = encoding;
  }

  // ─── Preview player ────────────────────────────────────────────────────

  _initPreview() {
    if (!this.buffer || !this.buffer.frames.length) return;
    const PREVIEW_MAX = 320;
    const srcW = this.buffer.width;
    const srcH = this.buffer.height;
    const scale = Math.min(1, PREVIEW_MAX / Math.max(srcW, srcH));
    this.previewCanvas.width  = Math.max(1, Math.round(srcW * scale));
    this.previewCanvas.height = Math.max(1, Math.round(srcH * scale));
    this._previewCtx = this.previewCanvas.getContext('2d');
    this._previewSrc = document.createElement('canvas');
    this._previewSrc.width = srcW;
    this._previewSrc.height = srcH;
    this._previewSrcCtx = this._previewSrc.getContext('2d');
    this._previewImageData = this._previewSrcCtx.createImageData(srcW, srcH);
    this._previewFrame = 0;
    this._previewPlaying = false;
    this._previewRaf = null;
    this.timeline.min = '0';
    this.timeline.max = String(this.buffer.frames.length - 1);
    this.timeline.value = '0';
    this.playIcon.innerHTML = PLAY_ICON;
    this._renderPreviewFrame();
  }

  _renderPreviewFrame() {
    if (!this.buffer || !this._previewCtx) return;
    const idx = Math.max(0, Math.min(this.buffer.frames.length - 1, this._previewFrame));
    const frame = this.buffer.frames[idx];
    if (!frame) return;
    this._previewImageData.data.set(frame);
    this._previewSrcCtx.putImageData(this._previewImageData, 0, 0);
    this._previewCtx.clearRect(0, 0, this.previewCanvas.width, this.previewCanvas.height);
    this._previewCtx.drawImage(
      this._previewSrc,
      0, 0, this._previewSrc.width, this._previewSrc.height,
      0, 0, this.previewCanvas.width, this.previewCanvas.height
    );
    this.timeline.value = String(idx);
    const fps = this.buffer.fps || 30;
    // Decimal seconds — the M:SS format always rounded down by ~1 frame,
    // so a 3-second recording showed "0:02" at the slider's max. `0.0s`
    // → `3.0s` matches what the user actually recorded.
    this.timeLabel.textContent = `${(idx / fps).toFixed(1)}s`;
  }

  _togglePreview() {
    if (!this.buffer) return;
    if (this._previewPlaying) this._pausePreview();
    else this._playPreview();
  }

  _playPreview() {
    if (!this.buffer || !this.buffer.frames.length) return;
    this._previewPlaying = true;
    this.playIcon.innerHTML = PAUSE_ICON;
    const fps = this.buffer.fps || 30;
    const frameMs = 1000 / fps;
    let last = performance.now();
    const tick = (now) => {
      if (!this._previewPlaying) return;
      const elapsed = now - last;
      if (elapsed >= frameMs) {
        last = now - (elapsed % frameMs);
        this._previewFrame++;
        if (this._previewFrame >= this.buffer.frames.length) this._previewFrame = 0;
        this._renderPreviewFrame();
      }
      this._previewRaf = requestAnimationFrame(tick);
    };
    this._previewRaf = requestAnimationFrame(tick);
  }

  _pausePreview() {
    if (!this._previewPlaying) return;
    this._previewPlaying = false;
    if (this._previewRaf) cancelAnimationFrame(this._previewRaf);
    this._previewRaf = null;
    this.playIcon.innerHTML = PLAY_ICON;
  }

  // ─── Status helper ─────────────────────────────────────────────────────

  /**
   * Update a status element. Empty message → element hidden (so it
   * doesn't reserve vertical space). `kind === 'error'` paints it red;
   * any other value clears existing modifier classes.
   */
  _setStatus(el, msg, kind = '', clearAfter = 0) {
    el.textContent = msg || '';
    el.toggleAttribute('hidden', !msg);
    el.classList.toggle('is-error', kind === 'error');
    if (clearAfter && msg) {
      setTimeout(() => {
        if (el.textContent === msg) this._setStatus(el, '');
      }, clearAfter);
    }
  }

  // ─── Dragging ──────────────────────────────────────────────────────────

  _wireDrag() {
    const VIEWPORT_GAP = 8;
    let startX = 0, startY = 0, origX = 0, origY = 0;
    let dragging = false, activePointer = null;

    const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));
    const positionWithinViewport = (left, top) => {
      const r = this.el.getBoundingClientRect();
      const maxLeft = window.innerWidth - r.width - VIEWPORT_GAP;
      const maxTop = window.innerHeight - r.height - VIEWPORT_GAP;
      this.el.style.left = clamp(left, VIEWPORT_GAP, maxLeft) + 'px';
      this.el.style.top = clamp(top, VIEWPORT_GAP, maxTop) + 'px';
      this.el.style.right = 'auto';
    };

    this._clampToViewport = () => {
      const r = this.el.getBoundingClientRect();
      positionWithinViewport(r.left, r.top);
    };

    const onMove = (e) => {
      if (!dragging || e.pointerId !== activePointer) return;
      positionWithinViewport(
        origX + e.clientX - startX,
        origY + e.clientY - startY
      );
    };
    const onUp = (e) => {
      if (!dragging || e.pointerId !== activePointer) return;
      dragging = false;
      if (this.header.hasPointerCapture(activePointer)) {
        this.header.releasePointerCapture(activePointer);
      }
      activePointer = null;
    };

    const onDown = (e) => {
      if (e.button !== 0 || e.target.closest('.p5export-toggle')) return;
      e.preventDefault();
      dragging = true;
      activePointer = e.pointerId;
      startX = e.clientX; startY = e.clientY;
      const r = this.el.getBoundingClientRect();
      origX = r.left; origY = r.top;
      positionWithinViewport(origX, origY);
      this.header.setPointerCapture(activePointer);
    };

    this.header.addEventListener('pointerdown', onDown);
    this.header.addEventListener('pointermove', onMove);
    this.header.addEventListener('pointerup', onUp);
    this.header.addEventListener('pointercancel', onUp);
    window.addEventListener('resize', this._clampToViewport);

    // Tab changes, collapse/expand, and video previews all change the panel
    // height. Re-clamp after any such layout change so the bottom edge cannot
    // grow beyond the viewport even when the user is not actively dragging.
    if (typeof ResizeObserver !== 'undefined') {
      this._dragResizeObserver = new ResizeObserver(this._clampToViewport);
      this._dragResizeObserver.observe(this.el);
    }

    this._dragHandlers = { onDown, onMove, onUp };
    this._clampToViewport();
  }

  destroy() {
    clearInterval(this._statusTimer);
    this._pausePreview();
    if (this.buffer) this.buffer.clear();
    if (this._dragHandlers) {
      this.header.removeEventListener('pointerdown', this._dragHandlers.onDown);
      this.header.removeEventListener('pointermove', this._dragHandlers.onMove);
      this.header.removeEventListener('pointerup', this._dragHandlers.onUp);
      this.header.removeEventListener('pointercancel', this._dragHandlers.onUp);
    }
    if (this._clampToViewport) window.removeEventListener('resize', this._clampToViewport);
    if (this._dragResizeObserver) this._dragResizeObserver.disconnect();
    this.el.remove();
  }
}

function optionsHTML(items) {
  return items.map((o) => `<option value="${o.value}">${o.label}</option>`).join('');
}

export function attachGUI(p5, fn, lifecycles) {
  /**
   * Mount the export GUI panel. Idempotent — returns the existing panel
   * with merged opts if one is already mounted.
   *
   * You usually don't need to call this; it auto-mounts after setup().
   */
  fn.createExportGUI = function (opts = {}) {
    if (this._p5ExportPanel) {
      Object.assign(this._p5ExportPanel.opts, opts);
      return this._p5ExportPanel;
    }
    const panel = new ExportPanel(this, opts);
    this._p5ExportPanel = panel;
    return panel;
  };

  fn.removeExportGUI = function () {
    if (this._p5ExportPanel) {
      this._p5ExportPanel.destroy();
      this._p5ExportPanel = null;
    }
  };

  // Auto-mount after setup() runs. Opt out with
  //   `window.p5ExportConfig = { autoGUI: false }`
  // BEFORE the addon script loads.
  if (lifecycles && typeof lifecycles === 'object') {
    const prev = lifecycles.postsetup;
    lifecycles.postsetup = function () {
      if (typeof prev === 'function') prev.call(this);
      const cfg = (typeof window !== 'undefined' && window.p5ExportConfig) || {};
      if (cfg.autoGUI === false) return;
      if (this._p5ExportPanel) return;
      this.createExportGUI();
    };
  }
}
