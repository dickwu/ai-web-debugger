/**
 * NavigationTracker — listens to WebContents navigation events and produces
 * NavigationRecord objects.
 *
 * Each top-level navigation gets a fresh navigationId (random UUID).
 * Records are stored in memory in Phase 1; the CaptureStore (Phase 2) will
 * persist them.
 *
 * Spec §6.2: events to bind — did-start-loading, dom-ready, did-finish-load,
 * did-fail-load, did-navigate, did-navigate-in-page, render-process-gone.
 */

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';
import type { NavigationRecord } from '@shared/types.js';
import { logger } from '../logging/logger.js';

export interface NavigationTrackerEvents {
  navigation: (record: NavigationRecord) => void;
}

// Typed EventEmitter for NavigationTracker.
export class NavigationTracker extends EventEmitter {
  private currentNavigationId: string | null = null;
  private records = new Map<string, NavigationRecord>();

  constructor(private readonly webContents: WebContents) {
    super();
    this.bind();
  }

  getCurrentNavigationId(): string | null {
    return this.currentNavigationId;
  }

  getRecords(): NavigationRecord[] {
    return Array.from(this.records.values());
  }

  getRecord(id: string): NavigationRecord | undefined {
    return this.records.get(id);
  }

  // ─── Private binding ─────────────────────────────────────────────────────────

  private bind(): void {
    const wc = this.webContents;

    wc.on('did-start-loading', () => {
      const navId = randomUUID();
      this.currentNavigationId = navId;
      const record: NavigationRecord = {
        id: navId,
        url: wc.getURL(),
        startedAt: new Date().toISOString(),
        status: 'started',
        mainFrame: true,
      };
      this.records.set(navId, record);
      logger.info('navigation_started', { navId, url: record.url });
      this.emit('navigation', record);
    });

    wc.on('dom-ready', () => {
      this.updateCurrentRecord({ status: 'dom-ready' });
    });

    wc.on('did-finish-load', () => {
      this.updateCurrentRecord({
        status: 'finished',
        finishedAt: new Date().toISOString(),
        url: wc.getURL(),
      });
    });

    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame) return;
      this.updateCurrentRecord({
        status: 'failed',
        finishedAt: new Date().toISOString(),
        errorCode,
        errorDescription,
        url: validatedURL || wc.getURL(),
      });
      logger.warn('navigation_failed', {
        navId: this.currentNavigationId,
        errorCode,
        errorDescription,
        url: validatedURL,
      });
    });

    wc.on('did-navigate', (_event, url) => {
      this.updateCurrentRecord({ url });
      logger.info('did_navigate', { navId: this.currentNavigationId, url });
    });

    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return;
      // SPA route change — start a new navigation record.
      const navId = randomUUID();
      this.currentNavigationId = navId;
      const record: NavigationRecord = {
        id: navId,
        url,
        startedAt: new Date().toISOString(),
        status: 'finished',
        finishedAt: new Date().toISOString(),
        mainFrame: true,
      };
      this.records.set(navId, record);
      logger.info('navigation_in_page', { navId, url });
      this.emit('navigation', record);
    });

    wc.on('render-process-gone', (_event, details) => {
      logger.error('render_process_gone', {
        navId: this.currentNavigationId,
        reason: details.reason,
        exitCode: details.exitCode,
      });
      this.updateCurrentRecord({ status: 'failed', finishedAt: new Date().toISOString() });
    });
  }

  private updateCurrentRecord(updates: Partial<NavigationRecord>): void {
    if (!this.currentNavigationId) return;
    const existing = this.records.get(this.currentNavigationId);
    if (!existing) return;
    const updated = { ...existing, ...updates };
    this.records.set(this.currentNavigationId, updated);
    this.emit('navigation', updated);
  }
}
