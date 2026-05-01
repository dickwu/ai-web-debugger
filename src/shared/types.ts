/**
 * Shared data model types for the AI Web Debugger.
 * These are authoritative per spec §5 and §18.
 */

// ─── Primitive aliases ───────────────────────────────────────────────────────

export type UUID = string;

/** Stable tab identifier that is never reused. */
export type TabId = `t${number}`;

/**
 * Snapshot-scoped element reference. Format: @e<N>
 * Assigned per snapshot; stale after navigation/DOM mutation.
 */
export type ElementRef = `@e${number}`;

// ─── Capture Session ─────────────────────────────────────────────────────────

export interface CaptureSession {
  id: UUID;
  createdAt: string;
  updatedAt: string;
  currentNavigationId?: string;
  settings: CaptureSettings;
}

export interface CaptureSettings {
  /** Default: 2_000_000 (2 MB) */
  maxTextBodyBytes: number;
  /** Default: true — preserve log entries across page navigations */
  preserveLogAcrossNavigations: boolean;
  /** Default: true — attempt to fetch CDP response bodies */
  captureResponseBodies: boolean;
  /** Default: true — capture POST data from requests */
  captureRequestPostData: boolean;
  /** Default: true — redact secrets from headers/bodies */
  redactSecrets: boolean;
  /** Default: false — block localhost / RFC1918 targets */
  allowPrivateNetworkTargets: boolean;
  allowedDomains?: string[];
  blockedDomains?: string[];
}

// ─── Navigation ──────────────────────────────────────────────────────────────

export interface NavigationRecord {
  id: string;
  url: string;
  startedAt: string;
  finishedAt?: string;
  status: 'started' | 'dom-ready' | 'finished' | 'failed' | 'stopped';
  errorCode?: number;
  errorDescription?: string;
  mainFrame: boolean;
  loaderId?: string;
}

// ─── Network ─────────────────────────────────────────────────────────────────

export interface NetworkRequestRecord {
  id: string;           // CDP requestId
  navigationId?: string;
  frameId?: string;
  loaderId?: string;
  url: string;
  documentURL?: string;
  method: string;
  resourceType?: string;
  initiator?: unknown;
  requestHeaders?: Record<string, string>;
  requestPostData?: BodyPreview;
  status?: number;
  statusText?: string;
  mimeType?: string;
  responseHeaders?: Record<string, string>;
  remoteIPAddress?: string;
  remotePort?: number;
  protocol?: string;
  fromDiskCache?: boolean;
  fromServiceWorker?: boolean;
  encodedDataLength?: number;
  timing?: unknown;
  errorText?: string;
  failed?: boolean;
  startedAt: number;    // monotonic timestamp from CDP
  wallTime?: number;
  finishedAt?: number;
  durationMs?: number;
  responseBody?: BodyPreview;
  rawEvents: Array<{ method: string; params: unknown; receivedAt: string }>;
}

export interface BodyPreview {
  available: boolean;
  base64Encoded?: boolean;
  truncated?: boolean;
  sizeBytes?: number;
  sha256?: string;
  text?: string;
  head?: string;
  tail?: string;
  omittedReason?: 'binary' | 'too_large' | 'disabled' | 'cdp_error' | 'redacted';
  cdpError?: string;
}

// ─── Console ─────────────────────────────────────────────────────────────────

export interface ConsoleMessageRecord {
  id: string;
  navigationId?: string;
  type: 'log' | 'debug' | 'info' | 'warning' | 'error' | 'exception' | 'assert' | 'trace' | string;
  level: 'verbose' | 'info' | 'warning' | 'error';
  text: string;
  args?: SerializedRemoteObject[];
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
  stackTrace?: unknown;
  timestamp: number;
  executionContextId?: number;
  source: 'cdp-runtime' | 'electron-webcontents';
}

export interface SerializedRemoteObject {
  type?: string;
  subtype?: string;
  className?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  preview?: unknown;
}

// ─── Page Snapshot ───────────────────────────────────────────────────────────

export interface PageSnapshot {
  id: string;
  navigationId?: string;
  capturedAt: string;
  url: string;
  title: string;
  readyState: DocumentReadyState;
  language?: string;
  viewport: {
    width: number;
    height: number;
    deviceScaleFactor?: number;
  };
  headings: Array<{ level: number; text: string; selector?: string }>;
  links: Array<{ text: string; href: string; selector?: string }>;
  forms: FormSummary[];
  interactiveElements: InteractiveElement[];
  frames: FrameSummary[];
  scripts: ResourceSummary[];
  stylesheets: ResourceSummary[];
  meta: Record<string, string>;
  warnings: string[];
}

export interface InteractiveElement {
  id: string;
  role?: string;
  tagName?: string;
  name?: string;
  text?: string;
  value?: string;
  placeholder?: string;
  href?: string;
  type?: string;
  selector?: string;
  frameId?: string;
  disabled?: boolean;
  checked?: boolean;
  focused?: boolean;
  visible?: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
}

export interface FormSummary {
  selector?: string;
  action?: string;
  method?: string;
  fields: InteractiveElement[];
}

export interface FrameSummary {
  id?: string;
  url?: string;
  name?: string;
  securityOrigin?: string;
  parentId?: string;
}

export interface ResourceSummary {
  url?: string;
  type?: string;
  async?: boolean;
  defer?: boolean;
  integrity?: string;
}

// ─── Ref Store types (spec §18.2) ────────────────────────────────────────────

export interface SnapshotRefMap {
  snapshotId: string;
  navigationId?: string;
  tabId: string;
  frameId?: string;
  version: number;
  createdAt: string;
  invalidatedAt?: string;
  invalidationReason?: 'navigation' | 'dom_mutation' | 'spa_route' | 'dialog' | 'manual' | 'unknown';
  refs: Record<ElementRef, ElementRefRecord>;
}

export interface ElementRefRecord {
  ref: ElementRef;
  snapshotId: string;
  elementId: string;        // internal UUID
  frameId?: string;
  backendNodeId?: number;   // CDP DOM BackendNodeId when available
  objectId?: string;        // NOT persisted long-term; used only temporarily
  selector?: string;        // fallback selector
  role?: string;
  tagName?: string;
  name?: string;
  text?: string;
  valuePreview?: string;
  placeholder?: string;
  href?: string;
  type?: string;
  disabled?: boolean;
  checked?: boolean;
  visible?: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
  confidence: 'high' | 'medium' | 'low';
  source: 'accessibility' | 'dom' | 'hybrid';
}

// ─── Tab & Session models (spec §18.8) ───────────────────────────────────────

export interface BrowserTabRecord {
  tabId: TabId;
  label?: string;
  targetPageId: string;
  currentUrl?: string;
  title?: string;
  active: boolean;
  createdAt: string;
  lastUsedAt: string;
  currentSnapshotId?: string;
}

export interface BrowserSessionProfile {
  sessionId: string;
  name?: string;
  partition: string;        // Electron session partition
  persistent: boolean;
  userDataPath?: string;
  encryptedStatePath?: string;
  createdAt: string;
  lastUsedAt: string;
}

// ─── Activity Events (spec §18.11) ───────────────────────────────────────────

/** Risk levels mirroring ToolDefinition.risk */
export type ToolRisk = 'read' | 'page_action' | 'network_mutation' | 'filesystem' | 'credential' | 'unsafe_js';

export interface ActivityEvent {
  id: string;
  sessionId: string;
  tabId?: TabId;
  type: 'tool_call' | 'tool_result' | 'navigation' | 'network' | 'console' | 'approval' | 'screenshot' | 'agent_message';
  title: string;
  summary?: string;
  risk?: ToolRisk;
  category?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  status?: 'ok' | 'error' | 'denied' | 'pending';
  artifactIds?: string[];
  redactedInput?: unknown;
  redactedOutput?: unknown;
}

// ─── Content Boundary (spec §18.9) ───────────────────────────────────────────

export interface BoundaryWrapped<T> {
  data: T;
  _boundary: {
    nonce: string;
    origin: string;
    sourceType: 'snapshot' | 'dom' | 'console' | 'network_body' | 'storage' | 'eval' | 'screenshot_legend';
    capturedAt: string;
    trust: 'untrusted_page_content';
  };
}

// === Phase 3a additions (refs + wait service) ===

// ─── Wait Service (spec §18.4) ───────────────────────────────────────────────

export interface WaitForInput {
  target:
    | { kind: 'ref'; ref: ElementRef; state?: 'attached' | 'visible' | 'hidden' | 'enabled' | 'disabled' }
    | { kind: 'selector'; selector: string; state?: 'attached' | 'visible' | 'hidden' | 'enabled' | 'disabled' }
    | { kind: 'text'; text: string; exact?: boolean; state?: 'visible' | 'hidden' }
    | { kind: 'url'; glob: string }
    | { kind: 'load'; state: 'domcontentloaded' | 'load' | 'networkidle' }
    | { kind: 'function'; expression: string; readonly?: true };
  timeoutMs?: number;   // default 25_000
  pollMs?: number;      // default 100
}

export interface WaitForOutput {
  ok: boolean;
  matchedAt?: string;
  elapsedMs: number;
  finalUrl?: string;
  error?: string;
}

// ─── Find (spec §18.3) ───────────────────────────────────────────────────────

export interface FindInput {
  by: 'role' | 'text' | 'label' | 'placeholder' | 'alt' | 'title' | 'testid' | 'selector';
  value: string;
  action?: 'return' | 'click' | 'type' | 'fill' | 'focus' | 'hover' | 'check' | 'uncheck' | 'get_text';
  actionValue?: string;
  name?: string;        // role's accessible name filter
  exact?: boolean;
  nth?: number;
  visibleOnly?: boolean;
  timeoutMs?: number;
}

export interface FindOutput {
  found: boolean;
  ref?: ElementRef;
  element?: InteractiveElement;
  candidates?: InteractiveElement[];
  actionResult?: unknown;
  error?: string;
}

// ─── Enriched Snapshot (spec §18.2) ─────────────────────────────────────────

/** PageSnapshot with each interactive element optionally tagged with its ref. */
export interface EnrichedSnapshot extends PageSnapshot {
  snapshotRefMapId?: string;
  interactiveElements: Array<InteractiveElement & { ref?: ElementRef }>;
}

// ─── Annotated Screenshot (spec §18.6) ──────────────────────────────────────

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AnnotatedScreenshotResult {
  screenshotId: string;
  path: string;
  refLegend: Array<{
    ref: ElementRef;
    role?: string;
    name?: string;
    bounds?: Rect;
  }>;
}

// ─── Approval ────────────────────────────────────────────────────────────────

export type ApprovalDecision = 'approved' | 'denied' | 'pending';

// ─── Browser state (used by BrowserManager / IpcRouter) ──────────────────────

export interface BrowserState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
  lastError?: string;
}

// === Phase 3b additions (tool layer) ===

// ─── Batch tool (spec §18.5) ──────────────────────────────────────────────────

export interface BatchCommand {
  tool: string;
  args: unknown;
  label?: string;
}

export interface BatchCommandResult {
  label?: string;
  tool: string;
  result: { ok: true; value: unknown } | { ok: false; error: string; details?: unknown };
}

export interface BatchInput {
  commands: BatchCommand[];
  bail?: boolean;
  maxCommands?: number;
}

export interface BatchOutput {
  ok: boolean;
  results: BatchCommandResult[];
}

// ─── Screenshot tool (spec §18.6) ────────────────────────────────────────────

export interface ScreenshotInput {
  fullPage?: boolean;
  selector?: string;
  annotate?: boolean;
  includeRefLegend?: boolean;
  format?: 'png' | 'jpeg';
  quality?: number;
}

export interface ScreenshotOutput {
  screenshotId: string;
  path: string;
  capturedAt: string;
  width?: number;
  height?: number;
  refLegend?: AnnotatedScreenshotResult['refLegend'];
}

// ─── evaluate_readonly (spec §7.2) ────────────────────────────────────────────

export interface EvaluateReadonlyInput {
  expression: string;
  timeoutMs?: number;
}

export interface EvaluateReadonlyOutput {
  ok: boolean;
  value?: unknown;
  exception?: unknown;
}

// ─── Dialog (spec §18.10) ─────────────────────────────────────────────────────

export interface DialogPending {
  id: string;
  type: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
  message: string;
  defaultPrompt?: string;
  originatedAt: string;
}

export interface DialogStatus {
  pendingDialogs: DialogPending[];
}

// ─── Doctor report (spec §18.12) ─────────────────────────────────────────────

export interface DoctorCheck {
  name: string;
  status: 'ok' | 'warn' | 'fail';
  message?: string;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  electronVersion: string;
  chromiumVersion: string;
  nodeVersion: string;
}

// ─── AppConfig (spec §18.12) ─────────────────────────────────────────────────

export interface AppConfig {
  capture: {
    maxTextBodyBytes: number;
    preserveLogAcrossNavigations: boolean;
    captureResponseBodies: boolean;
    captureRequestPostData: boolean;
    redactSecrets: boolean;
    allowPrivateNetworkTargets: boolean;
    allowedDomains?: string[];
    blockedDomains?: string[];
  };
  security: {
    blockPrivateNetwork: boolean;
    allowedDomains?: string[];
    actionPolicy?: {
      allow?: string[];
      confirm?: string[];
      deny?: string[];
    };
  };
  browser: {
    defaultViewport: { width: number; height: number };
    userAgent?: string;
    locale?: string;
    timezone?: string;
  };
  sessions: {
    maxScreenshots: number;
    sessionDir?: string;
    retentionDays: number;
  };
  llm: {
    model: string;
    maxTokens: number;
    temperature: number;
  };
}

// ─── ToolMetadata (LLM-facing) ────────────────────────────────────────────────

export interface ToolMetadata {
  name: string;
  description: string;
  category: string;
  risk: string;
  requiresApproval: boolean;
  inputSchemaJson?: string;
}

// === Phase 4 additions (agent runner) ===

export type LLMProviderName = 'mock' | 'anthropic';

export type AgentEventType =
  | 'agent_step_started'
  | 'agent_message'
  | 'tool_call'
  | 'tool_result'
  | 'agent_error'
  | 'agent_cancelled';

export interface AgentRunRequest {
  task: string;
  providerName?: LLMProviderName;
}

export interface AgentRunStep {
  stepNumber: number;
  startedAt: string;
  finishedAt?: string;
  type: 'tool_call' | 'tool_result' | 'message' | 'error';
  toolName?: string;
  content?: string;
  status: 'ok' | 'error' | 'pending';
}

export interface AgentRunResult {
  runId: string;
  finished: boolean;
  finalContent?: string;
  evidenceRefs: string[];
  steps: number;
  error?: string;
}

// === Update checker (electron-updater) ===

/**
 * State emitted by `UpdateChecker`. Surfaced to the renderer so the bottom
 * status bar can show check progress, available versions, and downloaded
 * builds awaiting restart.
 *
 * `dev-mode` is a synthetic state used when `app.isPackaged` is false —
 * `electron-updater` does not function in dev, so we don't even invoke it.
 */
export type UpdateState =
  | { status: 'idle' }
  | { status: 'dev-mode' }
  | { status: 'checking' }
  | { status: 'available'; version: string; releaseName?: string; releaseNotes?: string }
  | { status: 'not-available'; version: string }
  | { status: 'downloading'; percent: number; bytesPerSecond: number; transferred: number; total: number }
  | { status: 'downloaded'; version: string }
  | { status: 'error'; message: string };
