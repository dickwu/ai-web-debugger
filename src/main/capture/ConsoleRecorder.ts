/**
 * ConsoleRecorder — captures Runtime.consoleAPICalled + exceptionThrown.
 *
 * Per spec §6.5. Key behaviors:
 *   - RemoteObject preview only — never deep-expand objects
 *   - Each arg capped at 8 KB serialized
 *   - Stable IDs: msg_<n> (monotone counter)
 *   - Tagged with current navigationId + executionContextId
 *   - Falls back to webContents 'console-message' event with source='electron-webcontents'
 */

import type { WebContents } from 'electron';
import type { CDPClient } from '../cdp/CDPClient.js';
import type { CaptureStore } from './CaptureStore.js';
import type { ConsoleMessageRecord, SerializedRemoteObject } from '@shared/types.js';
import type {
  RuntimeConsoleAPICalledParams,
  RuntimeExceptionThrownParams,
  CdpRemoteObject,
} from '../cdp/cdpTypes.js';

// 8 KB cap per serialized argument
const ARG_SERIALIZED_CAP = 8 * 1024;

// Map CDP console API type → level
function typeToLevel(type: string): ConsoleMessageRecord['level'] {
  switch (type) {
    case 'error':
    case 'assert':
      return 'error';
    case 'warning':
      return 'warning';
    case 'debug':
      return 'verbose';
    default:
      return 'info';
  }
}

export class ConsoleRecorder {
  private counter = 0;

  constructor(
    private readonly cdp: CDPClient,
    private readonly store: CaptureStore,
    private readonly getNavigationId: () => string | undefined,
    private readonly webContents?: WebContents,
  ) {}

  start(): void {
    this.cdp.on('Runtime.consoleAPICalled', (params: unknown) => {
      this.onConsoleAPICalled(params as RuntimeConsoleAPICalledParams);
    });

    this.cdp.on('Runtime.exceptionThrown', (params: unknown) => {
      this.onExceptionThrown(params as RuntimeExceptionThrownParams);
    });

    this.cdp.on('Runtime.executionContextsCleared', () => {
      // Navigation occurred — no specific action needed, navigationId handles context
    });

    // Fallback: Electron webContents console-message event
    if (this.webContents) {
      this.webContents.on('console-message', (_event, level, message, line, sourceId) => {
        // Only use as fallback — prefer CDP events when they arrive
        const id = this.nextId();
        const rec: ConsoleMessageRecord = {
          id,
          navigationId: this.getNavigationId(),
          type: 'log',
          level: electronLevelToLevel(level),
          text: message,
          url: sourceId || undefined,
          lineNumber: line || undefined,
          timestamp: Date.now(),
          source: 'electron-webcontents',
        };
        this.store.addConsoleMessage(rec);
      });
    }
  }

  stop(): void {
    this.cdp.removeAllListeners('Runtime.consoleAPICalled');
    this.cdp.removeAllListeners('Runtime.exceptionThrown');
    this.cdp.removeAllListeners('Runtime.executionContextsCleared');
  }

  // ─── CDP event handlers ───────────────────────────────────────────────────────

  private onConsoleAPICalled(params: RuntimeConsoleAPICalledParams): void {
    const args = (params.args ?? []).map((arg) => this.serializeRemoteObject(arg));

    // Build text representation from args
    const text = args
      .map((a) => {
        if (a.value !== undefined) return String(a.value);
        if (a.description) return a.description;
        return `[${a.type ?? 'unknown'}]`;
      })
      .join(' ');

    const id = this.nextId();
    const rec: ConsoleMessageRecord = {
      id,
      navigationId: this.getNavigationId(),
      type: params.type,
      level: typeToLevel(params.type),
      text,
      args,
      timestamp: params.timestamp,
      executionContextId: params.executionContextId,
      stackTrace: params.stackTrace,
      source: 'cdp-runtime',
    };

    this.store.addConsoleMessage(rec);
  }

  private onExceptionThrown(params: RuntimeExceptionThrownParams): void {
    const details = params.exceptionDetails;
    const exObj = details.exception;

    const text =
      (exObj?.description ?? details.text) ||
      `Exception at ${details.url ?? 'unknown'}:${details.lineNumber}`;

    const id = this.nextId();
    const rec: ConsoleMessageRecord = {
      id,
      navigationId: this.getNavigationId(),
      type: 'exception',
      level: 'error',
      text,
      url: details.url,
      lineNumber: details.lineNumber,
      columnNumber: details.columnNumber,
      stackTrace: details.stackTrace,
      timestamp: params.timestamp,
      executionContextId: details.executionContextId,
      // Include the exception object serialized as the first arg
      args: exObj ? [this.serializeRemoteObject(exObj)] : undefined,
      source: 'cdp-runtime',
    };

    this.store.addConsoleMessage(rec);
  }

  // ─── RemoteObject serialization ───────────────────────────────────────────────

  /**
   * Serialize a CDP RemoteObject into a SerializedRemoteObject.
   * - Prefers value, falls back to description
   * - Preserves type/subtype/className/preview
   * - Caps serialized size at ARG_SERIALIZED_CAP
   * - Never deep-expands objects
   */
  serializeRemoteObject(obj: CdpRemoteObject): SerializedRemoteObject {
    const result: SerializedRemoteObject = {
      type: obj.type,
      subtype: obj.subtype,
      className: obj.className,
      preview: obj.preview,
    };

    if (obj.value !== undefined) {
      result.value = obj.value;
    } else if (obj.unserializableValue !== undefined) {
      result.unserializableValue = obj.unserializableValue;
    } else if (obj.description !== undefined) {
      result.description = obj.description;
    }

    // Cap total serialized size
    const serialized = JSON.stringify(result);
    if (Buffer.byteLength(serialized, 'utf8') > ARG_SERIALIZED_CAP) {
      // Return a trimmed version with just type + truncated description
      return {
        type: obj.type,
        subtype: obj.subtype,
        className: obj.className,
        description: (obj.description ?? '').slice(0, 200) + ' [truncated]',
      };
    }

    return result;
  }

  // ─── ID generation ────────────────────────────────────────────────────────────

  private nextId(): string {
    this.counter++;
    return `msg_${this.counter}`;
  }

  getCounter(): number {
    return this.counter;
  }
}

// Map Electron console level integer to our level string
function electronLevelToLevel(level: number): ConsoleMessageRecord['level'] {
  switch (level) {
    case 0:
      return 'verbose';
    case 1:
      return 'info';
    case 2:
      return 'warning';
    case 3:
      return 'error';
    default:
      return 'info';
  }
}
