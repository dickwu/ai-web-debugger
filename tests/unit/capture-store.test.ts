/**
 * Unit tests for CaptureStore — LRU eviction and filter combos.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { CaptureStore } from '../../src/main/capture/CaptureStore.js';
import type { NetworkRequestRecord, ConsoleMessageRecord, NavigationRecord } from '../../src/shared/types.js';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeNetworkRecord(id: string, overrides: Partial<NetworkRequestRecord> = {}): NetworkRequestRecord {
  return {
    id,
    navigationId: 'nav_1',
    url: `https://example.com/${id}`,
    method: 'GET',
    startedAt: Date.now() / 1000,
    rawEvents: [],
    ...overrides,
  };
}

function makeConsoleRecord(id: string, overrides: Partial<ConsoleMessageRecord> = {}): ConsoleMessageRecord {
  return {
    id,
    navigationId: 'nav_1',
    type: 'log',
    level: 'info',
    text: `message ${id}`,
    timestamp: Date.now(),
    source: 'cdp-runtime',
    ...overrides,
  };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('CaptureStore', () => {
  let store: CaptureStore;

  beforeEach(() => {
    store = new CaptureStore();
  });

  // ─── Network: basic operations ────────────────────────────────────────────

  it('stores and retrieves network records', () => {
    const rec = makeNetworkRecord('req_1');
    store.upsertNetworkRequest(rec);
    expect(store.getNetworkRequest('req_1')).toEqual(rec);
  });

  it('upserts (overwrites) existing network records', () => {
    const rec1 = makeNetworkRecord('req_1', { status: 200 });
    const rec2 = makeNetworkRecord('req_1', { status: 404 });
    store.upsertNetworkRequest(rec1);
    store.upsertNetworkRequest(rec2);
    expect(store.getNetworkRequest('req_1')!.status).toBe(404);
    expect(store.getStats().networkRecords).toBe(1);
  });

  // ─── Network: LRU eviction ────────────────────────────────────────────────

  it('evicts oldest network records when cap is exceeded', () => {
    // Insert MAX_NETWORK_RECORDS + 10 records
    const cap = 5000;
    for (let i = 0; i < cap + 10; i++) {
      store.upsertNetworkRequest(makeNetworkRecord(`req_${i}`));
    }
    expect(store.getStats().networkRecords).toBe(cap);
    expect(store.getStats().evictedNetworkCount).toBe(10);
    // Oldest records should be gone
    expect(store.getNetworkRequest('req_0')).toBeUndefined();
    expect(store.getNetworkRequest('req_9')).toBeUndefined();
    // Newest records should still be present
    expect(store.getNetworkRequest(`req_${cap + 9}`)).toBeDefined();
  });

  // ─── Network: filter combos ────────────────────────────────────────────────

  it('filters by navigationId', () => {
    store.upsertNetworkRequest(makeNetworkRecord('req_1', { navigationId: 'nav_A' }));
    store.upsertNetworkRequest(makeNetworkRecord('req_2', { navigationId: 'nav_B' }));
    store.upsertNetworkRequest(makeNetworkRecord('req_3', { navigationId: 'nav_A' }));

    const results = store.listNetworkRequests({ navigationId: 'nav_A' });
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.id)).toEqual(['req_1', 'req_3']);
  });

  it('filters by urlIncludes', () => {
    store.upsertNetworkRequest(makeNetworkRecord('req_1', { url: 'https://example.com/api/users' }));
    store.upsertNetworkRequest(makeNetworkRecord('req_2', { url: 'https://example.com/api/posts' }));
    store.upsertNetworkRequest(makeNetworkRecord('req_3', { url: 'https://cdn.example.com/image.png' }));

    const results = store.listNetworkRequests({ urlIncludes: '/api/' });
    expect(results).toHaveLength(2);
  });

  it('filters by method', () => {
    store.upsertNetworkRequest(makeNetworkRecord('req_1', { method: 'GET' }));
    store.upsertNetworkRequest(makeNetworkRecord('req_2', { method: 'POST' }));
    store.upsertNetworkRequest(makeNetworkRecord('req_3', { method: 'PUT' }));

    const results = store.listNetworkRequests({ method: 'POST' });
    expect(results).toHaveLength(1);
    expect(results[0]!.id).toBe('req_2');
  });

  it('filters by statusMin and statusMax', () => {
    store.upsertNetworkRequest(makeNetworkRecord('req_1', { status: 200 }));
    store.upsertNetworkRequest(makeNetworkRecord('req_2', { status: 404 }));
    store.upsertNetworkRequest(makeNetworkRecord('req_3', { status: 500 }));
    store.upsertNetworkRequest(makeNetworkRecord('req_4', { status: 301 }));

    const errors = store.listNetworkRequests({ statusMin: 400, statusMax: 599 });
    expect(errors.map((r) => r.id)).toEqual(['req_2', 'req_3']);
  });

  it('filters by failedOnly', () => {
    store.upsertNetworkRequest(makeNetworkRecord('req_1', { failed: false }));
    store.upsertNetworkRequest(makeNetworkRecord('req_2', { failed: true, errorText: 'net::ERR_CONNECTION_REFUSED' }));
    store.upsertNetworkRequest(makeNetworkRecord('req_3', { failed: true, errorText: 'net::ERR_TIMEOUT' }));

    const failed = store.listNetworkRequests({ failedOnly: true });
    expect(failed).toHaveLength(2);
  });

  it('filters by resourceType', () => {
    store.upsertNetworkRequest(makeNetworkRecord('req_1', { resourceType: 'Document' }));
    store.upsertNetworkRequest(makeNetworkRecord('req_2', { resourceType: 'Script' }));
    store.upsertNetworkRequest(makeNetworkRecord('req_3', { resourceType: 'XHR' }));

    const scripts = store.listNetworkRequests({ resourceType: 'Script' });
    expect(scripts).toHaveLength(1);
    expect(scripts[0]!.id).toBe('req_2');
  });

  it('applies limit to network filter results', () => {
    for (let i = 0; i < 10; i++) {
      store.upsertNetworkRequest(makeNetworkRecord(`req_${i}`));
    }
    const results = store.listNetworkRequests({ limit: 3 });
    expect(results).toHaveLength(3);
  });

  it('combines multiple filters', () => {
    store.upsertNetworkRequest(makeNetworkRecord('req_1', {
      navigationId: 'nav_A', method: 'POST', status: 500, failed: false,
    }));
    store.upsertNetworkRequest(makeNetworkRecord('req_2', {
      navigationId: 'nav_A', method: 'GET', status: 200, failed: false,
    }));
    store.upsertNetworkRequest(makeNetworkRecord('req_3', {
      navigationId: 'nav_B', method: 'POST', status: 500, failed: false,
    }));

    const results = store.listNetworkRequests({
      navigationId: 'nav_A',
      method: 'POST',
      statusMin: 400,
    });
    expect(results).toHaveLength(1);
    expect(results[0]!.id).toBe('req_1');
  });

  // ─── Console: basic operations ────────────────────────────────────────────

  it('stores and retrieves console messages', () => {
    const msg = makeConsoleRecord('msg_1');
    store.addConsoleMessage(msg);
    const results = store.listConsoleMessages({});
    expect(results).toHaveLength(1);
    expect(results[0]!.id).toBe('msg_1');
  });

  // ─── Console: LRU eviction ────────────────────────────────────────────────

  it('evicts oldest console messages when cap is exceeded', () => {
    const cap = 5000;
    for (let i = 0; i < cap + 5; i++) {
      store.addConsoleMessage(makeConsoleRecord(`msg_${i}`));
    }
    expect(store.getStats().consoleRecords).toBe(cap);
    expect(store.getStats().evictedConsoleCount).toBe(5);
  });

  // ─── Console: filter combos ───────────────────────────────────────────────

  it('filters console messages by level', () => {
    store.addConsoleMessage(makeConsoleRecord('msg_1', { level: 'info' }));
    store.addConsoleMessage(makeConsoleRecord('msg_2', { level: 'error' }));
    store.addConsoleMessage(makeConsoleRecord('msg_3', { level: 'warning' }));
    store.addConsoleMessage(makeConsoleRecord('msg_4', { level: 'error' }));

    const errors = store.listConsoleMessages({ level: 'error' });
    expect(errors).toHaveLength(2);
  });

  it('filters console messages by textIncludes', () => {
    store.addConsoleMessage(makeConsoleRecord('msg_1', { text: 'TypeError: cannot read property' }));
    store.addConsoleMessage(makeConsoleRecord('msg_2', { text: 'Loading complete' }));
    store.addConsoleMessage(makeConsoleRecord('msg_3', { text: 'TypeError: undefined is not a function' }));

    const typeerrors = store.listConsoleMessages({ textIncludes: 'TypeError' });
    expect(typeerrors).toHaveLength(2);
  });

  it('filters console messages by navigationId', () => {
    store.addConsoleMessage(makeConsoleRecord('msg_1', { navigationId: 'nav_A' }));
    store.addConsoleMessage(makeConsoleRecord('msg_2', { navigationId: 'nav_B' }));
    store.addConsoleMessage(makeConsoleRecord('msg_3', { navigationId: 'nav_A' }));

    const navA = store.listConsoleMessages({ navigationId: 'nav_A' });
    expect(navA).toHaveLength(2);
  });

  it('applies limit to console filter results', () => {
    for (let i = 0; i < 20; i++) {
      store.addConsoleMessage(makeConsoleRecord(`msg_${i}`));
    }
    const results = store.listConsoleMessages({ limit: 5 });
    expect(results).toHaveLength(5);
  });

  // ─── Navigation ───────────────────────────────────────────────────────────

  it('stores navigation records', () => {
    const nav: NavigationRecord = {
      id: 'nav_1',
      url: 'https://example.com/',
      startedAt: new Date().toISOString(),
      status: 'started',
      mainFrame: true,
    };
    store.addNavigation(nav);
    expect(store.getNavigation('nav_1')).toEqual(nav);
  });

  it('updates navigation records', () => {
    const nav: NavigationRecord = {
      id: 'nav_1',
      url: 'https://example.com/',
      startedAt: new Date().toISOString(),
      status: 'started',
      mainFrame: true,
    };
    store.addNavigation(nav);
    store.updateNavigation('nav_1', { status: 'finished', finishedAt: new Date().toISOString() });
    expect(store.getNavigation('nav_1')!.status).toBe('finished');
  });

  it('getCurrentNavigationId returns latest non-failed navigation', () => {
    store.addNavigation({
      id: 'nav_1', url: 'https://a.com/', startedAt: '', status: 'finished', mainFrame: true,
    });
    store.addNavigation({
      id: 'nav_2', url: 'https://b.com/', startedAt: '', status: 'started', mainFrame: true,
    });
    expect(store.getCurrentNavigationId()).toBe('nav_2');
  });

  // ─── Snapshot ─────────────────────────────────────────────────────────────

  it('stores and retrieves current snapshot', () => {
    expect(store.getCurrentSnapshot()).toBeUndefined();

    const snap = {
      id: 'snap_1',
      capturedAt: new Date().toISOString(),
      url: 'https://example.com/',
      title: 'Example',
      readyState: 'complete' as DocumentReadyState,
      viewport: { width: 1280, height: 800 },
      headings: [],
      links: [],
      forms: [],
      interactiveElements: [],
      frames: [],
      scripts: [],
      stylesheets: [],
      meta: {},
      warnings: [],
    };
    store.setCurrentSnapshot(snap);
    expect(store.getCurrentSnapshot()).toEqual(snap);
  });

  // ─── Events ───────────────────────────────────────────────────────────────

  it('emits network event when record is upserted', () => {
    const emitted: unknown[] = [];
    store.on('network', (rec) => emitted.push(rec));

    store.upsertNetworkRequest(makeNetworkRecord('req_1'));
    expect(emitted).toHaveLength(1);
  });

  it('emits console event when message is added', () => {
    const emitted: unknown[] = [];
    store.on('console', (msg) => emitted.push(msg));

    store.addConsoleMessage(makeConsoleRecord('msg_1'));
    expect(emitted).toHaveLength(1);
  });

  it('emits snapshot event when snapshot is set', () => {
    const emitted: unknown[] = [];
    store.on('snapshot', (snap) => emitted.push(snap));

    store.setCurrentSnapshot({
      id: 'snap_1',
      capturedAt: '',
      url: '',
      title: '',
      readyState: 'complete' as DocumentReadyState,
      viewport: { width: 0, height: 0 },
      headings: [],
      links: [],
      forms: [],
      interactiveElements: [],
      frames: [],
      scripts: [],
      stylesheets: [],
      meta: {},
      warnings: [],
    });
    expect(emitted).toHaveLength(1);
  });

  // ─── Stats ────────────────────────────────────────────────────────────────

  it('getStats returns accurate counts', () => {
    store.upsertNetworkRequest(makeNetworkRecord('req_1'));
    store.upsertNetworkRequest(makeNetworkRecord('req_2'));
    store.addConsoleMessage(makeConsoleRecord('msg_1'));

    const stats = store.getStats();
    expect(stats.networkRecords).toBe(2);
    expect(stats.consoleRecords).toBe(1);
    expect(stats.hasSnapshot).toBe(false);
  });

  // ─── Event writer ─────────────────────────────────────────────────────────

  it('calls event writer when records are added', () => {
    const written: unknown[] = [];
    store.setEventWriter((event) => written.push(event));

    store.upsertNetworkRequest(makeNetworkRecord('req_1'));
    store.addConsoleMessage(makeConsoleRecord('msg_1'));

    expect(written).toHaveLength(2);
  });
});
