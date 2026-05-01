/**
 * CDPClient — wraps Electron webContents.debugger with a typed EventEmitter API.
 *
 * Per spec §6.3 verbatim. EventEmitter re-emits every CDP message as both
 * a generic 'event' and a method-specific event so consumers can subscribe by name.
 */

import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { logger } from '../logging/logger.js';

export interface CDPEventPayload {
  method: string;
  params: unknown;
  sessionId?: string;
  receivedAt: string;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface CDPClient {
  on(event: 'event', listener: (payload: CDPEventPayload) => void): this;
  on(event: 'detach', listener: (reason: string) => void): this;
  on(event: string, listener: (params: unknown, sessionId?: string) => void): this;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class CDPClient extends EventEmitter {
  private attached = false;

  constructor(private readonly wc: WebContents) {
    super();
    this.setMaxListeners(100); // Multiple recorders will subscribe to the same event

    this.wc.debugger.on('message', (_event, method, params, sessionId) => {
      const payload: CDPEventPayload = {
        method,
        params,
        sessionId: sessionId || undefined,
        receivedAt: new Date().toISOString(),
      };
      // Generic 'event' listener (CaptureStore JSONL append, etc.)
      this.emit('event', payload);
      // Method-specific listener (NetworkRecorder, ConsoleRecorder, etc.)
      this.emit(method, params, sessionId || undefined);
    });

    this.wc.debugger.on('detach', (_event, reason) => {
      this.attached = false;
      logger.warn('cdp_detached', { reason });
      this.emit('detach', reason);
    });
  }

  attach(): void {
    if (this.wc.debugger.isAttached()) {
      this.attached = true;
      return;
    }
    try {
      this.wc.debugger.attach('1.3');
      this.attached = true;
      logger.info('cdp_attached', {});
    } catch (err) {
      logger.error('cdp_attach_failed', { error: String(err) });
      throw err;
    }
  }

  detach(): void {
    if (this.wc.debugger.isAttached()) {
      try {
        this.wc.debugger.detach();
      } catch (err) {
        logger.warn('cdp_detach_error', { error: String(err) });
      }
    }
    this.attached = false;
  }

  async send<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<T> {
    if (!this.attached) {
      this.attach();
    }
    return this.wc.debugger.sendCommand(method, params ?? {}, sessionId) as Promise<T>;
  }

  isAttached(): boolean {
    return this.attached;
  }

  async enableMvpDomains(): Promise<void> {
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Network.enable', {
      maxTotalBufferSize: 100 * 1024 * 1024,  // 100 MB
      maxResourceBufferSize: 10 * 1024 * 1024, // 10 MB
    });
    // Accessibility is experimental — swallow failure, do not block MVP.
    try {
      await this.send('Accessibility.enable');
    } catch {
      logger.warn('cdp_accessibility_enable_failed', {});
    }
  }
}
