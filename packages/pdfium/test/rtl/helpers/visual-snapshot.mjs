import { deflateSync, inflateSync } from 'node:zlib';
import { readFile, writeFile } from 'node:fs/promises';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, check]);
}

export function encodeRgbaPng({ width, height, pixels }) {
  if (pixels.length !== width * height * 4) throw new Error('RGBA buffer size does not match image dimensions');
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const scanlines = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    scanlines[row] = 0; // PNG filter: None
    Buffer.from(pixels.buffer, pixels.byteOffset + y * width * 4, width * 4)
      .copy(scanlines, row + 1);
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(scanlines, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function decodeRgbaPng(png) {
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('Invalid PNG signature');
  let width;
  let height;
  let colorType;
  let bitDepth;
  const idat = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString('ascii', at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    at += 12 + length;
  }
  if (!width || !height || bitDepth !== 8 || colorType !== 6) {
    throw new Error('Snapshots must be 8-bit RGBA PNGs');
  }
  const scanlines = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const src = y * (stride + 1);
    const filter = scanlines[src];
    if (filter !== 0) throw new Error(`Unsupported PNG row filter ${filter}`);
    scanlines.copy(pixels, y * stride, src + 1, src + 1 + stride);
  }
  return { width, height, pixels };
}

export function renderPdfPage(engine, width, height) {
  const M = engine.M;
  const bitmap = M._FPDFBitmap_Create(width, height, 1);
  if (!bitmap) throw new Error('PDFium could not allocate a visual-test bitmap');
  try {
    M._FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    M._FPDF_RenderPageBitmap(bitmap, engine.page, 0, 0, width, height, 0, 1);
    const pointer = M._FPDFBitmap_GetBuffer(bitmap);
    const stride = M._FPDFBitmap_GetStride(bitmap);
    if (!pointer || stride < width * 4) throw new Error('PDFium returned an invalid bitmap buffer');
    const pixels = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const source = pointer + y * stride + x * 4;
        const target = (y * width + x) * 4;
        // FPDFBitmap_Create(..., alpha=1) exposes BGRA bytes.
        pixels[target] = M.HEAPU8[source + 2];
        pixels[target + 1] = M.HEAPU8[source + 1];
        pixels[target + 2] = M.HEAPU8[source];
        pixels[target + 3] = M.HEAPU8[source + 3];
      }
    }
    return { width, height, pixels };
  } finally {
    M._FPDFBitmap_Destroy(bitmap);
  }
}

export async function writePng(path, image) {
  await writeFile(path, encodeRgbaPng(image));
}

export async function readPng(path) {
  return decodeRgbaPng(await readFile(path));
}

export function compareRgba(actual, expected, { channelTolerance = 8 } = {}) {
  if (actual.width !== expected.width || actual.height !== expected.height) {
    return { equal: false, reason: 'dimensions differ', differingPixels: Infinity, maxChannelDelta: Infinity };
  }
  let differingPixels = 0;
  let maxChannelDelta = 0;
  for (let i = 0; i < actual.pixels.length; i += 4) {
    let pixelDiffers = false;
    for (let channel = 0; channel < 4; channel++) {
      const delta = Math.abs(actual.pixels[i + channel] - expected.pixels[i + channel]);
      if (delta > maxChannelDelta) maxChannelDelta = delta;
      if (delta > channelTolerance) pixelDiffers = true;
    }
    if (pixelDiffers) differingPixels++;
  }
  return {
    equal: differingPixels === 0,
    differingPixels,
    maxChannelDelta,
    totalPixels: actual.width * actual.height,
  };
}

export function countInkPixels(image, threshold = 245) {
  let count = 0;
  for (let i = 0; i < image.pixels.length; i += 4) {
    if (image.pixels[i] < threshold || image.pixels[i + 1] < threshold || image.pixels[i + 2] < threshold) count++;
  }
  return count;
}
