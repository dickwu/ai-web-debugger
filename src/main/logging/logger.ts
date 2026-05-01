/**
 * Minimal JSONL logger for the main process.
 *
 * Spec §10.5, §8.2 security requirement:
 *   NEVER writes these keys: Authorization, Cookie, Set-Cookie, x-api-key,
 *   LLM_API_KEY, password, token (case-insensitive match).
 *
 * Rotates at LOG_ROTATE_BYTES (best-effort — renames current file to .1).
 */

import { createWriteStream, existsSync, renameSync, statSync, mkdirSync } from 'node:fs';
import type { WriteStream } from 'node:fs';
import { join } from 'node:path';
import { LOG_FILE_NAME, LOG_ROTATE_BYTES } from '@shared/constants.js';

// Keys that must never appear in log output (case-insensitive).
const SECRET_KEYS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'access-token',
  'refresh-token',
  'llm_api_key',
  'password',
  'token',
  'secret',
  'apikey',
]);

type LogFields = Record<string, unknown>;

function scrubFields(fields: LogFields): LogFields {
  const result: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (SECRET_KEYS.has(key.toLowerCase())) {
      result[key] = '[REDACTED]';
    } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      // Recursively scrub nested objects.
      result[key] = scrubFields(value as LogFields);
    } else {
      result[key] = value;
    }
  }
  return result;
}

class Logger {
  private stream: WriteStream | null = null;
  private logDir = '';
  private logPath = '';
  private bytesWritten = 0;

  /**
   * Must be called once from AppController.start() after app.getPath('userData')
   * is available.
   */
  init(userDataPath: string): void {
    this.logDir = join(userDataPath, 'logs');
    this.logPath = join(this.logDir, LOG_FILE_NAME);
    mkdirSync(this.logDir, { recursive: true });

    if (existsSync(this.logPath)) {
      try {
        this.bytesWritten = statSync(this.logPath).size;
      } catch {
        this.bytesWritten = 0;
      }
    }

    this.stream = createWriteStream(this.logPath, { flags: 'a', encoding: 'utf8' });
  }

  info(event: string, fields: LogFields = {}): void {
    this.write('info', event, fields);
  }

  warn(event: string, fields: LogFields = {}): void {
    this.write('warn', event, fields);
  }

  error(event: string, fields: LogFields = {}): void {
    this.write('error', event, fields);
  }

  flush(): void {
    // WriteStream does not expose a synchronous flush; close + reopen if needed.
    // Best-effort: the OS will flush on process exit.
    if (this.stream) {
      this.stream.end();
      this.stream = null;
    }
  }

  // ─── Internal ───────────────────────────────────────────────────────────────

  private write(level: string, event: string, fields: LogFields): void {
    const scrubbed = scrubFields(fields);
    const entry = JSON.stringify({
      ts: new Date().toISOString(),
      level,
      event,
      ...scrubbed,
    });

    if (!this.stream) {
      // Fallback to console when not yet initialised (startup phase).
      console.error(`[logger not initialised] ${level} ${event}`, scrubbed);
      return;
    }

    // Best-effort rotation.
    if (this.bytesWritten >= LOG_ROTATE_BYTES) {
      this.rotate();
    }

    const line = entry + '\n';
    this.stream.write(line);
    this.bytesWritten += line.length;
  }

  private rotate(): void {
    if (!this.stream) return;
    this.stream.end();
    this.stream = null;
    try {
      renameSync(this.logPath, this.logPath + '.1');
    } catch {
      // Ignore rotation failure; just start a new file.
    }
    this.bytesWritten = 0;
    this.stream = createWriteStream(this.logPath, { flags: 'a', encoding: 'utf8' });
  }
}

// Singleton — imported wherever logging is needed in the main process.
export const logger = new Logger();
