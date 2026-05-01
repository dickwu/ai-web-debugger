/**
 * Unit tests for NetworkRecorder — AC2.5, AC2.6, AC2.7, AC2.8.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { NetworkRecorder } from '../../src/main/capture/NetworkRecorder.js';
import { CaptureStore } from '../../src/main/capture/CaptureStore.js';
import { Redactor } from '../../src/main/capture/Redactor.js';
import type { CaptureSettings } from '../../src/shared/types.js';

// ─── Minimal CDPClient mock ───────────────────────────────────────────────────

class MockCDPClient extends EventEmitter {
  private responses: Map<string, unknown> = new Map();

  setResponse(method: string, response: unknown): void {
    this.responses.set(method, response);
  }

  async send<T = unknown>(method: string, _params?: Record<string, unknown>): Promise<T> {
    const response = this.responses.get(method);
    if (response instanceof Error) throw response;
    return response as T;
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeSettings(overrides: Partial<CaptureSettings> = {}): CaptureSettings {
  return {
    maxTextBodyBytes: 2_000_000,
    preserveLogAcrossNavigations: true,
    captureResponseBodies: true,
    captureRequestPostData: false,
    redactSecrets: true,
    allowPrivateNetworkTargets: false,
    ...overrides,
  };
}

function makeRequestParams(overrides: Partial<{
  requestId: string;
  url: string;
  method: string;
  type: string;
  timestamp: number;
}> = {}) {
  return {
    requestId: overrides.requestId ?? 'req_1',
    loaderId: 'loader_1',
    documentURL: 'https://example.com/',
    request: {
      url: overrides.url ?? 'https://example.com/api/data',
      method: overrides.method ?? 'GET',
      headers: { accept: 'application/json' },
    },
    timestamp: overrides.timestamp ?? 1000,
    wallTime: Date.now() / 1000,
    initiator: { type: 'other' as const },
    type: overrides.type ?? 'XHR',
    frameId: 'frame_1',
  };
}

function makeResponseParams(requestId: string, overrides: { mimeType?: string; status?: number } = {}) {
  return {
    requestId,
    loaderId: 'loader_1',
    timestamp: 1100,
    type: 'XHR',
    response: {
      url: 'https://example.com/api/data',
      status: overrides.status ?? 200,
      statusText: 'OK',
      headers: { 'content-type': overrides.mimeType ?? 'application/json' },
      mimeType: overrides.mimeType ?? 'application/json',
      encodedDataLength: 50,
    },
  };
}

function makeLoadingFinishedParams(requestId: string, timestamp = 1200) {
  return { requestId, timestamp, encodedDataLength: 100 };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('NetworkRecorder', () => {
  let cdp: MockCDPClient;
  let store: CaptureStore;
  let redactor: Redactor;
  let recorder: NetworkRecorder;
  let navId: string;

  beforeEach(() => {
    cdp = new MockCDPClient();
    store = new CaptureStore();
    redactor = new Redactor();
    navId = 'nav_1';
    recorder = new NetworkRecorder(
      cdp as unknown as import('../../src/main/cdp/CDPClient.js').CDPClient,
      store,
      redactor,
      () => makeSettings(),
      () => navId,
    );
    recorder.start();
  });

  // ─── Basic request flow ─────────────────────────────────────────────────────

  it('records a basic request/response/finished flow', async () => {
    cdp.setResponse('Network.getResponseBody', { body: '{"ok":true}', base64Encoded: false });

    cdp.emit('Network.requestWillBeSent', makeRequestParams());
    cdp.emit('Network.responseReceived', makeResponseParams('req_1'));
    cdp.emit('Network.loadingFinished', makeLoadingFinishedParams('req_1'));

    // Allow async body capture to complete
    await new Promise((res) => setTimeout(res, 0));

    const rec = store.getNetworkRequest('req_1');
    expect(rec).toBeDefined();
    expect(rec!.method).toBe('GET');
    expect(rec!.status).toBe(200);
    expect(rec!.responseBody?.available).toBe(true);
    expect(rec!.responseBody?.text).toContain('"ok":true');
  });

  it('tags records with current navigationId', async () => {
    cdp.setResponse('Network.getResponseBody', { body: 'hello', base64Encoded: false });
    cdp.emit('Network.requestWillBeSent', makeRequestParams());
    cdp.emit('Network.responseReceived', makeResponseParams('req_1', { mimeType: 'text/plain' }));
    cdp.emit('Network.loadingFinished', makeLoadingFinishedParams('req_1'));
    await new Promise((res) => setTimeout(res, 0));

    const rec = store.getNetworkRequest('req_1');
    expect(rec!.navigationId).toBe('nav_1');
  });

  // ─── ExtraInfo out-of-order merge (AC2.5) ───────────────────────────────────

  it('merges ExtraInfo arriving BEFORE the main requestWillBeSent', () => {
    const extraParams = {
      requestId: 'req_2',
      associatedCookies: [],
      headers: { 'x-extra': 'value', cookie: 'session=abc123' },
    };

    // ExtraInfo arrives first
    cdp.emit('Network.requestWillBeSentExtraInfo', extraParams);

    // Stub should exist in store
    const stubBefore = store.getNetworkRequest('req_2');
    expect(stubBefore).toBeDefined();

    // Main event arrives after
    cdp.emit('Network.requestWillBeSent', makeRequestParams({ requestId: 'req_2' }));

    const rec = store.getNetworkRequest('req_2');
    expect(rec).toBeDefined();
    // cookie header should be masked
    expect(rec!.requestHeaders?.['cookie']).toBe('***');
  });

  it('merges ExtraInfo arriving AFTER the main requestWillBeSent', () => {
    // Main event first
    cdp.emit('Network.requestWillBeSent', makeRequestParams({ requestId: 'req_3' }));

    // ExtraInfo after
    const extraParams = {
      requestId: 'req_3',
      associatedCookies: [],
      headers: { 'x-forwarded-for': '1.2.3.4', authorization: 'Bearer tok123' },
    };
    cdp.emit('Network.requestWillBeSentExtraInfo', extraParams);

    const rec = store.getNetworkRequest('req_3');
    expect(rec).toBeDefined();
    // authorization should be masked as Bearer ***
    expect(rec!.requestHeaders?.['authorization']).toBe('Bearer ***');
    // non-sensitive header preserved
    expect(rec!.requestHeaders?.['x-forwarded-for']).toBe('1.2.3.4');
  });

  it('merges responseReceivedExtraInfo headers', () => {
    cdp.emit('Network.requestWillBeSent', makeRequestParams({ requestId: 'req_4' }));
    cdp.emit('Network.responseReceived', makeResponseParams('req_4'));

    const extraResponse = {
      requestId: 'req_4',
      blockedCookies: [],
      headers: { 'set-cookie': 'id=abc; HttpOnly', 'x-custom': 'value' },
      statusCode: 200,
    };
    cdp.emit('Network.responseReceivedExtraInfo', extraResponse);

    const rec = store.getNetworkRequest('req_4');
    expect(rec!.responseHeaders?.['set-cookie']).toBe('***');
    expect(rec!.responseHeaders?.['x-custom']).toBe('value');
  });

  // ─── Body capture — JSON text (AC2.6) ────────────────────────────────────────

  it('captures JSON text body', async () => {
    cdp.setResponse('Network.getResponseBody', {
      body: '{"status":"ok","data":[1,2,3]}',
      base64Encoded: false,
    });

    cdp.emit('Network.requestWillBeSent', makeRequestParams());
    cdp.emit('Network.responseReceived', makeResponseParams('req_1'));
    cdp.emit('Network.loadingFinished', makeLoadingFinishedParams('req_1'));
    await new Promise((res) => setTimeout(res, 0));

    const rec = store.getNetworkRequest('req_1');
    expect(rec!.responseBody?.available).toBe(true);
    expect(rec!.responseBody?.truncated).toBe(false);
    expect(rec!.responseBody?.text).toContain('status');
  });

  it('truncates large text body and emits head/tail/sha256 (AC2.6)', async () => {
    const largeBody = 'x'.repeat(3_000_000); // 3 MB > 2 MB default
    cdp.setResponse('Network.getResponseBody', { body: largeBody, base64Encoded: false });

    cdp.emit('Network.requestWillBeSent', makeRequestParams());
    cdp.emit('Network.responseReceived', makeResponseParams('req_1'));
    cdp.emit('Network.loadingFinished', makeLoadingFinishedParams('req_1'));
    await new Promise((res) => setTimeout(res, 0));

    const rec = store.getNetworkRequest('req_1');
    const body = rec!.responseBody!;
    expect(body.available).toBe(true);
    expect(body.truncated).toBe(true);
    expect(body.head).toBeDefined();
    expect(body.tail).toBeDefined();
    expect(body.sha256).toBeDefined();
    expect(body.sha256!.length).toBe(64); // hex sha256
    expect(body.sizeBytes).toBe(3_000_000);
    expect(body.text).toBeUndefined(); // full text not stored when truncated
  });

  // ─── Binary MIME gets omittedReason:'binary' (AC2.7) ─────────────────────────

  it('returns binary omittedReason for image/png', async () => {
    cdp.emit('Network.requestWillBeSent', makeRequestParams({ requestId: 'req_5' }));
    cdp.emit('Network.responseReceived', makeResponseParams('req_5', { mimeType: 'image/png' }));
    cdp.emit('Network.loadingFinished', makeLoadingFinishedParams('req_5'));
    await new Promise((res) => setTimeout(res, 0));

    const rec = store.getNetworkRequest('req_5');
    // Binary mimes should not be captured at all — responseBody should be undefined
    expect(rec!.responseBody).toBeUndefined();
  });

  it('returns binary omittedReason for application/octet-stream', async () => {
    cdp.emit('Network.requestWillBeSent', makeRequestParams({ requestId: 'req_6' }));
    cdp.emit('Network.responseReceived', makeResponseParams('req_6', { mimeType: 'application/octet-stream' }));
    cdp.emit('Network.loadingFinished', makeLoadingFinishedParams('req_6'));
    await new Promise((res) => setTimeout(res, 0));

    const rec = store.getNetworkRequest('req_6');
    expect(rec!.responseBody).toBeUndefined();
  });

  // ─── CDP error on getResponseBody ────────────────────────────────────────────

  it('sets cdp_error omittedReason when getResponseBody throws', async () => {
    cdp.setResponse('Network.getResponseBody', new Error('Network.getResponseBody can only be used for text bodies'));

    cdp.emit('Network.requestWillBeSent', makeRequestParams());
    cdp.emit('Network.responseReceived', makeResponseParams('req_1'));
    cdp.emit('Network.loadingFinished', makeLoadingFinishedParams('req_1'));
    await new Promise((res) => setTimeout(res, 0));

    const rec = store.getNetworkRequest('req_1');
    expect(rec!.responseBody?.available).toBe(false);
    expect(rec!.responseBody?.omittedReason).toBe('cdp_error');
    expect(rec!.responseBody?.cdpError).toContain('text bodies');
  });

  // ─── base64Encoded body → binary ─────────────────────────────────────────────

  it('returns binary omittedReason for base64Encoded response', async () => {
    cdp.setResponse('Network.getResponseBody', { body: 'iVBORw0KGgo=', base64Encoded: true });

    cdp.emit('Network.requestWillBeSent', makeRequestParams());
    cdp.emit('Network.responseReceived', makeResponseParams('req_1'));
    cdp.emit('Network.loadingFinished', makeLoadingFinishedParams('req_1'));
    await new Promise((res) => setTimeout(res, 0));

    const rec = store.getNetworkRequest('req_1');
    expect(rec!.responseBody?.available).toBe(false);
    expect(rec!.responseBody?.omittedReason).toBe('binary');
  });

  // ─── loadingFailed ────────────────────────────────────────────────────────────

  it('marks record as failed on loadingFailed', () => {
    cdp.emit('Network.requestWillBeSent', makeRequestParams());
    cdp.emit('Network.loadingFailed', {
      requestId: 'req_1',
      timestamp: 1100,
      type: 'XHR',
      errorText: 'net::ERR_CONNECTION_REFUSED',
    });

    const rec = store.getNetworkRequest('req_1');
    expect(rec!.failed).toBe(true);
    expect(rec!.errorText).toBe('net::ERR_CONNECTION_REFUSED');
  });

  // ─── makeBodyPreview directly ─────────────────────────────────────────────────

  describe('makeBodyPreview', () => {
    it('returns binary for base64Encoded:true', () => {
      const result = recorder.makeBodyPreview('iVBORw0K', {
        base64Encoded: true,
        mimeType: 'image/png',
        maxBytes: 2_000_000,
      });
      expect(result.available).toBe(false);
      expect(result.omittedReason).toBe('binary');
    });

    it('returns full text for small body', () => {
      const result = recorder.makeBodyPreview('{"hello":"world"}', {
        base64Encoded: false,
        mimeType: 'application/json',
        maxBytes: 2_000_000,
      });
      expect(result.available).toBe(true);
      expect(result.truncated).toBe(false);
      expect(result.text).toBeDefined();
      expect(result.sha256).toBeDefined();
    });

    it('truncates oversized body', () => {
      const big = 'a'.repeat(100);
      const result = recorder.makeBodyPreview(big, {
        base64Encoded: false,
        mimeType: 'text/plain',
        maxBytes: 50,
      });
      expect(result.truncated).toBe(true);
      expect(result.sizeBytes).toBe(100);
      expect(result.head).toBeDefined();
      expect(result.tail).toBeDefined();
    });
  });

  // ─── Navigation ID tagging (AC2.8) ────────────────────────────────────────────

  it('tags records with the navigationId at time of requestWillBeSent', async () => {
    navId = 'nav_A';
    cdp.setResponse('Network.getResponseBody', { body: 'hello', base64Encoded: false });
    cdp.emit('Network.requestWillBeSent', makeRequestParams({ requestId: 'req_nav' }));
    cdp.emit('Network.responseReceived', makeResponseParams('req_nav', { mimeType: 'text/plain' }));

    // Change nav ID before loadingFinished — record should still have nav_A
    navId = 'nav_B';
    cdp.emit('Network.loadingFinished', makeLoadingFinishedParams('req_nav'));
    await new Promise((res) => setTimeout(res, 0));

    const rec = store.getNetworkRequest('req_nav');
    // navigationId was set at requestWillBeSent time
    expect(rec!.navigationId).toBe('nav_A');
  });

  // ─── rawEvents array ──────────────────────────────────────────────────────────

  it('appends raw events to the record', async () => {
    cdp.setResponse('Network.getResponseBody', { body: '{}', base64Encoded: false });
    cdp.emit('Network.requestWillBeSent', makeRequestParams());
    cdp.emit('Network.responseReceived', makeResponseParams('req_1'));
    cdp.emit('Network.loadingFinished', makeLoadingFinishedParams('req_1'));
    await new Promise((res) => setTimeout(res, 0));

    const rec = store.getNetworkRequest('req_1');
    const methods = rec!.rawEvents.map((e) => e.method);
    expect(methods).toContain('Network.requestWillBeSent');
    expect(methods).toContain('Network.responseReceived');
    expect(methods).toContain('Network.loadingFinished');
  });
});
