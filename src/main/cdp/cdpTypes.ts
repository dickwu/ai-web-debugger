/**
 * Minimal local CDP type definitions used by Phase 2.
 * Do NOT import devtools-protocol — keep these local and small.
 *
 * Spec §6.3 — only the events/results we actually use.
 */

// ─── Common CDP primitives ────────────────────────────────────────────────────

export type Timestamp = number; // Monotonic timestamp in seconds
export type RequestId = string;
export type LoaderId = string;
export type FrameId = string;
export type SessionId = string;
export type ExecutionContextId = number;

// ─── Network domain types ─────────────────────────────────────────────────────

export interface CdpHeaders {
  [name: string]: string;
}

export interface CdpRequest {
  url: string;
  method: string;
  headers: CdpHeaders;
  postData?: string;
  hasPostData?: boolean;
  initialPriority?: string;
  referrerPolicy?: string;
}

export interface CdpResponse {
  url: string;
  status: number;
  statusText: string;
  headers: CdpHeaders;
  mimeType: string;
  remoteIPAddress?: string;
  remotePort?: number;
  fromDiskCache?: boolean;
  fromServiceWorker?: boolean;
  encodedDataLength?: number;
  protocol?: string;
  timing?: CdpResourceTiming;
}

export interface CdpResourceTiming {
  requestTime: number;
  proxyStart: number;
  proxyEnd: number;
  dnsStart: number;
  dnsEnd: number;
  connectStart: number;
  connectEnd: number;
  sslStart: number;
  sslEnd: number;
  sendStart: number;
  sendEnd: number;
  pushStart: number;
  pushEnd: number;
  receiveHeadersEnd: number;
}

export interface CdpInitiator {
  type: 'parser' | 'script' | 'preload' | 'SignedExchange' | 'preflight' | 'other';
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
  requestId?: string;
}

// Network.requestWillBeSent
export interface NetworkRequestWillBeSentParams {
  requestId: RequestId;
  loaderId: LoaderId;
  documentURL: string;
  request: CdpRequest;
  timestamp: Timestamp;
  wallTime: number;
  initiator: CdpInitiator;
  redirectHasExtraInfo?: boolean;
  redirectResponse?: CdpResponse;
  type?: string;
  frameId?: FrameId;
  hasUserGesture?: boolean;
}

// Network.requestWillBeSentExtraInfo
export interface NetworkRequestWillBeSentExtraInfoParams {
  requestId: RequestId;
  associatedCookies: unknown[];
  headers: CdpHeaders;
  clientSecurityState?: unknown;
  siteHasCookieInOtherPartition?: boolean;
}

// Network.responseReceived
export interface NetworkResponseReceivedParams {
  requestId: RequestId;
  loaderId: LoaderId;
  timestamp: Timestamp;
  type: string;
  response: CdpResponse;
  hasExtraInfo?: boolean;
  frameId?: FrameId;
}

// Network.responseReceivedExtraInfo
export interface NetworkResponseReceivedExtraInfoParams {
  requestId: RequestId;
  blockedCookies: unknown[];
  headers: CdpHeaders;
  resourceIPAddressSpace?: string;
  statusCode: number;
  headersText?: string;
  cookiePartitionKey?: unknown;
  cookiePartitionKeyOpaque?: boolean;
  exemptedCookies?: unknown[];
}

// Network.loadingFinished
export interface NetworkLoadingFinishedParams {
  requestId: RequestId;
  timestamp: Timestamp;
  encodedDataLength: number;
  shouldReportCorbBlockingStatus?: boolean;
}

// Network.loadingFailed
export interface NetworkLoadingFailedParams {
  requestId: RequestId;
  timestamp: Timestamp;
  type: string;
  errorText: string;
  canceled?: boolean;
  blockedReason?: string;
  corsErrorStatus?: unknown;
}

// Network.requestServedFromCache
export interface NetworkRequestServedFromCacheParams {
  requestId: RequestId;
}

// Network.getResponseBody result
export interface NetworkGetResponseBodyResult {
  body: string;
  base64Encoded: boolean;
}

// Network.getRequestPostData result
export interface NetworkGetRequestPostDataResult {
  postData: string;
}

// Network.getCookies result
export interface NetworkGetCookiesResult {
  cookies: CdpCookie[];
}

export interface CdpCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  size: number;
  httpOnly: boolean;
  secure: boolean;
  session: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
}

// ─── Runtime domain types ─────────────────────────────────────────────────────

export interface CdpRemoteObject {
  type: string;
  subtype?: string;
  className?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  objectId?: string;
  preview?: CdpObjectPreview;
}

export interface CdpObjectPreview {
  type: string;
  subtype?: string;
  description?: string;
  overflow?: boolean;
  properties?: CdpPropertyPreview[];
  entries?: CdpEntryPreview[];
}

export interface CdpPropertyPreview {
  name: string;
  type: string;
  value?: string;
  valuePreview?: CdpObjectPreview;
  subtype?: string;
}

export interface CdpEntryPreview {
  key?: CdpObjectPreview;
  value: CdpObjectPreview;
}

export interface CdpCallFrame {
  functionName: string;
  scriptId: string;
  url: string;
  lineNumber: number;
  columnNumber: number;
}

export interface CdpStackTrace {
  description?: string;
  callFrames: CdpCallFrame[];
  parent?: CdpStackTrace;
}

export interface CdpExceptionDetails {
  exceptionId: number;
  text: string;
  lineNumber: number;
  columnNumber: number;
  scriptId?: string;
  url?: string;
  stackTrace?: CdpStackTrace;
  exception?: CdpRemoteObject;
  executionContextId?: ExecutionContextId;
}

// Runtime.consoleAPICalled
export interface RuntimeConsoleAPICalledParams {
  type: 'log' | 'debug' | 'info' | 'error' | 'warning' | 'dir' | 'dirxml' | 'table' | 'trace' | 'clear' | 'startGroup' | 'startGroupCollapsed' | 'endGroup' | 'assert' | 'profile' | 'profileEnd' | 'count' | 'timeEnd' | 'timeStamp';
  args: CdpRemoteObject[];
  executionContextId: ExecutionContextId;
  timestamp: Timestamp;
  stackTrace?: CdpStackTrace;
  context?: string;
}

// Runtime.exceptionThrown
export interface RuntimeExceptionThrownParams {
  timestamp: Timestamp;
  exceptionDetails: CdpExceptionDetails;
}

// Runtime.executionContextCreated
export interface CdpExecutionContextDescription {
  id: ExecutionContextId;
  origin: string;
  name: string;
  uniqueId: string;
  auxData?: Record<string, unknown>;
}

export interface RuntimeExecutionContextCreatedParams {
  context: CdpExecutionContextDescription;
}

// Runtime.evaluate result
export interface RuntimeEvaluateResult {
  result: CdpRemoteObject;
  exceptionDetails?: CdpExceptionDetails;
}

// ─── Page domain types ────────────────────────────────────────────────────────

// Page.captureScreenshot result
export interface PageCaptureScreenshotResult {
  data: string; // base64 PNG
}

// ─── Target domain types ─────────────────────────────────────────────────────

// Target.attachedToTarget
export interface TargetAttachedToTargetParams {
  sessionId: SessionId;
  targetInfo: {
    targetId: string;
    type: string;
    title: string;
    url: string;
    attached: boolean;
    browserContextId?: string;
    subtype?: string;
  };
  waitingForDebugger: boolean;
}

// Target.detachedFromTarget
export interface TargetDetachedFromTargetParams {
  sessionId: SessionId;
  targetId?: string;
}
