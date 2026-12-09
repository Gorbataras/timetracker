// Generates the app icons (a stopwatch on a green background) with no dependencies.
// Usage: node scripts/make-icons.js
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b] = pixel(x / size, y / size);
      const i = y * (size * 4 + 1) + 1 + x * 4;
      raw[i] = r; raw[i + 1] = g; raw[i + 2] = b; raw[i + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const BG = [47, 111, 94], FG = [255, 255, 255];
function pixel(u, v) {
  // 4x4 supersampling for smooth edges
  let hit = 0;
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    const x = u + (i + 0.5) / 4 / 512 - 0.5, y = v + (j + 0.5) / 4 / 512 - 0.54;
    const r = Math.hypot(x, y);
    const ring = r < 0.30 && r > 0.25;                                   // dial
    const crown = Math.abs(x) < 0.04 && y < -0.30 && y > -0.37;          // stem
    const cap = Math.abs(x) < 0.09 && y < -0.37 && y > -0.42;            // button
    const hand1 = Math.abs(x) < 0.022 && y < 0.01 && y > -0.19;          // minute hand
    const ang = Math.atan2(y, x), handLen = 0.13;                        // hour hand at ~2 o'clock
    const hx = Math.cos(-Math.PI / 6), hy = Math.sin(-Math.PI / 6);
    const t = x * hx + y * hy, d = Math.abs(-x * hy + y * hx);
    const hand2 = t > -0.01 && t < handLen && d < 0.022;
    const hub = r < 0.035;
    if (ring || crown || cap || hand1 || hand2 || hub) hit++;
    void ang;
  }
  const a = hit / 16;
  return BG.map((c, k) => Math.round(c * (1 - a) + FG[k] * a));
}

const out = path.join(__dirname, '..', 'public');
for (const size of [180, 192, 512]) {
  fs.writeFileSync(path.join(out, `icon-${size}.png`), png(size, pixel));
  console.log(`wrote icon-${size}.png`);
}
