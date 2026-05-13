/**
 * Animated WebP muxer.
 *
 * Why roll this ourselves: there's no `webp-muxer` on npm (unlike
 * mp4-muxer / webm-muxer), and WASM ports of libwebp are ~1 MB which
 * doubles the addon size. The WebP RIFF container is small enough to
 * assemble by hand — we just need actual VP8 frame data, which we get
 * for free by asking the browser to encode each frame as a single
 * WebP via `canvas.toBlob('image/webp')` and then slicing out the
 * inner VP8/VP8L chunk.
 *
 * Container layout we emit (per Google's animated WebP spec):
 *   RIFF<size>WEBP
 *   VP8X chunk  (extended-format header, animation flag set)
 *   ANIM chunk  (background color, loop count)
 *   ANMF * N    (one per frame; each wraps a VP8 or VP8L chunk)
 *
 * Browser support note: `canvas.toBlob('image/webp')` is supported in
 * Chrome 23+, Firefox 65+, Safari 16+. Older Safari silently falls
 * back to PNG, which we detect and surface as a clear error so the
 * caller can pick a different format.
 */


/**
 * Encode a VideoBuffer into animated WebP. Yields the resulting Blob.
 *
 * @param {{ frames: Uint8ClampedArray[], width: number, height: number, fps: number }} buffer
 * @param {object} [opts]
 * @param {number} [opts.quality=0.85]    per-frame WebP quality 0..1
 * @param {number} [opts.loop=0]          repeat count; 0 = infinite
 * @param {(progress: number) => void} [opts.onProgress]
 */
export async function encodeAnimatedWebP(buffer, opts = {}) {
  if (!buffer || !buffer.frames.length) {
    throw new Error('[p5.export] encodeAnimatedWebP: buffer has no frames');
  }
  const { width, height, fps, frames } = buffer;
  const quality = clamp01(opts.quality ?? 0.85);
  const loopCount = Math.max(0, opts.loop ?? 0);
  // ANMF stores duration in ms with 24 bits — plenty for normal video.
  const frameDurationMs = Math.max(1, Math.round(1000 / (fps || 30)));

  await assertWebPEncodingSupported(width, height);

  const scratch = document.createElement('canvas');
  scratch.width = width;
  scratch.height = height;
  const sctx = scratch.getContext('2d');
  const imageData = sctx.createImageData(width, height);

  const frameSubChunks = [];
  for (let i = 0; i < frames.length; i++) {
    imageData.data.set(frames[i]);
    sctx.putImageData(imageData, 0, 0);
    const blob = await canvasToWebPBlob(scratch, quality);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    frameSubChunks.push(extractVP8(bytes));
    if (opts.onProgress) opts.onProgress((i + 1) / frames.length);
  }

  const inner = concat([
    makeChunk('VP8X', writeVP8X(width, height)),
    makeChunk('ANIM', writeANIM(loopCount)),
    ...frameSubChunks.map((sub) => makeChunk('ANMF', writeANMF(width, height, frameDurationMs, sub)))
  ]);

  // RIFF wrapper. The size field is everything AFTER the 8-byte RIFF
  // header (including the "WEBP" magic).
  const out = new Uint8Array(8 + 4 + inner.length);
  writeAscii(out, 0, 'RIFF');
  writeUint32LE(out, 4, 4 + inner.length);
  writeAscii(out, 8, 'WEBP');
  out.set(inner, 12);
  return new Blob([out], { type: 'image/webp' });
}

// ── Helpers ─────────────────────────────────────────────────────────────

async function assertWebPEncodingSupported(width, height) {
  const probe = document.createElement('canvas');
  probe.width = Math.min(8, width);
  probe.height = Math.min(8, height);
  const blob = await canvasToWebPBlob(probe, 0.9);
  if (!blob || blob.type !== 'image/webp') {
    throw new Error(
      '[p5.export] This browser doesn\'t encode WebP from canvas — animated WebP export is unavailable. ' +
      'Use MP4 or WebM instead, or try the latest Chrome/Firefox/Safari.'
    );
  }
}

function canvasToWebPBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => b ? resolve(b) : reject(new Error('canvas.toBlob returned null')),
      'image/webp', quality
    );
  });
}

/**
 * Walk the RIFF chunks of a single-frame WebP and pull out the
 * VP8/VP8L chunk that carries the actual image data. Returns the
 * full chunk (id + size + payload), padded to even length per RIFF.
 */
function extractVP8(bytes) {
  // RIFF<4> size<4> WEBP<4> = 12 bytes header
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const id = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
    const size = readUint32LE(bytes, pos + 4);
    const padded = size + (size & 1);
    if (id === 'VP8 ' || id === 'VP8L') {
      return bytes.slice(pos, pos + 8 + padded);
    }
    pos += 8 + padded;
  }
  throw new Error('[p5.export] no VP8/VP8L chunk found in encoded WebP frame');
}

function writeVP8X(width, height) {
  // 10 bytes: flags(1) + reserved(3) + canvasW-1(3) + canvasH-1(3)
  const buf = new Uint8Array(10);
  buf[0] = 0x02; // animation flag (bit 1). No alpha/ICC/EXIF flags.
  writeUint24LE(buf, 4, width  - 1);
  writeUint24LE(buf, 7, height - 1);
  return buf;
}

function writeANIM(loopCount) {
  // 6 bytes: bgColor(4 BGRA) + loopCount(2)
  const buf = new Uint8Array(6);
  // Background = transparent black by default.
  writeUint16LE(buf, 4, loopCount);
  return buf;
}

function writeANMF(width, height, durationMs, subChunk) {
  // 16-byte header followed by the inner VP8/VP8L chunk.
  //   frameX(3) frameY(3) frameW-1(3) frameH-1(3) duration(3) flags(1)
  const hdr = new Uint8Array(16);
  writeUint24LE(hdr, 6,  width  - 1);
  writeUint24LE(hdr, 9,  height - 1);
  writeUint24LE(hdr, 12, durationMs);
  hdr[15] = 0x00; // blend with previous (default), do-not-dispose
  const out = new Uint8Array(hdr.length + subChunk.length);
  out.set(hdr, 0);
  out.set(subChunk, hdr.length);
  return out;
}

function makeChunk(id, payload) {
  // RIFF chunks: 4-byte id + 4-byte LE size + payload, padded to even.
  const padBytes = payload.length & 1;
  const out = new Uint8Array(8 + payload.length + padBytes);
  writeAscii(out, 0, id);
  writeUint32LE(out, 4, payload.length);
  out.set(payload, 8);
  // Pad byte is already zero (Uint8Array default).
  return out;
}

function concat(arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) { out.set(a, off); off += a.length; }
  return out;
}

function writeAscii(buf, offset, str) {
  for (let i = 0; i < str.length; i++) buf[offset + i] = str.charCodeAt(i);
}

function writeUint16LE(buf, offset, v) {
  buf[offset]     =  v        & 0xff;
  buf[offset + 1] = (v >> 8)  & 0xff;
}
function writeUint24LE(buf, offset, v) {
  buf[offset]     =  v        & 0xff;
  buf[offset + 1] = (v >> 8)  & 0xff;
  buf[offset + 2] = (v >> 16) & 0xff;
}
function writeUint32LE(buf, offset, v) {
  buf[offset]     =  v        & 0xff;
  buf[offset + 1] = (v >> 8)  & 0xff;
  buf[offset + 2] = (v >> 16) & 0xff;
  buf[offset + 3] = (v >> 24) & 0xff;
}
function readUint32LE(buf, offset) {
  return (
    buf[offset] |
    (buf[offset + 1] << 8) |
    (buf[offset + 2] << 16) |
    ((buf[offset + 3] << 24) >>> 0)
  );
}
function clamp01(x) { return Math.max(0, Math.min(1, x)); }
