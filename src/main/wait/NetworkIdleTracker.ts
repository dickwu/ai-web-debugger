/**
 * NetworkIdleTracker — monitors CDP Network events to detect when the page
 * reaches a "network idle" state.  Spec §18.4.
 *
 * "Idle" = inflight.size <= idleThreshold for idleWindowMs continuously.
 *
 * Emits 'idle' and 'busy' events.
 */

import { EventEmitter } from 'node:events';

export interface CDPNetworkClientLike {
  on(event: string, listener: (params: unknown) => void): void;
  off(event: string, listener: (params: unknown) => void): void;
}

export interface NetworkIdleTrackerOptions {
  /** Max inflight requests that still counts as idle (default 2). */
  idleThreshold?: number;
  /** Milliseconds of continuous idle before emitting 'idle' (default 500). */
  idleWindowMs?: number;
}

export interface NetworkIdleResult {
  ok: boolean;
  idleAt?: string;
  elapsedMs: number;
  error?: string;
}

const TRACKED_TYPES = new Set([
  'xhr', 'fetch', 'document', 'script', 'stylesheet', 'image',
]);

export class NetworkIdleTracker extends EventEmitter {
  private readonly inflight = new Set<string>();
  private readonly idleThreshold: number;
  private readonly idleWindowMs: number;
  private idleWindowTimer: ReturnType<typeof setTimeout> | undefined;
  private isIdle = false;

  private readonly onRequestWillBeSent: (p: unknown) => void;
  private readonly onLoadingFinished: (p: unknown) => void;
  private readonly onLoadingFailed: (p: unknown) => void;

  constructor(
    private readonly cdpClient: CDPNetworkClientLike,
    opts?: NetworkIdleTrackerOptions,
  ) {
    super();
    this.idleThreshold = opts?.idleThreshold ?? 2;
    this.idleWindowMs = opts?.idleWindowMs ?? 500;

    this.onRequestWillBeSent = (p: unknown) => {
      const params = p as { requestId: string; type?: string };
      const type = (params.type ?? '').toLowerCase();
      if (!TRACKED_TYPES.has(type) && type !== '') return;
      this.inflight.add(params.requestId);
      this.onBusy();
    };

    this.onLoadingFinished = (p: unknown) => {
      const params = p as { requestId: string };
      this.inflight.delete(params.requestId);
      this.checkIdle();
    };

    this.onLoadingFailed = (p: unknown) => {
      const params = p as { requestId: string };
      this.inflight.delete(params.requestId);
      this.checkIdle();
    };

    cdpClient.on('Network.requestWillBeSent', this.onRequestWillBeSent);
    cdpClient.on('Network.loadingFinished', this.onLoadingFinished);
    cdpClient.on('Network.loadingFailed', this.onLoadingFailed);

    // Kick off idle detection if already at threshold on construction
    if (this.inflight.size <= this.idleThreshold) {
      this.checkIdle();
    }
  }

  /** Current inflight count. */
  get inflightCount(): number {
    return this.inflight.size;
  }

  /**
   * Returns a promise that resolves when idle state is reached, or times out.
   * Always resolves (never rejects).
   */
  waitForIdle(timeoutMs: number): Promise<NetworkIdleResult> {
    return new Promise((resolve) => {
      const start = Date.now();
      let settled = false;

      let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
      let busyListener: (() => void) | undefined;

      const settle = (ok: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
        this.off('idle', idleListener);
        if (busyListener) this.off('busy', busyListener);
        const elapsedMs = Date.now() - start;
        if (ok) {
          resolve({ ok: true, idleAt: new Date().toISOString(), elapsedMs });
        } else {
          resolve({ ok: false, elapsedMs, error: error ?? 'timeout' });
        }
      };

      const idleListener = () => settle(true);

      timeoutTimer = setTimeout(() => settle(false, 'timeout'), timeoutMs);

      // If already in idle state (window already expired), resolve immediately
      if (this.isIdle && this.inflight.size <= this.idleThreshold) {
        settle(true);
        return;
      }

      this.once('idle', idleListener);

      // If at threshold but idle window not yet running, arm it now
      if (this.inflight.size <= this.idleThreshold && this.idleWindowTimer === undefined) {
        this.checkIdle();
      }
    });
  }

  private onBusy(): void {
    if (this.idleWindowTimer !== undefined) {
      clearTimeout(this.idleWindowTimer);
      this.idleWindowTimer = undefined;
    }
    if (this.isIdle) {
      this.isIdle = false;
      this.emit('busy');
    }
  }

  private checkIdle(): void {
    if (this.inflight.size > this.idleThreshold) return;
    if (this.idleWindowTimer !== undefined) return;

    this.idleWindowTimer = setTimeout(() => {
      this.idleWindowTimer = undefined;
      if (this.inflight.size <= this.idleThreshold) {
        this.isIdle = true;
        this.emit('idle');
      }
    }, this.idleWindowMs);
  }

  dispose(): void {
    if (this.idleWindowTimer !== undefined) {
      clearTimeout(this.idleWindowTimer);
    }
    this.cdpClient.off('Network.requestWillBeSent', this.onRequestWillBeSent);
    this.cdpClient.off('Network.loadingFinished', this.onLoadingFinished);
    this.cdpClient.off('Network.loadingFailed', this.onLoadingFailed);
    this.removeAllListeners();
  }
}
