'use strict';

const zlib = require('node:zlib');
const { nativeImage } = require('electron');

function createMicroDotNativeImage(r, g, b, a = 255) {
  const width = 16, height = 16;
  const raw = Buffer.alloc(height * (1 + width * 4));
  const cx = 7.5, cy = 7.5, innerR = 1.6, outerR = 2.4;
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 4);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const offset = row + 1 + x * 4;
      const dist = Math.hypot(x - cx, y - cy);
      const alpha = dist <= innerR ? a : dist < outerR ? Math.round(a * (outerR - dist) / (outerR - innerR)) : 0;
      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
      raw[offset + 3] = alpha;
    }
  }
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c;
  });
  const crc32 = (buffer) => {
    let c = 0xffffffff;
    for (const byte of buffer) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4), crc = Buffer.alloc(4), typeBuffer = Buffer.from(type);
    len.writeUInt32BE(data.length, 0);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
    return Buffer.concat([len, typeBuffer, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return nativeImage.createFromBuffer(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]));
}

let icons = null;
function getTrayDotIcon(status) {
  if (!icons) icons = {
    ok: createMicroDotNativeImage(34, 197, 94),
    error: createMicroDotNativeImage(239, 68, 68),
    unconfigured: createMicroDotNativeImage(234, 179, 8),
    gray: createMicroDotNativeImage(156, 163, 175)
  };
  return icons[status] || icons.gray;
}

module.exports = { createMicroDotNativeImage, getTrayDotIcon };
