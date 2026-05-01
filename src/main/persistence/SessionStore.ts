/**
 * SessionStore — manages session metadata JSON file.
 *
 * Path: <userData>/sessions/<sessionId>/session.json
 * Fields: id, createdAt, updatedAt, currentNavigationId?, settings
 */

import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { logger } from '../logging/logger.js';
import type { CaptureSession, CaptureSettings } from '@shared/types.js';

export class SessionStore {
  private sessionPath = '';
  private data: CaptureSession | null = null;

  init(sessionDir: string, id: string, settings: CaptureSettings): void {
    mkdirSync(sessionDir, { recursive: true });
    this.sessionPath = join(sessionDir, 'session.json');

    if (existsSync(this.sessionPath)) {
      try {
        const raw = readFileSync(this.sessionPath, 'utf8');
        this.data = JSON.parse(raw) as CaptureSession;
        logger.info('session_store_loaded', { id });
        return;
      } catch (err) {
        logger.warn('session_store_load_failed', { error: String(err) });
      }
    }

    const now = new Date().toISOString();
    this.data = {
      id,
      createdAt: now,
      updatedAt: now,
      settings,
    };
    this.persist();
    logger.info('session_store_created', { id });
  }

  update(partial: Partial<Omit<CaptureSession, 'id' | 'createdAt'>>): void {
    if (!this.data) throw new Error('SessionStore not initialized');
    this.data = {
      ...this.data,
      ...partial,
      updatedAt: new Date().toISOString(),
    };
    this.persist();
  }

  read(): CaptureSession {
    if (!this.data) throw new Error('SessionStore not initialized');
    return { ...this.data };
  }

  private persist(): void {
    if (!this.data || !this.sessionPath) return;
    try {
      writeFileSync(this.sessionPath, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (err) {
      logger.error('session_store_write_failed', { error: String(err) });
    }
  }
}
