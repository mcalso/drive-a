/**
 * Client-side 256-color Retro Palette & Uncompressed 8-bit Windows BMP Encoder.
 * Converts uploaded photos (with Floyd-Steinberg dithering) or pixel doodles into
 * authentic tiny uncompressed .BMP files that exhibit real single-pixel Bit-Rot!
 */

export const EGA16 = [
  '#000000', '#800000', '#008000', '#808000',
  '#000080', '#800080', '#008080', '#c0c0c0',
  '#808080', '#ff0000', '#00ff00', '#ffff00',
  '#0000ff', '#ff00ff', '#00ffff', '#ffffff',
];

export function buildRetroPalette() {
  const pal = [
    [0, 0, 0], [128, 0, 0], [0, 128, 0], [128, 128, 0],
    [0, 0, 128], [128, 0, 128], [0, 128, 128], [192, 192, 192],
    [128, 128, 128], [255, 0, 0], [0, 255, 0], [255, 255, 0],
    [0, 0, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
  ];
  const steps = [0, 51, 102, 153, 204, 255];
  for (const r of steps) {
    for (const g of steps) {
      for (const b of steps) pal.push([r, g, b]);
    }
  }
  for (let i = 0; i < 24; i++) {
    const v = Math.round(((i + 1) / 25) * 255);
    pal.push([v, v, v]);
  }
  return pal;
}

const RETRO_PALETTE = buildRetroPalette();

function nearestPaletteIndex(r, g, b) {
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < RETRO_PALETTE.length; i++) {
    const p = RETRO_PALETTE[i];
    const dr = r - p[0];
    const dg = g - p[1];
    const db = b - p[2];
    const d = dr * dr + dg * dg + db * db;
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
      if (d === 0) break;
    }
  }
  return bestIdx;
}

/** Encode top-to-bottom palette index Uint8Array into a valid 8-bit BMP Uint8Array. */
export function encodeIndexedBmpBytes(width, height, indices) {
  const rowStride = (width + 3) & ~3;
  const pixelDataSize = rowStride * height;
  const dataOffset = 54 + 1024;
  const fileSize = dataOffset + pixelDataSize;
  const buf = new Uint8Array(fileSize);
  const dv = new DataView(buf.buffer);

  buf[0] = 0x42; // 'B'
  buf[1] = 0x4d; // 'M'
  dv.setUint32(2, fileSize, true);
  dv.setUint32(10, dataOffset, true);
  dv.setUint32(14, 40, true);
  dv.setInt32(18, width, true);
  dv.setInt32(22, height, true);
  dv.setUint16(26, 1, true);
  dv.setUint16(28, 8, true);
  dv.setUint32(30, 0, true);
  dv.setUint32(34, pixelDataSize, true);
  dv.setInt32(38, 2835, true);
  dv.setInt32(42, 2835, true);
  dv.setUint32(46, 256, true);
  dv.setUint32(50, 256, true);

  for (let i = 0; i < 256; i++) {
    const [r, g, b] = RETRO_PALETTE[i];
    const off = 54 + i * 4;
    buf[off] = b;
    buf[off + 1] = g;
    buf[off + 2] = r;
    buf[off + 3] = 0;
  }

  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * width;
    const dstRow = dataOffset + y * rowStride;
    for (let x = 0; x < width; x++) {
      buf[dstRow + x] = indices[srcRow + x] & 0xff;
    }
  }
  return buf;
}

/**
 * Encode an Image / HTMLImageElement into a crisp, uncompressed 24-bit True-Color Windows BMP.
 * Zero dithering noise, 16.7M colors, authentic 1995 .BMP format, and safe for single-pixel Bit-Rot!
 */
export function imageElementToTrueColorBmp(img, maxDim = 240) {
  const srcW = img.naturalWidth || img.width || 64;
  const srcH = img.naturalHeight || img.height || 64;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(8, Math.round(srcW * scale));
  const h = Math.max(8, Math.round(srcH * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Composite transparent PNGs cleanly onto white background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;

  const rowStride = ((w * 3) + 3) & ~3; // 4-byte aligned BGR scanlines
  const pixelDataSize = rowStride * h;
  const dataOffset = 54;
  const fileSize = dataOffset + pixelDataSize;
  const buf = new Uint8Array(fileSize);
  const dv = new DataView(buf.buffer);

  buf[0] = 0x42; // 'B'
  buf[1] = 0x4d; // 'M'
  dv.setUint32(2, fileSize, true);
  dv.setUint32(10, dataOffset, true);
  dv.setUint32(14, 40, true);
  dv.setInt32(18, w, true);
  dv.setInt32(22, h, true);
  dv.setUint16(26, 1, true);
  dv.setUint16(28, 24, true); // 24 bpp true-color!
  dv.setUint32(30, 0, true); // BI_RGB uncompressed
  dv.setUint32(34, pixelDataSize, true);
  dv.setInt32(38, 2835, true);
  dv.setInt32(42, 2835, true);

  for (let y = 0; y < h; y++) {
    const srcRow = (h - 1 - y) * w * 4;
    const dstRow = dataOffset + y * rowStride;
    for (let x = 0; x < w; x++) {
      const sp = srcRow + x * 4;
      const dp = dstRow + x * 3;
      buf[dp] = rgba[sp + 2]; // B
      buf[dp + 1] = rgba[sp + 1]; // G
      buf[dp + 2] = rgba[sp]; // R
    }
  }
  return { width: w, height: h, bytes: buf };
}

/**
 * Downscale an Image / HTMLImageElement to `maxDim` and Floyd-Steinberg dither to 8-bit BMP.
 */
export function imageElementToRetroBmp(img, maxDim = 128) {
  const srcW = img.naturalWidth || img.width || 64;
  const srcH = img.naturalHeight || img.height || 64;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(8, Math.round(srcW * scale));
  const h = Math.max(8, Math.round(srcH * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const rgba = new Float32Array(imgData.data);
  const indices = new Uint8Array(w * h);

  const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const r = clamp(rgba[p]);
      const g = clamp(rgba[p + 1]);
      const b = clamp(rgba[p + 2]);
      const idx = nearestPaletteIndex(r, g, b);
      indices[y * w + x] = idx;
      const [pr, pg, pb] = RETRO_PALETTE[idx];
      const er = r - pr;
      const eg = g - pg;
      const eb = b - pb;

      const spread = (nx, ny, factor) => {
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) return;
        const np = (ny * w + nx) * 4;
        rgba[np] += er * factor;
        rgba[np + 1] += eg * factor;
        rgba[np + 2] += eb * factor;
      };
      spread(x + 1, y, 7 / 16);
      spread(x - 1, y + 1, 3 / 16);
      spread(x, y + 1, 5 / 16);
      spread(x + 1, y + 1, 1 / 16);
    }
  }

  return { width: w, height: h, bytes: encodeIndexedBmpBytes(w, h, indices) };
}
