/**
 * CaptureStore — in-memory store with LRU eviction and JSONL event log.
 *
 * Per spec §6.8. Caps from shared/constants.ts:
 *   NETWORK_RECORD_CAP = 5000
 *   CONSOLE_RECORD_CAP = 5000
 *   BODY_TOTAL_CAP_BYTES = 100 MB
 *   SCREENSHOT_CAP = 50
 *
 * Emits 'network', 'console', 'navigation', 'snapshot' events for IPC push.
 */

import { EventEmitter } from 'node:events';
import type {
  NetworkRequestRecord,
  ConsoleMessageRecord,
  NavigationRecord,
  PageSnapshot,
} from '@shared/types.js';
import {
  MAX_NETWORK_RECORDS,
  MAX_CONSOLE_RECORDS,
} from '@shared/constants.js';

// ─── Filter types ─────────────────────────────────────────────────────────────

export interface NetworkFilter {
  navigationId?: string;
  urlIncludes?: string;
  method?: string;
  statusMin?: number;
  statusMax?: number;
  resourceType?: string;
  failedOnly?: boolean;
  limit?: number;
}

export interface ConsoleFilter {
  navigationId?: string;
  level?: 'verbose' | 'info' | 'warning' | 'error';
  textIncludes?: string;
  limit?: number;
}

// ─── Store stats ──────────────────────────────────────────────────────────────

export interface CaptureStoreStats {
  networkRecords: number;
  consoleRecords: number;
  navigationRecords: number;
  hasSnapshot: boolean;
  bodyBytesTotal: number;
  evictedNetworkCount: number;
  evictedConsoleCount: number;
}

// ─── JSONL event shape ────────────────────────────────────────────────────────

export interface CaptureEvent {
  type: string;
  t: string;
  payload: unknown;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface CaptureStore {
  on(event: 'network', listener: (record: NetworkRequestRecord) => void): this;
  on(event: 'console', listener: (record: ConsoleMessageRecord) => void): this;
  on(event: 'navigation', listener: (record: NavigationRecord) => void): this;
  on(event: 'snapshot', listener: (snapshot: PageSnapshot) => void): this;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class CaptureStore extends EventEmitter {
  // Network: Map preserves insertion order → LRU eviction is FIFO on first key
  private readonly networkMap = new Map<string, NetworkRequestRecord>();
  private readonly consoleList: ConsoleMessageRecord[] = [];
  private readonly navigationList: NavigationRecord[] = [];
  private currentSnapshot: PageSnapshot | undefined;

  // Body bytes accounting for the 100 MB session cap
  private bodyBytesTotal = 0;

  // Eviction counters for stats
  private evictedNetworkCount = 0;
  private evictedConsoleCount = 0;

  // JSONL event log: optional external writer, set via setEventWriter
  private eventWriter: ((event: CaptureEvent) => void) | null = null;

  constructor() {
    super();
    this.setMaxListeners(50);
  }

  setEventWriter(writer: (event: CaptureEvent) => void): void {
    this.eventWriter = writer;
  }

  // ─── Network ────────────────────────────────────────────────────────────────

  upsertNetworkRequest(rec: NetworkRequestRecord): void {
    const existing = this.networkMap.get(rec.id);

    // Update body bytes accounting
    if (existing?.responseBody?.sizeBytes) {
      this.bodyBytesTotal -= existing.responseBody.sizeBytes;
    }
    if (rec.responseBody?.sizeBytes) {
      this.bodyBytesTotal += rec.responseBody.sizeBytes;
    }

    this.networkMap.set(rec.id, rec);

    // LRU eviction: remove oldest entry if over cap
    while (this.networkMap.size > MAX_NETWORK_RECORDS) {
      const firstKey = this.networkMap.keys().next().value;
      if (firstKey !== undefined) {
        const evicted = this.networkMap.get(firstKey);
        if (evicted?.responseBody?.sizeBytes) {
          this.bodyBytesTotal -= evicted.responseBody.sizeBytes;
        }
        this.networkMap.delete(firstKey);
        this.evictedNetworkCount++;
      } else {
        break;
      }
    }

    this.emit('network', rec);
    this.appendEvent({ type: 'network', t: new Date().toISOString(), payload: rec });
  }

  listNetworkRequests(filter: NetworkFilter = {}): NetworkRequestRecord[] {
    const limit = filter.limit ?? 500;
    const results: NetworkRequestRecord[] = [];

    // Iterate in insertion order (oldest first), collect matches up to limit
    for (const rec of this.networkMap.values()) {
      if (filter.navigationId !== undefined && rec.navigationId !== filter.navigationId) continue;
      if (filter.urlIncludes !== undefined && !rec.url.includes(filter.urlIncludes)) continue;
      if (filter.method !== undefined && rec.method.toUpperCase() !== filter.method.toUpperCase()) continue;
      if (filter.statusMin !== undefined && (rec.status === undefined || rec.status < filter.statusMin)) continue;
      if (filter.statusMax !== undefined && (rec.status === undefined || rec.status > filter.statusMax)) continue;
      if (filter.resourceType !== undefined && rec.resourceType !== filter.resourceType) continue;
      if (filter.failedOnly === true && !rec.failed) continue;

      results.push(rec);
      if (results.length >= limit) break;
    }

    return results;
  }

  getNetworkRequest(id: string): NetworkRequestRecord | undefined {
    return this.networkMap.get(id);
  }

  // ─── Console ─────────────────────────────────────────────────────────────────

  addConsoleMessage(rec: ConsoleMessageRecord): void {
    this.consoleList.push(rec);

    // LRU eviction: remove oldest entries if over cap
    while (this.consoleList.length > MAX_CONSOLE_RECORDS) {
      this.consoleList.shift();
      this.evictedConsoleCount++;
    }

    this.emit('console', rec);
    this.appendEvent({ type: 'console', t: new Date().toISOString(), payload: rec });
  }

  listConsoleMessages(filter: ConsoleFilter = {}): ConsoleMessageRecord[] {
    const limit = filter.limit ?? 500;
    const results: ConsoleMessageRecord[] = [];

    for (const msg of this.consoleList) {
      if (filter.navigationId !== undefined && msg.navigationId !== filter.navigationId) continue;
      if (filter.level !== undefined && msg.level !== filter.level) continue;
      if (filter.textIncludes !== undefined && !msg.text.includes(filter.textIncludes)) continue;

      results.push(msg);
      if (results.length >= limit) break;
    }

    return results;
  }

  // ─── Navigation ──────────────────────────────────────────────────────────────

  addNavigation(rec: NavigationRecord): void {
    this.navigationList.push(rec);
    this.emit('navigation', rec);
    this.appendEvent({ type: 'navigation', t: new Date().toISOString(), payload: rec });
  }

  updateNavigation(id: string, partial: Partial<NavigationRecord>): void {
    const idx = this.navigationList.findIndex((n) => n.id === id);
    if (idx === -1) return;
    // Immutable update
    this.navigationList[idx] = { ...this.navigationList[idx]!, ...partial };
    this.emit('navigation', this.navigationList[idx]!);
  }

  getNavigation(id: string): NavigationRecord | undefined {
    return this.navigationList.find((n) => n.id === id);
  }

  listNavigations(): NavigationRecord[] {
    return [...this.navigationList];
  }

  getCurrentNavigationId(): string | undefined {
    // The latest navigation record that is not failed/stopped
    for (let i = this.navigationList.length - 1; i >= 0; i--) {
      const nav = this.navigationList[i]!;
      if (nav.status !== 'failed' && nav.status !== 'stopped') {
        return nav.id;
      }
    }
    return this.navigationList[this.navigationList.length - 1]?.id;
  }

  // ─── Snapshot ────────────────────────────────────────────────────────────────

  getCurrentSnapshot(): PageSnapshot | undefined {
    return this.currentSnapshot;
  }

  setCurrentSnapshot(snap: PageSnapshot): void {
    this.currentSnapshot = snap;
    this.emit('snapshot', snap);
    this.appendEvent({ type: 'snapshot', t: new Date().toISOString(), payload: snap });
  }

  // ─── JSONL event log ─────────────────────────────────────────────────────────

  appendEvent(event: CaptureEvent): void {
    if (this.eventWriter) {
      this.eventWriter(event);
    }
  }

  // ─── Stats ────────────────────────────────────────────────────────────────────

  getStats(): CaptureStoreStats {
    return {
      networkRecords: this.networkMap.size,
      consoleRecords: this.consoleList.length,
      navigationRecords: this.navigationList.length,
      hasSnapshot: this.currentSnapshot !== undefined,
      bodyBytesTotal: this.bodyBytesTotal,
      evictedNetworkCount: this.evictedNetworkCount,
      evictedConsoleCount: this.evictedConsoleCount,
    };
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────────

  clear(): void {
    this.networkMap.clear();
    this.consoleList.length = 0;
    this.navigationList.length = 0;
    this.currentSnapshot = undefined;
    this.bodyBytesTotal = 0;
    this.evictedNetworkCount = 0;
    this.evictedConsoleCount = 0;
  }
}
