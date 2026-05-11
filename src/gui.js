import css from './gui.css?inline';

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

const SCALE_OPTIONS = [
  { value: '1', label: '1×' },
  { value: '2', label: '2×' },
  { value: '3', label: '3×' },
  { value: '4', label: '4×' }
];

/** Affected formats: raster only. Vector formats ignore scale. */
const SCALE_APPLIES_TO_IMAGE = new Set(['png', 'jpg', 'webp', 'pdf']);

function buildScaleSelect() {
  return h('select', { class: 'p5export-select' },
    SCALE_OPTIONS.map((o) => h('option', { value: o.value }, o.label))
  );
}

/** Tiny DOM helper. */
function h(tag, attrs = {}, children = []) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k === 'style') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const child of [].concat(children)) {
    if (child == null) continue;
    el.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

const row = (label, input) =>
  h('div', { class: 'p5export-row' }, [h('label', {}, label), input]);

/**
 * The export panel. Two tabs:
 *
 *  - Image: pick a format, hit Save. PNG/JPG/WebP/SVG/PDF.
 *  - Video: record once into a raw-frame buffer, then export the same
 *    recording to GIF, WebM, or MP4 without re-recording.
 *
 * The video tab is a small state machine: idle → recording → recorded.
 * "Re-record" resets back to idle and frees the previous buffer.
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
    this.el = this._build();
    (opts.parent || document.body).appendChild(this.el);
    this._wireDrag();
  }

  // ─── Build ──────────────────────────────────────────────────────────────

  _build() {
    const title = h('span', { class: 'p5export-title' }, this.opts.title || 'Export');
    const toggle = h('button', {
      class: 'p5export-toggle', title: 'Collapse',
      onclick: () => this.el.classList.toggle('is-collapsed')
    }, '–');

    this.header = h('div', { class: 'p5export-header' }, [title, toggle]);

    this.imageTabBtn = h('button', {
      class: 'p5export-tab is-active',
      onclick: () => this._switchTab('image')
    }, 'Image');
    this.videoTabBtn = h('button', {
      class: 'p5export-tab',
      onclick: () => this._switchTab('video')
    }, 'Video');
    const tabBar = h('div', { class: 'p5export-tabs' }, [this.imageTabBtn, this.videoTabBtn]);

    this.imageView = this._buildImageView();
    this._refreshImageScaleEnabled();
    this.videoView = this._buildVideoView();
    this.videoView.style.display = 'none';

    this.body = h('div', { class: 'p5export-body' }, [this.imageView, this.videoView]);

    return h('div', {
      class: 'p5export-panel' + (this.opts.collapsed ? ' is-collapsed' : '')
    }, [this.header, tabBar, this.body]);
  }

  _buildImageView() {
    this.imageFormat = h('select', { class: 'p5export-select' },
      IMAGE_FORMATS.map((f) => h('option', { value: f.value }, f.label))
    );
    this.imageFormat.addEventListener('change', () => this._refreshImageScaleEnabled());

    this.imageScale = buildScaleSelect();
    this.imageScaleRow = row('Scale', this.imageScale);

    this.imageFilename = h('input', {
      class: 'p5export-input', type: 'text', placeholder: 'filename (optional)',
      value: this.opts.filename || ''
    });
    this.imageSaveBtn = h('button', {
      class: 'p5export-btn', onclick: () => this._saveImage()
    }, 'Save');
    this.imageStatus = h('div', { class: 'p5export-status' }, '');

    return h('div', { class: 'p5export-view' }, [
      row('Format', this.imageFormat),
      this.imageScaleRow,
      row('Name', this.imageFilename),
      this.imageSaveBtn,
      this.imageStatus
    ]);
  }

  /**
   * Scale only applies to raster formats — SVG renders at any resolution
   * by definition. We grey the dropdown out for SVG so the UI doesn't lie.
   */
  _refreshImageScaleEnabled() {
    const enabled = SCALE_APPLIES_TO_IMAGE.has(this.imageFormat.value);
    this.imageScale.disabled = !enabled;
    this.imageScaleRow.style.opacity = enabled ? '' : '0.45';
  }

  _buildVideoView() {
    // ── Idle controls (capture settings) ────────────────────────────────
    this.videoDuration = h('input', {
      class: 'p5export-input', type: 'number', min: '0.5', step: '0.5', value: '3'
    });
    this.videoFps = h('input', {
      class: 'p5export-input', type: 'number', min: '1', max: '60', value: '30'
    });
    this.videoScale = buildScaleSelect();
    this.videoFilename = h('input', {
      class: 'p5export-input', type: 'text', placeholder: 'filename (optional)',
      value: this.opts.filename || ''
    });
    this.recordBtn = h('button', {
      class: 'p5export-btn', onclick: () => this._startRecording()
    }, 'Record');

    this.idleView = h('div', { class: 'p5export-view' }, [
      row('Duration (s)', this.videoDuration),
      row('FPS', this.videoFps),
      row('Scale', this.videoScale),
      row('Name', this.videoFilename),
      this.recordBtn
    ]);

    // ── Recording controls ──────────────────────────────────────────────
    this.recordingStatus = h('div', { class: 'p5export-status is-active' }, 'Recording…');
    this.stopBtn = h('button', {
      class: 'p5export-btn is-danger', onclick: () => this._stopRecording()
    }, 'Stop');

    this.recordingView = h('div', { class: 'p5export-view' }, [this.recordingStatus, this.stopBtn]);
    this.recordingView.style.display = 'none';

    // ── Recorded controls (multi-format export) ─────────────────────────
    this.recordedSummary = h('div', { class: 'p5export-status' }, '');
    this.recordedStatus  = h('div', { class: 'p5export-status' }, '');
    this.exportGifBtn  = h('button', { class: 'p5export-btn',          onclick: () => this._export('gif')  }, 'GIF');
    this.exportWebmBtn = h('button', { class: 'p5export-btn',          onclick: () => this._export('webm') }, 'WebM');
    this.exportMp4Btn  = h('button', { class: 'p5export-btn',          onclick: () => this._export('mp4')  }, 'MP4');
    this.rerecordBtn   = h('button', { class: 'p5export-btn is-secondary', onclick: () => this._resetVideo() }, 'Re-record');

    this.recordedView = h('div', { class: 'p5export-view' }, [
      this.recordedSummary,
      row('Name', this.videoFilename),  // reused — same filename input
      h('div', { class: 'p5export-grid-3' }, [this.exportGifBtn, this.exportWebmBtn, this.exportMp4Btn]),
      this.rerecordBtn,
      this.recordedStatus
    ]);
    this.recordedView.style.display = 'none';

    return h('div', {}, [this.idleView, this.recordingView, this.recordedView]);
  }

  // ─── Tab switching ─────────────────────────────────────────────────────

  _switchTab(tab) {
    this.tab = tab;
    this.imageTabBtn.classList.toggle('is-active', tab === 'image');
    this.videoTabBtn.classList.toggle('is-active', tab === 'video');
    this.imageView.style.display = tab === 'image' ? '' : 'none';
    this.videoView.style.display = tab === 'video' ? '' : 'none';
  }

  // ─── Image tab ─────────────────────────────────────────────────────────

  async _saveImage() {
    const fmt = this.imageFormat.value;
    const name = this.imageFilename.value || undefined;
    const scale = Number(this.imageScale.value) || 1;
    const opts = SCALE_APPLIES_TO_IMAGE.has(fmt) ? { scale } : undefined;
    const tag = `${fmt.toUpperCase()}${opts && scale > 1 ? ` @ ${scale}×` : ''}`;
    this._setImageStatus(`Saving ${tag}…`, 'active');
    try {
      if (fmt === 'png')  await this.p.savePNG(name, opts);
      else if (fmt === 'jpg')  await this.p.saveJPG(name, opts);
      else if (fmt === 'webp') await this.p.saveWebP(name, opts);
      else if (fmt === 'svg')  this.p.saveSVG(name);
      else if (fmt === 'pdf')  await this.p.savePDF(name, opts);
      this._setImageStatus(`Saved ${tag}.`, 'success', 2000);
    } catch (err) {
      console.error(err);
      this._setImageStatus(`Error: ${err.message}`, 'error');
    }
  }

  // ─── Video tab ─────────────────────────────────────────────────────────

  _startRecording() {
    const duration = Number(this.videoDuration.value) || undefined;
    const fps = Number(this.videoFps.value) || 30;
    const scale = Number(this.videoScale.value) || 1;
    try {
      this.buffer = this.p.createVideoBuffer({ duration, fps, scale });
    } catch (err) {
      console.error(err);
      this._setVideoStatus(`Error: ${err.message}`, 'error');
      return;
    }
    this.videoState = 'recording';
    this._updateVideoState();

    const start = performance.now();
    this._statusTimer = setInterval(() => {
      const elapsed = (performance.now() - start) / 1000;
      const tail = duration ? ` / ${duration.toFixed(1)}s` : '';
      this.recordingStatus.textContent =
        `Recording ${elapsed.toFixed(1)}s${tail} — ${this.buffer.framesRecorded} frames`;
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
    this.recordedSummary.textContent =
      `${this.buffer.framesRecorded} frames · ${this.buffer.capturedSeconds.toFixed(2)}s @ ${this.buffer.fps}fps`;
    this.recordedSummary.classList.add('is-success');
    this._setVideoStatus('Pick a format to export. Same buffer — no re-recording needed.', 'active');
    this._updateVideoState();
  }

  async _export(format) {
    if (!this.buffer) return;
    const name = this.videoFilename.value || undefined;
    const wasState = this.videoState;
    this.videoState = 'encoding';
    this._updateVideoState();
    this._setVideoStatus(`Encoding ${format.toUpperCase()}…`, 'active');
    try {
      await this.p.exportVideoBuffer(this.buffer, {
        format, filename: name,
        onProgress: (p) => this._setVideoStatus(
          `Encoding ${format.toUpperCase()}… ${Math.round(p * 100)}%`, 'active'
        )
      });
      this._setVideoStatus(`Saved ${format.toUpperCase()}.`, 'success');
    } catch (err) {
      console.error(err);
      this._setVideoStatus(`Error: ${err.message}`, 'error');
    } finally {
      this.videoState = wasState;
      this._updateVideoState();
    }
  }

  _resetVideo() {
    if (this.buffer) this.buffer.clear();
    this.buffer = null;
    this.recordedSummary.textContent = '';
    this.recordedSummary.classList.remove('is-success');
    this._setVideoStatus('', '');
    this.videoState = 'idle';
    this._updateVideoState();
  }

  _updateVideoState() {
    const s = this.videoState;
    this.idleView.style.display      = s === 'idle' ? '' : 'none';
    this.recordingView.style.display = s === 'recording' ? '' : 'none';
    this.recordedView.style.display  = (s === 'recorded' || s === 'encoding') ? '' : 'none';

    const encoding = s === 'encoding';
    this.exportGifBtn.disabled  = encoding;
    this.exportWebmBtn.disabled = encoding;
    this.exportMp4Btn.disabled  = encoding;
    this.rerecordBtn.disabled   = encoding;
  }

  // ─── Status helpers ────────────────────────────────────────────────────

  _setImageStatus(msg, kind = '', clearAfter = 0) {
    this._setStatusElement(this.imageStatus, msg, kind, clearAfter);
  }
  _setVideoStatus(msg, kind = '', clearAfter = 0) {
    this._setStatusElement(this.recordedStatus, msg, kind, clearAfter);
  }
  _setStatusElement(el, msg, kind, clearAfter) {
    el.textContent = msg;
    el.classList.remove('is-active', 'is-error', 'is-success');
    if (kind) el.classList.add(`is-${kind}`);
    if (clearAfter) {
      setTimeout(() => {
        if (el.textContent === msg) {
          el.textContent = '';
          el.classList.remove('is-active', 'is-error', 'is-success');
        }
      }, clearAfter);
    }
  }

  // ─── Dragging ──────────────────────────────────────────────────────────

  _wireDrag() {
    let startX = 0, startY = 0, origX = 0, origY = 0, dragging = false;
    const onDown = (e) => {
      if (e.target.closest('.p5export-toggle')) return;
      dragging = true;
      startX = e.clientX; startY = e.clientY;
      const r = this.el.getBoundingClientRect();
      origX = r.left; origY = r.top;
      this.el.style.left = origX + 'px';
      this.el.style.top  = origY + 'px';
      this.el.style.right = 'auto';
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp, { once: true });
    };
    const onMove = (e) => {
      if (!dragging) return;
      this.el.style.left = (origX + e.clientX - startX) + 'px';
      this.el.style.top  = (origY + e.clientY - startY) + 'px';
    };
    const onUp = () => { dragging = false; document.removeEventListener('mousemove', onMove); };
    this.header.addEventListener('mousedown', onDown);
  }

  destroy() {
    clearInterval(this._statusTimer);
    if (this.buffer) this.buffer.clear();
    this.el.remove();
  }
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
  // BEFORE the addon script loads. We previously used `window.p5Export` for
  // this, but the UMD bundle's global name is also `p5Export` — loading the
  // bundle replaced the user's config object. The standalone config object
  // dodges that collision entirely.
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
