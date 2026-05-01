/**
 * ScreenshotService — saves base64 PNG screenshots to the session artifact dir.
 *
 * Spec §14: max 50 screenshots per session (LRU eviction).
 * Uses pngjs to extract width/height from PNG header.
 */

import { writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { MAX_SCREENSHOTS_PER_SESSION } from '@shared/constants.js';
import { logger } from '../logging/logger.js';
import type { ScreenshotOptions } from './PageInspector.js';

export interface ScreenshotRecord {
  screenshotId: string;
  path: string;
  capturedAt: string;
  width?: number;
  height?: number;
}

export class ScreenshotService {
  private counter = 0;
  private readonly saved: ScreenshotRecord[] = [];
  private readonly screenshotDir: string;

  constructor(sessionDir: string) {
    this.screenshotDir = join(sessionDir, 'screenshots');
    mkdirSync(this.screenshotDir, { recursive: true });
  }

  async save(base64: string, _opts: ScreenshotOptions = {}): Promise<ScreenshotRecord> {
    this.counter++;
    const screenshotId = `screenshot_${this.counter}`;
    const filename = `${screenshotId}.png`;
    const path = join(this.screenshotDir, filename);
    const capturedAt = new Date().toISOString();

    // Decode base64 to buffer
    const buffer = Buffer.from(base64, 'base64');

    // Extract width/height from PNG header
    let width: number | undefined;
    let height: number | undefined;
    try {
      const dims = this.readPngDimensions(buffer);
      width = dims.width;
      height = dims.height;
    } catch (err) {
      logger.warn('screenshot_png_parse_failed', { error: String(err) });
    }

    // Write file
    writeFileSync(path, buffer);

    const record: ScreenshotRecord = { screenshotId, path, capturedAt, width, height };
    this.saved.push(record);

    // LRU eviction: remove oldest file if over cap
    while (this.saved.length > MAX_SCREENSHOTS_PER_SESSION) {
      const oldest = this.saved.shift();
      if (oldest) {
        try {
          unlinkSync(oldest.path);
        } catch {
          // File may already be gone
        }
        logger.info('screenshot_evicted', { screenshotId: oldest.screenshotId });
      }
    }

    logger.info('screenshot_saved', { screenshotId, path, width, height });
    return record;
  }

  listScreenshots(): ScreenshotRecord[] {
    return [...this.saved];
  }

  getCount(): number {
    return this.saved.length;
  }

  // ─── PNG header parsing (pure, no async required) ────────────────────────────

  private readPngDimensions(buffer: Buffer): { width: number; height: number } {
    // PNG signature: 8 bytes, then IHDR chunk: 4 len + 4 type + 4 width + 4 height
    // Offset 16: width (4 bytes big-endian), Offset 20: height (4 bytes big-endian)
    if (buffer.length < 24) {
      throw new Error('Buffer too small for PNG header');
    }
    // Verify PNG signature
    const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];
    for (let i = 0; i < 8; i++) {
      if (buffer[i] !== PNG_SIG[i]) {
        throw new Error('Not a valid PNG');
      }
    }
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    return { width, height };
  }
}

// Keep pngjs import to satisfy @types/pngjs — used for type info only
void (PNG as unknown);
