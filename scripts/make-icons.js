// Draws the app icons (a white cricket ball with a red seam on green) as PNG files, with no
// libraries: a PNG is a small header plus rows of RGBA pixels compressed with zlib, which is
// built into Node. Run once: node scripts/make-icons.js (the PNGs are committed).
//
// PNG layout: 8-byte signature, then "chunks": IHDR (size and colour type), IDAT (the
// compressed pixels), IEND. Each chunk is: length, type, data, CRC-32 checksum.

import { deflateSync, crc32 } from 'node:zlib';
import { writeFileSync } from 'node:fs';

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(size, pixel) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); // width
  header.writeUInt32BE(size, 4); // height
  header[8] = 8; // 8 bits per channel
  header[9] = 6; // RGBA
  const rows = Buffer.alloc(size * (1 + size * 4)); // each row starts with filter byte 0
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const at = y * (1 + size * 4) + 1 + x * 4;
      rows.set(pixel(x / size, y / size), at);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// x, y from 0 to 1. The ball sits in the middle 60%, so "maskable" crops never cut it.
function pixel(x, y) {
  const dx = x - 0.5;
  const dy = y - 0.5;
  const r = Math.hypot(dx, dy);
  if (r > 0.3) return [11, 110, 79, 255]; // green background (#0b6e4f)
  const seam = Math.abs(dx - 0.06 * Math.sin(dy * 20)) < 0.025; // a wavy vertical seam
  return seam ? [178, 34, 34, 255] : [255, 255, 255, 255];
}

for (const size of [192, 512]) {
  const file = new URL(`../client/public/icon-${size}.png`, import.meta.url);
  writeFileSync(file, png(size, pixel));
  console.log(`wrote client/public/icon-${size}.png`);
}
