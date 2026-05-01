import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = join(root, 'build');
const iconsetDir = join(buildDir, 'icon.iconset');

const sizes = [16, 32, 48, 64, 128, 256, 512, 1024];

mkdirSync(buildDir, { recursive: true });
rmSync(iconsetDir, { recursive: true, force: true });
mkdirSync(iconsetDir, { recursive: true });

function clamp(value, min = 0, max = 1) {
  return Math.min(max, Math.max(min, value));
}

function smoothstep(edge0, edge1, value) {
  const t = clamp((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function hex(value) {
  const normalized = value.replace('#', '');
  return {
    r: Number.parseInt(normalized.slice(0, 2), 16),
    g: Number.parseInt(normalized.slice(2, 4), 16),
    b: Number.parseInt(normalized.slice(4, 6), 16),
  };
}

function mix(a, b, t) {
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
  };
}

function blend(png, x, y, color, alpha) {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height || alpha <= 0) return;

  const idx = (y * png.width + x) * 4;
  const srcA = clamp(alpha);
  const dstA = png.data[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);

  if (outA === 0) return;

  png.data[idx] = Math.round((color.r * srcA + png.data[idx] * dstA * (1 - srcA)) / outA);
  png.data[idx + 1] = Math.round((color.g * srcA + png.data[idx + 1] * dstA * (1 - srcA)) / outA);
  png.data[idx + 2] = Math.round((color.b * srcA + png.data[idx + 2] * dstA * (1 - srcA)) / outA);
  png.data[idx + 3] = Math.round(outA * 255);
}

function roundedRectSdf(px, py, cx, cy, w, h, r) {
  const qx = Math.abs(px - cx) - w / 2 + r;
  const qy = Math.abs(py - cy) - h / 2 + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function fillRoundedRect(png, rect, radius, color, opacity = 1) {
  const s = png.width;
  const minX = Math.max(0, Math.floor(rect.x * s - 2));
  const maxX = Math.min(s - 1, Math.ceil((rect.x + rect.w) * s + 2));
  const minY = Math.max(0, Math.floor(rect.y * s - 2));
  const maxY = Math.min(s - 1, Math.ceil((rect.y + rect.h) * s + 2));

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const px = (x + 0.5) / s;
      const py = (y + 0.5) / s;
      const d = roundedRectSdf(
        px,
        py,
        rect.x + rect.w / 2,
        rect.y + rect.h / 2,
        rect.w,
        rect.h,
        radius,
      );
      const coverage = 1 - smoothstep(-1.2 / s, 1.2 / s, d);
      blend(png, x, y, color, coverage * opacity);
    }
  }
}

function strokeRoundedRect(png, rect, radius, width, color, opacity = 1) {
  const s = png.width;
  const minX = Math.max(0, Math.floor(rect.x * s - width * s - 3));
  const maxX = Math.min(s - 1, Math.ceil((rect.x + rect.w) * s + width * s + 3));
  const minY = Math.max(0, Math.floor(rect.y * s - width * s - 3));
  const maxY = Math.min(s - 1, Math.ceil((rect.y + rect.h) * s + width * s + 3));

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const px = (x + 0.5) / s;
      const py = (y + 0.5) / s;
      const d = Math.abs(
        roundedRectSdf(px, py, rect.x + rect.w / 2, rect.y + rect.h / 2, rect.w, rect.h, radius),
      ) - width / 2;
      const coverage = 1 - smoothstep(-1.2 / s, 1.2 / s, d);
      blend(png, x, y, color, coverage * opacity);
    }
  }
}

function fillCircle(png, cx, cy, radius, color, opacity = 1) {
  const s = png.width;
  const minX = Math.max(0, Math.floor((cx - radius) * s - 2));
  const maxX = Math.min(s - 1, Math.ceil((cx + radius) * s + 2));
  const minY = Math.max(0, Math.floor((cy - radius) * s - 2));
  const maxY = Math.min(s - 1, Math.ceil((cy + radius) * s + 2));

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const px = (x + 0.5) / s;
      const py = (y + 0.5) / s;
      const d = Math.hypot(px - cx, py - cy) - radius;
      const coverage = 1 - smoothstep(-1.2 / s, 1.2 / s, d);
      blend(png, x, y, color, coverage * opacity);
    }
  }
}

function strokeCircle(png, cx, cy, radius, width, color, opacity = 1) {
  const s = png.width;
  const minX = Math.max(0, Math.floor((cx - radius - width) * s - 3));
  const maxX = Math.min(s - 1, Math.ceil((cx + radius + width) * s + 3));
  const minY = Math.max(0, Math.floor((cy - radius - width) * s - 3));
  const maxY = Math.min(s - 1, Math.ceil((cy + radius + width) * s + 3));

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const px = (x + 0.5) / s;
      const py = (y + 0.5) / s;
      const d = Math.abs(Math.hypot(px - cx, py - cy) - radius) - width / 2;
      const coverage = 1 - smoothstep(-1.2 / s, 1.2 / s, d);
      blend(png, x, y, color, coverage * opacity);
    }
  }
}

function lineDistance(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const t = clamp((wx * vx + wy * vy) / (vx * vx + vy * vy));
  const cx = ax + vx * t;
  const cy = ay + vy * t;
  return Math.hypot(px - cx, py - cy);
}

function strokeLine(png, ax, ay, bx, by, width, color, opacity = 1) {
  const s = png.width;
  const minX = Math.max(0, Math.floor((Math.min(ax, bx) - width) * s - 3));
  const maxX = Math.min(s - 1, Math.ceil((Math.max(ax, bx) + width) * s + 3));
  const minY = Math.max(0, Math.floor((Math.min(ay, by) - width) * s - 3));
  const maxY = Math.min(s - 1, Math.ceil((Math.max(ay, by) + width) * s + 3));

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const px = (x + 0.5) / s;
      const py = (y + 0.5) / s;
      const d = lineDistance(px, py, ax, ay, bx, by) - width / 2;
      const coverage = 1 - smoothstep(-1.2 / s, 1.2 / s, d);
      blend(png, x, y, color, coverage * opacity);
    }
  }

  fillCircle(png, ax, ay, width / 2, color, opacity);
  fillCircle(png, bx, by, width / 2, color, opacity);
}

function writePng(file, png) {
  writeFileSync(file, PNG.sync.write(png));
}

function renderIcon(size) {
  const png = new PNG({ width: size, height: size });
  const outer = { x: 0.052, y: 0.052, w: 0.896, h: 0.896 };
  const bgTop = hex('#122033');
  const bgBottom = hex('#0891b2');
  const teal = hex('#38d9c5');
  const cyan = hex('#67e8f9');
  const violet = hex('#a78bfa');
  const amber = hex('#facc15');
  const white = hex('#f8fafc');
  const ink = hex('#07111f');

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = (x + 0.5) / size;
      const py = (y + 0.5) / size;
      const d = roundedRectSdf(px, py, 0.5, 0.5, outer.w, outer.h, 0.22);
      const mask = 1 - smoothstep(-1.4 / size, 1.4 / size, d);
      const sweep = clamp((py * 0.78 + px * 0.22 - 0.06) / 0.92);
      const color = mix(bgTop, bgBottom, sweep);
      blend(png, x, y, color, mask);
    }
  }

  fillCircle(png, 0.27, 0.22, 0.18, cyan, 0.16);
  fillCircle(png, 0.78, 0.78, 0.22, violet, 0.18);
  strokeRoundedRect(png, outer, 0.22, 0.018, white, 0.18);

  for (const x of [0.2, 0.32, 0.44, 0.56, 0.68, 0.8]) {
    strokeLine(png, x, 0.16, x, 0.83, 0.002, white, 0.045);
  }
  for (const y of [0.25, 0.37, 0.49, 0.61, 0.73]) {
    strokeLine(png, 0.16, y, 0.83, y, 0.002, white, 0.04);
  }

  const browser = { x: 0.17, y: 0.205, w: 0.66, h: 0.52 };
  fillRoundedRect(png, browser, 0.055, white, 0.96);
  fillRoundedRect(png, { x: 0.195, y: 0.32, w: 0.61, h: 0.375 }, 0.035, ink, 0.94);
  fillCircle(png, 0.235, 0.265, 0.018, hex('#ef4444'), 0.95);
  fillCircle(png, 0.285, 0.265, 0.018, hex('#f59e0b'), 0.95);
  fillCircle(png, 0.335, 0.265, 0.018, hex('#22c55e'), 0.95);
  strokeLine(png, 0.42, 0.265, 0.735, 0.265, 0.016, hex('#94a3b8'), 0.55);

  strokeLine(png, 0.315, 0.44, 0.255, 0.505, 0.026, cyan, 0.95);
  strokeLine(png, 0.255, 0.505, 0.315, 0.57, 0.026, cyan, 0.95);
  strokeLine(png, 0.685, 0.44, 0.745, 0.505, 0.026, cyan, 0.95);
  strokeLine(png, 0.745, 0.505, 0.685, 0.57, 0.026, cyan, 0.95);

  strokeLine(png, 0.435, 0.58, 0.5, 0.455, 0.022, violet, 0.95);
  strokeLine(png, 0.5, 0.455, 0.575, 0.58, 0.022, violet, 0.95);
  fillCircle(png, 0.5, 0.455, 0.028, amber, 0.98);
  fillCircle(png, 0.435, 0.58, 0.019, teal, 0.98);
  fillCircle(png, 0.575, 0.58, 0.019, teal, 0.98);

  fillCircle(png, 0.755, 0.72, 0.145, hex('#07111f'), 0.28);
  strokeCircle(png, 0.69, 0.635, 0.115, 0.038, amber, 0.98);
  strokeLine(png, 0.775, 0.72, 0.865, 0.81, 0.043, amber, 0.98);
  strokeCircle(png, 0.69, 0.635, 0.052, 0.014, white, 0.45);
  fillCircle(png, 0.69, 0.635, 0.018, white, 0.78);

  return png;
}

for (const size of sizes) {
  writePng(join(buildDir, `icon-${size}.png`), renderIcon(size));
}

writeFileSync(
  join(buildDir, 'icon.svg'),
  `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" role="img" aria-label="AI Web Debugger app icon">
  <defs>
    <linearGradient id="bg" x1="180" y1="80" x2="850" y2="950" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#122033"/>
      <stop offset="1" stop-color="#0891b2"/>
    </linearGradient>
    <filter id="soft" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="34"/>
    </filter>
  </defs>
  <rect x="53" y="53" width="918" height="918" rx="225" fill="url(#bg)"/>
  <circle cx="276" cy="225" r="185" fill="#67e8f9" opacity=".16" filter="url(#soft)"/>
  <circle cx="799" cy="799" r="225" fill="#a78bfa" opacity=".18" filter="url(#soft)"/>
  <rect x="174" y="210" width="676" height="532" rx="56" fill="#f8fafc" opacity=".96"/>
  <rect x="200" y="328" width="625" height="384" rx="36" fill="#07111f" opacity=".94"/>
  <circle cx="241" cy="271" r="18" fill="#ef4444"/>
  <circle cx="292" cy="271" r="18" fill="#f59e0b"/>
  <circle cx="343" cy="271" r="18" fill="#22c55e"/>
  <path d="M322 451 261 517l61 66m380-132 61 66-61 66" fill="none" stroke="#67e8f9" stroke-width="27" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M445 594 512 466l77 128" fill="none" stroke="#a78bfa" stroke-width="23" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="512" cy="466" r="29" fill="#facc15"/>
  <circle cx="445" cy="594" r="20" fill="#38d9c5"/>
  <circle cx="589" cy="594" r="20" fill="#38d9c5"/>
  <circle cx="707" cy="650" r="118" fill="none" stroke="#facc15" stroke-width="39"/>
  <path d="m793 737 92 92" fill="none" stroke="#facc15" stroke-width="44" stroke-linecap="round"/>
</svg>
`,
);

writeFileSync(join(buildDir, 'icon.png'), readFileSync(join(buildDir, 'icon-512.png')));

const iconEntries = [16, 32, 48, 64, 128, 256].map((size) => {
  const data = readFileSync(join(buildDir, `icon-${size}.png`));
  return { size, data };
});

const headerSize = 6 + iconEntries.length * 16;
let offset = headerSize;
const icoParts = [Buffer.alloc(headerSize)];
icoParts[0].writeUInt16LE(0, 0);
icoParts[0].writeUInt16LE(1, 2);
icoParts[0].writeUInt16LE(iconEntries.length, 4);

iconEntries.forEach((entry, index) => {
  const dirOffset = 6 + index * 16;
  icoParts[0].writeUInt8(entry.size === 256 ? 0 : entry.size, dirOffset);
  icoParts[0].writeUInt8(entry.size === 256 ? 0 : entry.size, dirOffset + 1);
  icoParts[0].writeUInt8(0, dirOffset + 2);
  icoParts[0].writeUInt8(0, dirOffset + 3);
  icoParts[0].writeUInt16LE(1, dirOffset + 4);
  icoParts[0].writeUInt16LE(32, dirOffset + 6);
  icoParts[0].writeUInt32LE(entry.data.length, dirOffset + 8);
  icoParts[0].writeUInt32LE(offset, dirOffset + 12);
  offset += entry.data.length;
  icoParts.push(entry.data);
});

writeFileSync(join(buildDir, 'icon.ico'), Buffer.concat(icoParts));

const iconsetMap = new Map([
  ['icon_16x16.png', 16],
  ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32],
  ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128],
  ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256],
  ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512],
  ['icon_512x512@2x.png', 1024],
]);

for (const [name, size] of iconsetMap) {
  writeFileSync(join(iconsetDir, name), readFileSync(join(buildDir, `icon-${size}.png`)));
}

if (process.platform === 'darwin') {
  execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', join(buildDir, 'icon.icns')], {
    stdio: 'inherit',
  });
} else if (!existsSync(join(buildDir, 'icon.icns'))) {
  console.warn('Skipping icon.icns generation because iconutil is only available on macOS.');
}

rmSync(iconsetDir, { recursive: true, force: true });
for (const size of sizes) {
  rmSync(join(buildDir, `icon-${size}.png`), { force: true });
}

console.log('Generated Electron app icons in build/.');
