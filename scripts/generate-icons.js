'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const BUILD_DIR = path.resolve(__dirname, '..', 'build');

// CRC32 table for PNG chunks
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeIco(frames) {
  // frames: Array<{ size: number, png: Buffer }>
  const count = frames.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;

  for (const frame of frames) {
    const entry = Buffer.alloc(16);
    entry[0] = frame.size >= 256 ? 0 : frame.size; // width (0 means 256)
    entry[1] = frame.size >= 256 ? 0 : frame.size; // height (0 means 256)
    entry[2] = 0; // palette colors
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(frame.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += frame.png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...frames.map((f) => f.png)]);
}

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Signed distance to a rounded rectangle centered at (cx, cy) with half-extents (hx, hy) and corner radius r
function sdRoundedRect(px, py, cx, cy, hx, hy, r) {
  const dx = Math.abs(px - cx) - (hx - r);
  const dy = Math.abs(py - cy) - (hy - r);
  const outDist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inDist = Math.min(Math.max(dx, dy), 0);
  return outDist + inDist - r;
}

function blendOver(dstR, dstG, dstB, dstA, srcR, srcG, srcB, srcA) {
  const a = clamp(srcA, 0, 1);
  if (a <= 0) return [dstR, dstG, dstB, dstA];
  const outA = a + dstA * (1 - a);
  if (outA <= 0) return [0, 0, 0, 0];
  const outR = (srcR * a + dstR * dstA * (1 - a)) / outA;
  const outG = (srcG * a + dstG * dstA * (1 - a)) / outA;
  const outB = (srcB * a + dstB * dstA * (1 - a)) / outA;
  return [outR, outG, outB, outA];
}

// Render the DevAtlas 4-node obsidian/amber brand mark at an arbitrary square resolution
function renderIconRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  const aa = 1.2 / size; // smooth anti-alias edge width in normalized [0, 1] coords

  // Normalized [0, 1] coordinates based on the 64x64 brand geometry
  const nodes = [
    // Top-left: Warm Amber (#e8b45f)
    { cx: 19.5 / 64, cy: 19.5 / 64, hx: 9.5 / 64, hy: 9.5 / 64, r: 4.0 / 64, rgb: [232, 180, 95] },
    // Top-right: Emerald (#6fcf97)
    { cx: 44.5 / 64, cy: 19.5 / 64, hx: 9.5 / 64, hy: 9.5 / 64, r: 4.0 / 64, rgb: [111, 207, 151] },
    // Bottom-left: Sky Blue (#6aa9f0)
    { cx: 19.5 / 64, cy: 44.5 / 64, hx: 9.5 / 64, hy: 9.5 / 64, r: 4.0 / 64, rgb: [106, 169, 240] },
    // Bottom-right: Rose Coral (#e07a8b)
    { cx: 44.5 / 64, cy: 44.5 / 64, hx: 9.5 / 64, hy: 9.5 / 64, r: 4.0 / 64, rgb: [224, 122, 139] },
  ];

  // Subtle circuit connector bars between the 4 nodes
  const connectors = [
    { cx: 32 / 64, cy: 19.5 / 64, hx: 4.0 / 64, hy: 1.1 / 64, r: 0.5 / 64, rgb: [232, 180, 95], a: 0.45 },
    { cx: 32 / 64, cy: 44.5 / 64, hx: 4.0 / 64, hy: 1.1 / 64, r: 0.5 / 64, rgb: [106, 169, 240], a: 0.4 },
    { cx: 19.5 / 64, cy: 32 / 64, hx: 1.1 / 64, hy: 4.0 / 64, r: 0.5 / 64, rgb: [232, 180, 95], a: 0.38 },
    { cx: 44.5 / 64, cy: 32 / 64, hx: 1.1 / 64, hy: 4.0 / 64, r: 0.5 / 64, rgb: [111, 207, 151], a: 0.4 },
  ];

  const bgPad = 2 / 64;
  const bgHalf = 0.5 - bgPad;
  const bgRadius = 13.5 / 64;
  const borderWidth = 1.1 / 64;

  for (let y = 0; y < size; y += 1) {
    const ny = (y + 0.5) / size;
    for (let x = 0; x < size; x += 1) {
      const nx = (x + 0.5) / size;

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      // 1. Obsidian rounded-square base
      const dBg = sdRoundedRect(nx, ny, 0.5, 0.5, bgHalf, bgHalf, bgRadius);
      const bgAlpha = 1 - smoothstep(-aa, aa, dBg);
      if (bgAlpha > 0) {
        // Subtle radial ambient glow from top-left amber quadrant into deep obsidian (#0d1118)
        const glowDist = Math.hypot(nx - 0.3, ny - 0.28);
        const glow = Math.max(0, 1 - glowDist * 1.45);
        const baseR = 13 + glow * 16;
        const baseG = 17 + glow * 14;
        const baseB = 24 + glow * 14;
        [r, g, b, a] = blendOver(r, g, b, a, baseR, baseG, baseB, bgAlpha);

        // Crisp subtle inner rim border
        const rimAlpha =
          (1 - smoothstep(-aa, aa, dBg)) * smoothstep(-borderWidth - aa, -borderWidth + aa, dBg);
        if (rimAlpha > 0) {
          const rimMix = clamp(1 - ny * 0.7, 0.3, 1);
          [r, g, b, a] = blendOver(
            r,
            g,
            b,
            a,
            62 * rimMix + 28 * (1 - rimMix),
            74 * rimMix + 34 * (1 - rimMix),
            96 * rimMix + 48 * (1 - rimMix),
            rimAlpha * 0.65
          );
        }

        // 2. Subtle circuit connectors between nodes
        for (const c of connectors) {
          const dConn = sdRoundedRect(nx, ny, c.cx, c.cy, c.hx, c.hy, c.r);
          const ca = (1 - smoothstep(-aa, aa, dConn)) * c.a;
          if (ca > 0) {
            [r, g, b, a] = blendOver(r, g, b, a, c.rgb[0], c.rgb[1], c.rgb[2], ca);
          }
        }

        // 3. Four DevAtlas brand nodes with subtle top-highlight gradient
        for (const node of nodes) {
          const dNode = sdRoundedRect(nx, ny, node.cx, node.cy, node.hx, node.hy, node.r);
          const na = 1 - smoothstep(-aa, aa, dNode);
          if (na > 0) {
            // Slight vertical sheen across each tile
            const localY = clamp((ny - (node.cy - node.hy)) / (2 * node.hy), 0, 1);
            const sheen = 1.07 - localY * 0.14;
            const nr = clamp(node.rgb[0] * sheen, 0, 255);
            const ng = clamp(node.rgb[1] * sheen, 0, 255);
            const nb = clamp(node.rgb[2] * sheen, 0, 255);
            [r, g, b, a] = blendOver(r, g, b, a, nr, ng, nb, na);
          }
        }
      }

      const idx = (y * size + x) * 4;
      buf[idx] = Math.round(clamp(r, 0, 255));
      buf[idx + 1] = Math.round(clamp(g, 0, 255));
      buf[idx + 2] = Math.round(clamp(b, 0, 255));
      buf[idx + 3] = Math.round(clamp(a * 255, 0, 255));
    }
  }

  return buf;
}

function buildSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 64 64">
  <defs>
    <radialGradient id="obsidianGlow" cx="30%" cy="28%" r="72%">
      <stop offset="0%" stop-color="#1d222f"/>
      <stop offset="100%" stop-color="#0d1118"/>
    </radialGradient>
    <linearGradient id="amberTile" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#f2c26d"/>
      <stop offset="100%" stop-color="#dca24a"/>
    </linearGradient>
    <linearGradient id="emeraldTile" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#7cdba4"/>
      <stop offset="100%" stop-color="#5ec088"/>
    </linearGradient>
    <linearGradient id="skyTile" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#79b5f7"/>
      <stop offset="100%" stop-color="#5999e2"/>
    </linearGradient>
    <linearGradient id="roseTile" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#eb8899"/>
      <stop offset="100%" stop-color="#d26a7c"/>
    </linearGradient>
  </defs>
  <rect x="2" y="2" width="60" height="60" rx="13.5" fill="url(#obsidianGlow)" stroke="#2e384b" stroke-width="1.1"/>
  <rect x="28" y="18.4" width="8" height="2.2" rx="0.6" fill="#e8b45f" fill-opacity="0.45"/>
  <rect x="28" y="43.4" width="8" height="2.2" rx="0.6" fill="#6aa9f0" fill-opacity="0.4"/>
  <rect x="18.4" y="28" width="2.2" height="8" rx="0.6" fill="#e8b45f" fill-opacity="0.38"/>
  <rect x="43.4" y="28" width="2.2" height="8" rx="0.6" fill="#6fcf97" fill-opacity="0.4"/>
  <rect x="10" y="10" width="19" height="19" rx="4" fill="url(#amberTile)"/>
  <rect x="35" y="10" width="19" height="19" rx="4" fill="url(#emeraldTile)"/>
  <rect x="10" y="35" width="19" height="19" rx="4" fill="url(#skyTile)"/>
  <rect x="35" y="35" width="19" height="19" rx="4" fill="url(#roseTile)"/>
</svg>
`;
}

function main() {
  fs.mkdirSync(BUILD_DIR, { recursive: true });

  // 1. SVG
  const svgPath = path.join(BUILD_DIR, 'icon.svg');
  fs.writeFileSync(svgPath, buildSvg(), 'utf8');

  // 2. 512x512 PNG (used directly and auto-converted to .icns by electron-builder on macOS)
  const png512 = encodePng(512, 512, renderIconRgba(512));
  const pngPath = path.join(BUILD_DIR, 'icon.png');
  fs.writeFileSync(pngPath, png512);

  // 3. Multi-size Windows .ico (256, 128, 64, 48, 32, 16)
  const icoSizes = [256, 128, 64, 48, 32, 16];
  const frames = icoSizes.map((size) => ({
    size,
    png: encodePng(size, size, renderIconRgba(size)),
  }));
  const icoBuf = encodeIco(frames);
  const icoPath = path.join(BUILD_DIR, 'icon.ico');
  fs.writeFileSync(icoPath, icoBuf);

  console.log(
    `[icons] Generated:\n  - ${svgPath}\n  - ${pngPath} (${png512.length} bytes, 512x512)\n  - ${icoPath} (${icoBuf.length} bytes, ${icoSizes.join('/')}px)`
  );
}

main();
