/**
 * AnnotatedScreenshotService — overlays numbered badges on a PNG for each ref
 * with known bounds.  Spec §18.6.
 *
 * Uses pngjs (pure JS) — no native deps, no sharp, no canvas.
 * Implements a minimal 5×7 bitmap font for digits 0-9 and chars [ ].
 *
 * Returns { screenshotId, path, refLegend }.
 */

import { PNG } from 'pngjs';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AnnotatedScreenshotResult, ElementRef } from '@shared/types';

// ─── Minimal 5×7 bitmap font ─────────────────────────────────────────────────
// Each character is 5 columns × 7 rows, packed as 7 numbers (one per row),
// where bit 4 is the leftmost pixel (MSB of a 5-bit value).

const FONT_5x7: Record<string, number[]> = {
  '0': [0b11110, 0b10010, 0b10110, 0b10010, 0b10010, 0b10010, 0b11110],
  '1': [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  '2': [0b11110, 0b00010, 0b00010, 0b01110, 0b10000, 0b10000, 0b11110],
  '3': [0b11110, 0b00010, 0b00010, 0b01110, 0b00010, 0b00010, 0b11110],
  '4': [0b10010, 0b10010, 0b10010, 0b11110, 0b00010, 0b00010, 0b00010],
  '5': [0b11110, 0b10000, 0b10000, 0b11110, 0b00010, 0b00010, 0b11110],
  '6': [0b11110, 0b10000, 0b10000, 0b11110, 0b10010, 0b10010, 0b11110],
  '7': [0b11110, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000, 0b01000],
  '8': [0b11110, 0b10010, 0b10010, 0b11110, 0b10010, 0b10010, 0b11110],
  '9': [0b11110, 0b10010, 0b10010, 0b11110, 0b00010, 0b00010, 0b11110],
  '[': [0b01110, 0b01000, 0b01000, 0b01000, 0b01000, 0b01000, 0b01110],
  ']': [0b01110, 0b00010, 0b00010, 0b00010, 0b00010, 0b00010, 0b01110],
  ' ': [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000],
};

const CHAR_W = 5;
const CHAR_H = 7;
const CHAR_GAP = 1;

function textWidth(s: string): number {
  return s.length * (CHAR_W + CHAR_GAP) - CHAR_GAP;
}

// ─── Drawing helpers ─────────────────────────────────────────────────────────

function setPixel(png: PNG, x: number, y: number, r: number, g: number, b: number, a: number): void {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return;
  const idx = (y * png.width + x) * 4;
  png.data[idx] = r;
  png.data[idx + 1] = g;
  png.data[idx + 2] = b;
  png.data[idx + 3] = a;
}

function fillRect(png: PNG, x: number, y: number, w: number, h: number, r: number, g: number, b: number, a: number): void {
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      setPixel(png, x + col, y + row, r, g, b, a);
    }
  }
}

function drawText(png: PNG, text: string, startX: number, startY: number, r: number, g: number, b: number): void {
  let cx = startX;
  for (const ch of text) {
    const glyph = FONT_5x7[ch] ?? FONT_5x7[' '];
    if (glyph) {
      for (let row = 0; row < CHAR_H; row++) {
        const rowBits = glyph[row] ?? 0;
        for (let col = 0; col < CHAR_W; col++) {
          if (rowBits & (1 << (4 - col))) {
            setPixel(png, cx + col, startY + row, r, g, b, 255);
          }
        }
      }
    }
    cx += CHAR_W + CHAR_GAP;
  }
}

function drawBadge(png: PNG, bx: number, by: number, label: string): void {
  const tw = textWidth(label);
  const padX = 2, padY = 1;
  const bw = tw + padX * 2;
  const bh = CHAR_H + padY * 2;

  // Clamp to image bounds
  const ox = Math.max(0, Math.min(bx, png.width - bw - 1));
  const oy = Math.max(0, Math.min(by, png.height - bh - 1));

  // Badge background (semi-opaque blue)
  fillRect(png, ox, oy, bw, bh, 0, 80, 200, 220);
  // Border
  for (let i = 0; i < bw; i++) {
    setPixel(png, ox + i, oy, 255, 255, 255, 255);
    setPixel(png, ox + i, oy + bh - 1, 255, 255, 255, 255);
  }
  for (let i = 0; i < bh; i++) {
    setPixel(png, ox, oy + i, 255, 255, 255, 255);
    setPixel(png, ox + bw - 1, oy + i, 255, 255, 255, 255);
  }
  // Text (white)
  drawText(png, label, ox + padX, oy + padY, 255, 255, 255);
}

// ─── Public API ───────────────────────────────────────────────────────────────

export interface RefEntry {
  ref: ElementRef;
  role?: string;
  name?: string;
  bounds?: { x: number; y: number; width: number; height: number };
}

export interface AnnotateOptions {
  /** Directory where the annotated PNG will be written. */
  outputDir: string;
}

/**
 * Overlay numbered badges on a base64 PNG for every ref that has bounds.
 * Returns screenshotId, path, and refLegend.
 */
export function annotateScreenshot(
  base64Png: string,
  refs: RefEntry[],
  opts: AnnotateOptions,
): AnnotatedScreenshotResult {
  const screenshotId = `ss_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

  // Decode PNG
  const buf = Buffer.from(base64Png, 'base64');
  const png = PNG.sync.read(buf);

  const legend: AnnotatedScreenshotResult['refLegend'] = [];

  refs.forEach((entry, idx) => {
    const label = `[${idx + 1}]`;
    legend.push({
      ref: entry.ref,
      role: entry.role,
      name: entry.name,
      bounds: entry.bounds,
    });

    if (!entry.bounds) return;
    const { x, y, width, height } = entry.bounds;

    // Skip if off-screen (negative or zero area)
    if (width <= 0 || height <= 0 || x < 0 || y < 0) return;
    if (x >= png.width || y >= png.height) return;

    drawBadge(png, Math.round(x), Math.round(y), label);
  });

  // Re-encode PNG
  const outBuf = PNG.sync.write(png);
  mkdirSync(opts.outputDir, { recursive: true });
  const filename = `${screenshotId}.png`;
  const filePath = join(opts.outputDir, filename);
  writeFileSync(filePath, outBuf);

  return { screenshotId, path: filePath, refLegend: legend };
}
