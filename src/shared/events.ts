/**
 * IPC channel constants and request/response type shapes.
 * All channels must be listed here; preload validates against this list.
 *
 * Spec §10.2 — IPC whitelist.
 */

import type {
  BrowserState,
  NavigationRecord,
  NetworkRequestRecord,
  BodyPreview,
  ConsoleMessageRecord,
  PageSnapshot,
  ActivityEvent,
  CaptureSettings,
  AgentRunResult,
  UpdateState,
} from './types.js';

// ─── Channel name constants ───────────────────────────────────────────────────

export const BROWSER_CHANNELS = Object.freeze({
  navigate: 'browser:navigate',
  reload: 'browser:reload',
  back: 'browser:back',
  forward: 'browser:forward',
  stop: 'browser:stop',
  /** Main → Renderer push: current browser state */
  state: 'browser:state',
  requestDevtools: 'browser:request-devtools',
} as const);

export const NETWORK_CHANNELS = Object.freeze({
  list: 'network:list',
  get: 'network:get',
  getBody: 'network:get-body',
  /** Main → Renderer push: new/updated network record */
  event: 'network:event',
} as const);

export const CONSOLE_CHANNELS = Object.freeze({
  list: 'console:list',
  /** Main → Renderer push: new console message */
  event: 'console:event',
} as const);

export const PAGE_CHANNELS = Object.freeze({
  snapshot: 'page:snapshot',
  screenshot: 'page:screenshot',
  /** Main → Renderer push: snapshot updated */
  snapshotEvent: 'snapshot:event',
} as const);

export const TOOLS_CHANNELS = Object.freeze({
  list: 'tools:list',
  run: 'tools:run',
  /** Main → Renderer push: tool activity event */
  event: 'tools:event',
  approvalRequest: 'tools:approval-request',
  approvalResponse: 'tools:approval-response',
} as const);

export const AGENT_CHANNELS = Object.freeze({
  run: 'agent:run',
  cancel: 'agent:cancel',
  /** Main → Renderer push: agent activity event */
  event: 'agent:event',
} as const);

export const CONFIG_CHANNELS = Object.freeze({
  get: 'config:get',
  set: 'config:set',
} as const);

export const UPDATES_CHANNELS = Object.freeze({
  get: 'updates:get',
  check: 'updates:check',
  install: 'updates:install',
  /** Main → Renderer push: update state changed */
  event: 'updates:event',
} as const);

export const APP_CHANNELS = Object.freeze({
  getVersion: 'app:get-version',
} as const);

/** Flat union of all valid IPC channel strings. */
export type IpcChannel =
  | (typeof BROWSER_CHANNELS)[keyof typeof BROWSER_CHANNELS]
  | (typeof NETWORK_CHANNELS)[keyof typeof NETWORK_CHANNELS]
  | (typeof CONSOLE_CHANNELS)[keyof typeof CONSOLE_CHANNELS]
  | (typeof PAGE_CHANNELS)[keyof typeof PAGE_CHANNELS]
  | (typeof TOOLS_CHANNELS)[keyof typeof TOOLS_CHANNELS]
  | (typeof AGENT_CHANNELS)[keyof typeof AGENT_CHANNELS]
  | (typeof CONFIG_CHANNELS)[keyof typeof CONFIG_CHANNELS]
  | (typeof UPDATES_CHANNELS)[keyof typeof UPDATES_CHANNELS]
  | (typeof APP_CHANNELS)[keyof typeof APP_CHANNELS];

/** All valid invoke channels (request → response). Excludes push-only channels. */
export const ALLOWED_INVOKE_CHANNELS: ReadonlySet<string> = new Set<IpcChannel>([
  BROWSER_CHANNELS.navigate,
  BROWSER_CHANNELS.reload,
  BROWSER_CHANNELS.back,
  BROWSER_CHANNELS.forward,
  BROWSER_CHANNELS.stop,
  BROWSER_CHANNELS.requestDevtools,
  NETWORK_CHANNELS.list,
  NETWORK_CHANNELS.get,
  NETWORK_CHANNELS.getBody,
  CONSOLE_CHANNELS.list,
  PAGE_CHANNELS.snapshot,
  PAGE_CHANNELS.screenshot,
  TOOLS_CHANNELS.list,
  TOOLS_CHANNELS.run,
  TOOLS_CHANNELS.approvalResponse,
  AGENT_CHANNELS.run,
  AGENT_CHANNELS.cancel,
  CONFIG_CHANNELS.get,
  CONFIG_CHANNELS.set,
  UPDATES_CHANNELS.get,
  UPDATES_CHANNELS.check,
  UPDATES_CHANNELS.install,
  APP_CHANNELS.getVersion,
]);

/** Push-only channels the renderer can subscribe to via ipcRenderer.on */
export const ALLOWED_LISTEN_CHANNELS: ReadonlySet<string> = new Set<IpcChannel>([
  BROWSER_CHANNELS.state,
  NETWORK_CHANNELS.event,
  CONSOLE_CHANNELS.event,
  PAGE_CHANNELS.snapshotEvent,
  TOOLS_CHANNELS.event,
  TOOLS_CHANNELS.approvalRequest,
  AGENT_CHANNELS.event,
  UPDATES_CHANNELS.event,
]);

// ─── IPC Request / Response types ────────────────────────────────────────────

/** Generic discriminated union returned from every IPC invoke handler. */
export type IpcResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

// browser:navigate
export interface BrowserNavigateRequest { url: string }
export type BrowserNavigateResponse = IpcResult<{ navigationRecord: NavigationRecord }>;

// browser:reload
export interface BrowserReloadRequest { ignoreCache?: boolean }
export type BrowserReloadResponse = IpcResult<void>;

// browser:back / browser:forward
export type BrowserBackResponse = IpcResult<{ navigated: boolean }>;
export type BrowserForwardResponse = IpcResult<{ navigated: boolean }>;

// browser:stop
export type BrowserStopResponse = IpcResult<void>;

// browser:state (push — renderer receives this)
export type BrowserStatePush = BrowserState;

// network:list
export interface NetworkListRequest {
  navigationId?: string;
  urlIncludes?: string;
  method?: string;
  statusMin?: number;
  statusMax?: number;
  resourceType?: string;
  failedOnly?: boolean;
  limit?: number;
}
export type NetworkListResponse = IpcResult<{ requests: NetworkRequestRecord[] }>;

// network:get
export interface NetworkGetRequest { requestId: string }
export type NetworkGetResponse = IpcResult<NetworkRequestRecord>;

// network:get-body
export interface NetworkGetBodyRequest { requestId: string; maxBytes?: number }
export type NetworkGetBodyResponse = IpcResult<BodyPreview>;

// console:list
export interface ConsoleListRequest {
  navigationId?: string;
  level?: 'verbose' | 'info' | 'warning' | 'error';
  textIncludes?: string;
  limit?: number;
}
export type ConsoleListResponse = IpcResult<{ messages: ConsoleMessageRecord[] }>;

// page:snapshot
export interface PageSnapshotRequest {
  includeAccessibility?: boolean;
  includeDomSummary?: boolean;
  maxElements?: number;
}
export type PageSnapshotResponse = IpcResult<PageSnapshot>;

// page:screenshot
export interface PageScreenshotRequest {
  fullPage?: boolean;
  selector?: string;
  annotate?: boolean;
  includeRefLegend?: boolean;
  format?: 'png' | 'jpeg';
  quality?: number;
}
export interface ScreenshotResult {
  screenshotId: string;
  path: string;
  width?: number;
  height?: number;
  capturedAt: string;
}
export type PageScreenshotResponse = IpcResult<ScreenshotResult>;

// tools:list
export interface ToolSummary {
  name: string;
  description: string;
  risk: string;
  requiresApproval: boolean;
  category?: string;
}
export type ToolsListResponse = IpcResult<{ tools: ToolSummary[] }>;

// tools:run
export interface ToolsRunRequest { name: string; args: unknown }
export type ToolsRunResponse = IpcResult<unknown>;

// tools:approval-request (push to renderer)
export interface ApprovalRequest {
  requestId: string;
  toolName: string;
  risk: string;
  inputSummary: string;
}

// tools:approval-response (renderer → main)
export interface ApprovalResponseRequest {
  requestId: string;
  decision: 'approved' | 'denied';
}
export type ApprovalResponseResponse = IpcResult<void>;

// agent:run
export interface AgentRunRequest { task: string; providerName?: string }
export type AgentRunResponse = IpcResult<AgentRunResult>;

// agent:cancel
export interface AgentCancelRequest { runId: string }
export type AgentCancelResponse = IpcResult<void>;

// agent:event (push to renderer)
export type AgentEventPush = ActivityEvent;

// config:get
export type ConfigGetResponse = IpcResult<CaptureSettings>;

// config:set
export interface ConfigSetRequest { settings: Partial<CaptureSettings> }
export type ConfigSetResponse = IpcResult<CaptureSettings>;

// updates:get / updates:check
export type UpdatesGetResponse = IpcResult<UpdateState>;
export type UpdatesCheckResponse = IpcResult<UpdateState>;
export type UpdatesInstallResponse = IpcResult<void>;
// updates:event (push to renderer)
export type UpdatesEventPush = UpdateState;

// app:get-version
export type AppGetVersionResponse = IpcResult<string>;
