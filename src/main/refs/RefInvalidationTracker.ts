/**
 * RefInvalidationTracker — subscribes to events that should mark the current
 * ref map stale and calls RefStore.invalidate accordingly.
 *
 * Events handled:
 *  - Top-level navigation (Electron `did-navigate`)
 *  - SPA route change (`did-navigate-in-page`)
 *  - Dialog opened (notifyDialogOpened() — Phase 3b will fire it)
 *  - Major DOM mutation: CDP `DOM.documentUpdated` (when CDPClient provided)
 *  - Manual trigger from page.click / page.type settle window
 *
 * Spec §18.2.
 */

import { EventEmitter } from 'node:events';
import type { RefStore } from './RefStore.js';

/** Minimal CDPClient surface needed by this tracker. */
export interface CDPClientLike {
  on(event: string, listener: (params: unknown) => void): void;
  off(event: string, listener: (params: unknown) => void): void;
}

/** Minimal Electron WebContents surface needed. */
export interface WebContentsLike {
  on(event: string, listener: (...args: unknown[]) => void): void;
  off(event: string, listener: (...args: unknown[]) => void): void;
}

export interface InvalidatedEvent {
  tabId: string;
  snapshotId: string | undefined;
  reason: string;
}

export interface RefInvalidationTrackerOptions {
  /** Milliseconds to wait after a page action before invalidating (default 200). */
  settleMs?: number;
}

export class RefInvalidationTracker extends EventEmitter {
  private readonly store: RefStore;
  private readonly tabId: string;
  private readonly settleMs: number;

  // Held for cleanup
  private readonly cdpClient: CDPClientLike | undefined;
  private readonly webContents: WebContentsLike | undefined;
  private readonly onDomUpdated: () => void;
  private readonly onDidNavigate: () => void;
  private readonly onDidNavigateInPage: () => void;

  private settleTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    tabId: string,
    store: RefStore,
    webContents?: WebContentsLike,
    cdpClient?: CDPClientLike,
    opts?: RefInvalidationTrackerOptions,
  ) {
    super();
    this.store = store;
    this.tabId = tabId;
    this.settleMs = opts?.settleMs ?? 200;
    this.cdpClient = cdpClient;
    this.webContents = webContents;

    // Bind listeners so we can remove them later
    this.onDomUpdated = () => {
      this.triggerInvalidation('dom_mutation');
    };

    this.onDidNavigate = () => {
      this.triggerInvalidation('navigation');
    };

    this.onDidNavigateInPage = () => {
      this.triggerInvalidation('spa_route');
    };

    if (webContents) {
      webContents.on('did-navigate', this.onDidNavigate);
      webContents.on('did-navigate-in-page', this.onDidNavigateInPage);
    }

    if (cdpClient) {
      cdpClient.on('DOM.documentUpdated', this.onDomUpdated);
    }
  }

  /**
   * Call this when a dialog (alert/confirm/prompt) is opened.
   * Phase 3b's DialogManager will call this.
   */
  notifyDialogOpened(): void {
    this.triggerInvalidation('dialog');
  }

  /**
   * Call this after a successful page.click / page.type with the default
   * settle window before the invalidation is applied. Cancels any pending
   * settle timer and restarts it.
   */
  notifyPageAction(): void {
    if (this.settleTimer !== undefined) {
      clearTimeout(this.settleTimer);
    }
    this.settleTimer = setTimeout(() => {
      this.settleTimer = undefined;
      this.triggerInvalidation('manual');
    }, this.settleMs);
  }

  /** Immediately invalidate without a settle window. */
  forceInvalidate(reason: 'navigation' | 'dom_mutation' | 'spa_route' | 'dialog' | 'manual' | 'unknown'): void {
    this.triggerInvalidation(reason);
  }

  private triggerInvalidation(
    reason: 'navigation' | 'dom_mutation' | 'spa_route' | 'dialog' | 'manual' | 'unknown',
  ): void {
    const active = this.store.getActive(this.tabId);
    const snapshotId = active?.snapshotId;
    this.store.invalidate(this.tabId, reason);

    const evt: InvalidatedEvent = { tabId: this.tabId, snapshotId, reason };
    this.emit('invalidated', evt);
  }

  /** Remove all listeners and cancel any pending settle timer. */
  dispose(): void {
    if (this.settleTimer !== undefined) {
      clearTimeout(this.settleTimer);
      this.settleTimer = undefined;
    }
    if (this.webContents) {
      this.webContents.off('did-navigate', this.onDidNavigate);
      this.webContents.off('did-navigate-in-page', this.onDidNavigateInPage);
    }
    if (this.cdpClient) {
      this.cdpClient.off('DOM.documentUpdated', this.onDomUpdated);
    }
    this.removeAllListeners();
  }
}
