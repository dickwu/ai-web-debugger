/**
 * JsonlEventStore — append-only JSONL writer with buffering.
 *
 * Buffers writes (1 KB or 100 ms, whichever first) for throughput.
 * Methods: init, append, flush, close.
 */

import { createWriteStream, mkdirSync } from 'node:fs';
import type { WriteStream } from 'node:fs';
import { join } from 'node:path';
import { logger } from '../logging/logger.js';

const FLUSH_BYTES = 1024;        // 1 KB
const FLUSH_INTERVAL_MS = 100;   // 100 ms

export interface JsonlEvent {
  type: string;
  t: string;
  payload: unknown;
}

export class JsonlEventStore {
  private stream: WriteStream | null = null;
  private buffer: string[] = [];
  private bufferBytes = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  init(sessionDir: string): void {
    mkdirSync(sessionDir, { recursive: true });
    const filePath = join(sessionDir, 'events.jsonl');
    this.stream = createWriteStream(filePath, { flags: 'a', encoding: 'utf8' });
    this.stream.on('error', (err) => {
      logger.error('jsonl_store_write_error', { error: String(err) });
    });
    logger.info('jsonl_store_init', { path: filePath });
  }

  append(event: JsonlEvent): void {
    if (this.closed || !this.stream) return;

    const line = JSON.stringify(event) + '\n';
    this.buffer.push(line);
    this.bufferBytes += line.length;

    // Flush immediately if buffer exceeds threshold
    if (this.bufferBytes >= FLUSH_BYTES) {
      this.flush();
      return;
    }

    // Schedule a delayed flush if not already pending
    if (this.flushTimer === null) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        this.flush();
      }, FLUSH_INTERVAL_MS);
    }
  }

  flush(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.buffer.length === 0 || !this.stream) return;

    const data = this.buffer.join('');
    this.buffer = [];
    this.bufferBytes = 0;
    this.stream.write(data);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.flush();
    if (this.stream) {
      this.stream.end();
      this.stream = null;
    }
  }
}
