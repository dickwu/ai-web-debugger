/**
 * NetworkRecorder — subscribes to CDP Network events and populates CaptureStore.
 *
 * Per spec §6.4. Key behaviors:
 *   - Out-of-order tolerant ExtraInfo merge (creates stub if main event hasn't arrived)
 *   - Body capture only after loadingFinished, text MIMEs only
 *   - Redactor applied before storing
 *   - Every record tagged with current navigationId
 */

import { createHash } from 'node:crypto';
import type { CDPClient } from '../cdp/CDPClient.js';
import type { CaptureStore } from './CaptureStore.js';
import type { Redactor } from './Redactor.js';
import { isBinaryMime, isTextMime } from './Redactor.js';
import type { CaptureSettings, NetworkRequestRecord, BodyPreview } from '@shared/types.js';
import type {
  NetworkRequestWillBeSentParams,
  NetworkRequestWillBeSentExtraInfoParams,
  NetworkResponseReceivedParams,
  NetworkResponseReceivedExtraInfoParams,
  NetworkLoadingFinishedParams,
  NetworkLoadingFailedParams,
  NetworkRequestServedFromCacheParams,
  NetworkGetResponseBodyResult,
} from '../cdp/cdpTypes.js';

// 1 KB head/tail for truncated bodies
const HEAD_TAIL_BYTES = 1024;

export class NetworkRecorder {
  // Local map for assembly — also referenced by store but kept in sync
  private readonly pendingMap = new Map<string, NetworkRequestRecord>();

  constructor(
    private readonly cdp: CDPClient,
    private readonly store: CaptureStore,
    private readonly redactor: Redactor,
    private readonly getSettings: () => CaptureSettings,
    private readonly getNavigationId: () => string | undefined,
  ) {}

  start(): void {
    this.cdp.on('Network.requestWillBeSent', (params: unknown) => {
      this.onRequestWillBeSent(params as NetworkRequestWillBeSentParams);
    });
    this.cdp.on('Network.requestWillBeSentExtraInfo', (params: unknown) => {
      this.mergeRequestExtra(params as NetworkRequestWillBeSentExtraInfoParams);
    });
    this.cdp.on('Network.responseReceived', (params: unknown) => {
      this.onResponseReceived(params as NetworkResponseReceivedParams);
    });
    this.cdp.on('Network.responseReceivedExtraInfo', (params: unknown) => {
      this.mergeResponseExtra(params as NetworkResponseReceivedExtraInfoParams);
    });
    this.cdp.on('Network.loadingFinished', (params: unknown) => {
      void this.onLoadingFinished(params as NetworkLoadingFinishedParams);
    });
    this.cdp.on('Network.loadingFailed', (params: unknown) => {
      this.onLoadingFailed(params as NetworkLoadingFailedParams);
    });
    this.cdp.on('Network.requestServedFromCache', (params: unknown) => {
      this.onRequestServedFromCache(params as NetworkRequestServedFromCacheParams);
    });
  }

  stop(): void {
    this.cdp.removeAllListeners('Network.requestWillBeSent');
    this.cdp.removeAllListeners('Network.requestWillBeSentExtraInfo');
    this.cdp.removeAllListeners('Network.responseReceived');
    this.cdp.removeAllListeners('Network.responseReceivedExtraInfo');
    this.cdp.removeAllListeners('Network.loadingFinished');
    this.cdp.removeAllListeners('Network.loadingFailed');
    this.cdp.removeAllListeners('Network.requestServedFromCache');
  }

  // ─── Event handlers ──────────────────────────────────────────────────────────

  private onRequestWillBeSent(params: NetworkRequestWillBeSentParams): void {
    const navId = this.getNavigationId();
    const existing = this.pendingMap.get(params.requestId);

    // May have a stub from ExtraInfo arriving first
    const rec: NetworkRequestRecord = {
      id: params.requestId,
      navigationId: navId,
      frameId: params.frameId,
      loaderId: params.loaderId,
      url: this.redactor.redactUrl(params.request.url),
      documentURL: params.documentURL,
      method: params.request.method,
      resourceType: params.type,
      initiator: params.initiator,
      requestHeaders: this.redactor.redactHeaders(params.request.headers),
      startedAt: params.timestamp,
      wallTime: params.wallTime,
      rawEvents: existing?.rawEvents ?? [],
      // Preserve ExtraInfo headers that arrived before main event
      ...(existing?.requestHeaders && !params.request.headers
        ? { requestHeaders: existing.requestHeaders }
        : {}),
    };

    // Merge any pre-arrived ExtraInfo headers
    if (existing) {
      if (existing.requestHeaders && Object.keys(existing.requestHeaders).length > 0) {
        rec.requestHeaders = { ...rec.requestHeaders, ...existing.requestHeaders };
      }
    }

    rec.rawEvents.push({
      method: 'Network.requestWillBeSent',
      params,
      receivedAt: new Date().toISOString(),
    });

    this.pendingMap.set(params.requestId, rec);
    this.store.upsertNetworkRequest(rec);
  }

  private mergeRequestExtra(params: NetworkRequestWillBeSentExtraInfoParams): void {
    let rec = this.pendingMap.get(params.requestId);

    if (!rec) {
      // ExtraInfo arrived before main event — create a stub
      rec = this.makeStub(params.requestId);
      this.pendingMap.set(params.requestId, rec);
    }

    // Merge extra headers
    const extraHeaders = this.redactor.redactHeaders(params.headers);
    rec.requestHeaders = { ...(rec.requestHeaders ?? {}), ...extraHeaders };

    rec.rawEvents.push({
      method: 'Network.requestWillBeSentExtraInfo',
      params,
      receivedAt: new Date().toISOString(),
    });

    this.store.upsertNetworkRequest(rec);
  }

  private onResponseReceived(params: NetworkResponseReceivedParams): void {
    let rec = this.pendingMap.get(params.requestId);
    if (!rec) {
      rec = this.makeStub(params.requestId);
      this.pendingMap.set(params.requestId, rec);
    }

    rec.status = params.response.status;
    rec.statusText = params.response.statusText;
    rec.mimeType = params.response.mimeType;
    rec.responseHeaders = this.redactor.redactHeaders(params.response.headers);
    rec.remoteIPAddress = params.response.remoteIPAddress;
    rec.remotePort = params.response.remotePort;
    rec.protocol = params.response.protocol;
    rec.fromDiskCache = params.response.fromDiskCache;
    rec.fromServiceWorker = params.response.fromServiceWorker;
    rec.timing = params.response.timing;
    rec.resourceType = params.type || rec.resourceType;

    rec.rawEvents.push({
      method: 'Network.responseReceived',
      params,
      receivedAt: new Date().toISOString(),
    });

    this.store.upsertNetworkRequest(rec);
  }

  private mergeResponseExtra(params: NetworkResponseReceivedExtraInfoParams): void {
    let rec = this.pendingMap.get(params.requestId);
    if (!rec) {
      rec = this.makeStub(params.requestId);
      this.pendingMap.set(params.requestId, rec);
    }

    // Merge extra response headers (these have cookies visible)
    const extraHeaders = this.redactor.redactHeaders(params.headers);
    rec.responseHeaders = { ...(rec.responseHeaders ?? {}), ...extraHeaders };

    // ExtraInfo may carry a more accurate status code
    if (params.statusCode && params.statusCode !== 0) {
      rec.status = params.statusCode;
    }

    rec.rawEvents.push({
      method: 'Network.responseReceivedExtraInfo',
      params,
      receivedAt: new Date().toISOString(),
    });

    this.store.upsertNetworkRequest(rec);
  }

  private async onLoadingFinished(params: NetworkLoadingFinishedParams): Promise<void> {
    let rec = this.pendingMap.get(params.requestId);
    if (!rec) {
      rec = this.makeStub(params.requestId);
      this.pendingMap.set(params.requestId, rec);
    }

    rec.finishedAt = params.timestamp;
    rec.encodedDataLength = params.encodedDataLength;
    if (rec.startedAt) {
      rec.durationMs = Math.round((params.timestamp - rec.startedAt) * 1000);
    }

    rec.rawEvents.push({
      method: 'Network.loadingFinished',
      params,
      receivedAt: new Date().toISOString(),
    });

    const settings = this.getSettings();
    if (this.shouldCaptureBody(rec, settings)) {
      rec.responseBody = await this.captureResponseBody(params.requestId, rec.mimeType, settings);
    }

    // Optionally capture request post data
    if (settings.captureRequestPostData && rec.method !== 'GET' && rec.method !== 'HEAD') {
      rec.requestPostData = await this.captureRequestPostData(params.requestId, settings);
    }

    this.store.upsertNetworkRequest(rec);
    // Clean up from pending map after body has been captured
    this.pendingMap.delete(params.requestId);
  }

  private onLoadingFailed(params: NetworkLoadingFailedParams): void {
    let rec = this.pendingMap.get(params.requestId);
    if (!rec) {
      rec = this.makeStub(params.requestId);
      this.pendingMap.set(params.requestId, rec);
    }

    rec.failed = true;
    rec.errorText = params.errorText;
    rec.finishedAt = params.timestamp;
    if (rec.startedAt) {
      rec.durationMs = Math.round((params.timestamp - rec.startedAt) * 1000);
    }

    rec.rawEvents.push({
      method: 'Network.loadingFailed',
      params,
      receivedAt: new Date().toISOString(),
    });

    this.store.upsertNetworkRequest(rec);
    this.pendingMap.delete(params.requestId);
  }

  private onRequestServedFromCache(params: NetworkRequestServedFromCacheParams): void {
    let rec = this.pendingMap.get(params.requestId);
    if (!rec) return;

    rec.fromDiskCache = true;
    rec.rawEvents.push({
      method: 'Network.requestServedFromCache',
      params,
      receivedAt: new Date().toISOString(),
    });

    this.store.upsertNetworkRequest(rec);
  }

  // ─── Body capture ─────────────────────────────────────────────────────────────

  private shouldCaptureBody(rec: NetworkRequestRecord, settings: CaptureSettings): boolean {
    if (!settings.captureResponseBodies) return false;
    if (rec.failed) return false;
    if (!rec.mimeType) return false;
    if (isBinaryMime(rec.mimeType)) return false;
    if (!isTextMime(rec.mimeType)) return false;
    return true;
  }

  private async captureResponseBody(
    requestId: string,
    mimeType: string | undefined,
    settings: CaptureSettings,
  ): Promise<BodyPreview> {
    try {
      const result = await this.cdp.send<NetworkGetResponseBodyResult>(
        'Network.getResponseBody',
        { requestId },
      );
      return this.makeBodyPreview(result.body, {
        base64Encoded: result.base64Encoded,
        mimeType,
        maxBytes: settings.maxTextBodyBytes,
      });
    } catch (err) {
      return {
        available: false,
        omittedReason: 'cdp_error',
        cdpError: String(err),
      };
    }
  }

  private async captureRequestPostData(
    requestId: string,
    settings: CaptureSettings,
  ): Promise<BodyPreview | undefined> {
    try {
      const result = await this.cdp.send<{ postData: string }>(
        'Network.getRequestPostData',
        { requestId },
      );
      if (!result.postData) return undefined;
      return this.makeBodyPreview(result.postData, {
        base64Encoded: false,
        mimeType: 'application/x-www-form-urlencoded',
        maxBytes: settings.maxTextBodyBytes,
      });
    } catch {
      return undefined;
    }
  }

  makeBodyPreview(
    body: string,
    opts: {
      base64Encoded: boolean;
      mimeType: string | undefined;
      maxBytes: number;
    },
  ): BodyPreview {
    if (opts.base64Encoded) {
      // Binary body returned as base64 — don't store
      return { available: false, omittedReason: 'binary' };
    }

    const sizeBytes = Buffer.byteLength(body, 'utf8');
    const sha256 = createHash('sha256').update(body).digest('hex');

    // Apply redaction before storing
    const redactedBody = this.redactor.redactBodyText(body, opts.mimeType);

    if (sizeBytes <= opts.maxBytes) {
      return {
        available: true,
        truncated: false,
        sizeBytes,
        sha256,
        text: redactedBody,
      };
    }

    // Truncated: store head + tail
    const head = redactedBody.slice(0, HEAD_TAIL_BYTES);
    const tail = redactedBody.slice(-HEAD_TAIL_BYTES);

    return {
      available: true,
      truncated: true,
      sizeBytes,
      sha256,
      head,
      tail,
    };
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────────

  private makeStub(requestId: string): NetworkRequestRecord {
    return {
      id: requestId,
      navigationId: this.getNavigationId(),
      url: '',
      method: 'GET',
      startedAt: Date.now() / 1000,
      rawEvents: [],
    };
  }

  getPendingCount(): number {
    return this.pendingMap.size;
  }
}
