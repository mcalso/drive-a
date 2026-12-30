/**
 * Minimal uncompressed 8-bit indexed Windows BMP encoder (54B header + 1024B palette + pixels).
 * Uncompressed BMP ensures authentic single-pixel visual bit-rot when sectors flip bits,
 * while keeping 64x64 retro pixel art around ~5.1 KB on our 1.44MB floppy.
 */

/** Standard 256-color retro palette: 16 classic EGA/Win95 colors + 216 web-safe cube + 24 grays. */
export function buildRetroPalette() {
  const palette = [];
  const ega16 = [
    [0, 0, 0],
    [128, 0, 0],
    [0, 128, 0],
    [128, 128, 0],
    [0, 0, 128],
    [128, 0, 128],
    [0, 128, 128],
    [192, 192, 192],
    [128, 128, 128],
    [255, 0, 0],
    [0, 255, 0],
    [255, 255, 0],
    [0, 0, 255],
    [255, 0, 255],
    [0, 255, 255],
    [255, 255, 255],
  ];
  for (const c of ega16) palette.push(c);

  const steps = [0, 51, 102, 153, 204, 255];
  for (const r of steps) {
    for (const g of steps) {
      for (const b of steps) {
        palette.push([r, g, b]);
      }
    }
  }
  for (let i = 0; i < 24; i++) {
    const v = Math.round(((i + 1) / 25) * 255);
    palette.push([v, v, v]);
  }
  return palette; // 256 entries of [r, g, b]
}

/**
 * Encode `width x height` indexed pixel array (Uint8Array, top-to-bottom) into a valid BMP Buffer.
 */
export function encodeIndexedBmp(width, height, indices, palette = buildRetroPalette()) {
  const rowStride = (width + 3) & ~3; // 4-byte aligned scanlines
  const pixelDataSize = rowStride * height;
  const headerSize = 14 + 40;
  const paletteSize = 256 * 4;
  const dataOffset = headerSize + paletteSize;
  const fileSize = dataOffset + pixelDataSize;
  const buf = Buffer.alloc(fileSize, 0x00);

  // BITMAPFILEHEADER (14 bytes)
  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(dataOffset, 10);

  // BITMAPINFOHEADER (40 bytes)
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22); // positive = bottom-up
  buf.writeUInt16LE(1, 26); // planes
  buf.writeUInt16LE(8, 28); // 8 bpp
  buf.writeUInt32LE(0, 30); // BI_RGB uncompressed
  buf.writeUInt32LE(pixelDataSize, 34);
  buf.writeInt32LE(2835, 38);
  buf.writeInt32LE(2835, 42);
  buf.writeUInt32LE(256, 46);
  buf.writeUInt32LE(256, 50);

  // Color table (BGRA)
  for (let i = 0; i < 256; i++) {
    const [r, g, b] = palette[i] || [0, 0, 0];
    const off = headerSize + i * 4;
    buf[off] = b;
    buf[off + 1] = g;
    buf[off + 2] = r;
    buf[off + 3] = 0;
  }

  // Pixel data (bottom-up scanlines)
  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * width;
    const dstRow = dataOffset + y * rowStride;
    for (let x = 0; x < width; x++) {
      buf[dstRow + x] = indices[srcRow + x] & 0xff;
    }
  }
  return buf;
}

/** Generate a charming 64x64 retro 3.5" floppy mascot pixel art BMP for Era #0. */
export function generateWelcomeFloppyBmp() {
  const w = 64;
  const h = 64;
  const px = new Uint8Array(w * h);

  // Classic Win95 teal background (index 6 = #008080)
  px.fill(6);

  // Checkerboard subtle dither border
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x < 3 || x >= w - 3 || y < 3 || y >= h - 3) {
        px[y * w + x] = (x + y) % 2 === 0 ? 4 : 6;
      }
    }
  }

  // Floppy body (navy blue index 4) with chamfered top-right corner
  for (let y = 10; y < 56; y++) {
    for (let x = 10; x < 54; x++) {
      if (y < 16 && x > 48 + (y - 10)) continue;
      px[y * w + x] = 4;
      if (x === 10 || y === 10) px[y * w + x] = 12; // highlight
      if (x === 53 || y === 55) px[y * w + x] = 0; // shadow
    }
  }

  // Metal sliding shutter at top (silver index 7, dark slot index 0)
  for (let y = 10; y < 27; y++) {
    for (let x = 19; x < 45; x++) {
      px[y * w + x] = 7;
      if (x === 19 || x === 44 || y === 26) px[y * w + x] = 8;
    }
  }
  for (let y = 13; y < 24; y++) {
    for (let x = 35; x < 41; x++) {
      px[y * w + x] = 0;
    }
  }

  // White paper label at bottom (index 15) with red top stripe (index 9) & notebook lines
  for (let y = 31; y < 53; y++) {
    for (let x = 15; x < 49; x++) {
      if (y < 35) px[y * w + x] = 9;
      else if ((y - 35) % 4 === 3) px[y * w + x] = 7;
      else px[y * w + x] = 15;
    }
  }

  // Tiny smiley face drawn on label (index 0)
  const dots = [
    [26, 39], [27, 39], [36, 39], [37, 39],
    [26, 40], [27, 40], [36, 40], [37, 40],
    [25, 45], [26, 46], [27, 47], [28, 47], [29, 48], [30, 48],
    [31, 48], [32, 48], [33, 48], [34, 48], [35, 47], [36, 47],
    [37, 46], [38, 45],
  ];
  for (const [x, y] of dots) px[y * w + x] = 0;

  // Write-protect notch (bottom-left hole)
  for (let y = 49; y < 53; y++) {
    for (let x = 12; x < 14; x++) {
      px[y * w + x] = 6;
    }
  }

  return encodeIndexedBmp(w, h, px);
}
