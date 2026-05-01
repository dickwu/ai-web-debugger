/**
 * UI Preload script — exposes a typed, whitelisted API to the React renderer
 * via contextBridge.
 *
 * Spec §10.2:
 *   - NEVER expose raw ipcRenderer.
 *   - NEVER expose filesystem, shell, process, or env.
 *   - Validate channel names against an allowlist before every call.
 *   - All subscriptions return an unsubscribe() function.
 *
 * The exposed shape is window.debuggerApp.
 */

import { contextBridge, ipcRenderer } from 'electron';
import {
  BROWSER_CHANNELS,
  NETWORK_CHANNELS,
  CONSOLE_CHANNELS,
  PAGE_CHANNELS,
  TOOLS_CHANNELS,
  AGENT_CHANNELS,
  CONFIG_CHANNELS,
  UPDATES_CHANNELS,
  APP_CHANNELS,
  ALLOWED_INVOKE_CHANNELS,
  ALLOWED_LISTEN_CHANNELS,
  type BrowserNavigateResponse,
  type BrowserReloadResponse,
  type BrowserBackResponse,
  type BrowserForwardResponse,
  type BrowserStopResponse,
  type BrowserStatePush,
  type NetworkListRequest,
  type NetworkListResponse,
  type NetworkGetRequest,
  type NetworkGetResponse,
  type NetworkGetBodyRequest,
  type NetworkGetBodyResponse,
  type ConsoleListRequest,
  type ConsoleListResponse,
  type PageSnapshotRequest,
  type PageSnapshotResponse,
  type PageScreenshotRequest,
  type PageScreenshotResponse,
  type ToolsListResponse,
  type ToolsRunRequest,
  type ToolsRunResponse,
  type ApprovalRequest,
  type ApprovalResponseRequest,
  type ApprovalResponseResponse,
  type AgentRunRequest,
  type AgentRunResponse,
  type AgentCancelRequest,
  type AgentCancelResponse,
  type AgentEventPush,
  type ConfigGetResponse,
  type ConfigSetRequest,
  type ConfigSetResponse,
  type UpdatesGetResponse,
  type UpdatesCheckResponse,
  type UpdatesInstallResponse,
  type AppGetVersionResponse,
} from '@shared/events.js';
import type { NetworkRequestRecord, ActivityEvent, UpdateState } from '@shared/types.js';

// ─── Safe wrappers ────────────────────────────────────────────────────────────

function safeInvoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  if (!ALLOWED_INVOKE_CHANNELS.has(channel)) {
    return Promise.reject(new Error(`IPC channel not allowed: ${channel}`));
  }
  return ipcRenderer.invoke(channel, ...args) as Promise<T>;
}

type ListenerFn = (...args: unknown[]) => void;

function safeOn(channel: string, listener: ListenerFn): () => void {
  if (!ALLOWED_LISTEN_CHANNELS.has(channel)) {
    throw new Error(`IPC listen channel not allowed: ${channel}`);
  }
  const wrapped = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => {
    listener(...args);
  };
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.off(channel, wrapped);
  };
}

// ─── Exposed API ──────────────────────────────────────────────────────────────

const debuggerApp = {
  // ── browser ────────────────────────────────────────────────────────────────
  browser: {
    navigate: (url: string): Promise<BrowserNavigateResponse> =>
      safeInvoke<BrowserNavigateResponse>(BROWSER_CHANNELS.navigate, url),

    reload: (ignoreCache?: boolean): Promise<BrowserReloadResponse> =>
      safeInvoke<BrowserReloadResponse>(BROWSER_CHANNELS.reload, ignoreCache ?? false),

    back: (): Promise<BrowserBackResponse> =>
      safeInvoke<BrowserBackResponse>(BROWSER_CHANNELS.back),

    forward: (): Promise<BrowserForwardResponse> =>
      safeInvoke<BrowserForwardResponse>(BROWSER_CHANNELS.forward),

    stop: (): Promise<BrowserStopResponse> =>
      safeInvoke<BrowserStopResponse>(BROWSER_CHANNELS.stop),

    requestDevtools: (): Promise<void> =>
      safeInvoke<void>(BROWSER_CHANNELS.requestDevtools),

    /** Subscribe to browser state push events. Returns unsubscribe fn. */
    onState: (listener: (state: BrowserStatePush) => void): (() => void) =>
      safeOn(BROWSER_CHANNELS.state, listener as ListenerFn),
  },

  // ── network ────────────────────────────────────────────────────────────────
  network: {
    list: (request: NetworkListRequest): Promise<NetworkListResponse> =>
      safeInvoke<NetworkListResponse>(NETWORK_CHANNELS.list, request),

    get: (request: NetworkGetRequest): Promise<NetworkGetResponse> =>
      safeInvoke<NetworkGetResponse>(NETWORK_CHANNELS.get, request),

    getBody: (request: NetworkGetBodyRequest): Promise<NetworkGetBodyResponse> =>
      safeInvoke<NetworkGetBodyResponse>(NETWORK_CHANNELS.getBody, request),

    /** Subscribe to network event pushes. Returns unsubscribe fn. */
    onEvent: (listener: (record: NetworkRequestRecord) => void): (() => void) =>
      safeOn(NETWORK_CHANNELS.event, listener as ListenerFn),
  },

  // ── console ────────────────────────────────────────────────────────────────
  console: {
    list: (request: ConsoleListRequest): Promise<ConsoleListResponse> =>
      safeInvoke<ConsoleListResponse>(CONSOLE_CHANNELS.list, request),

    /** Subscribe to console message pushes. Returns unsubscribe fn. */
    onEvent: (listener: (msg: unknown) => void): (() => void) =>
      safeOn(CONSOLE_CHANNELS.event, listener as ListenerFn),
  },

  // ── page ───────────────────────────────────────────────────────────────────
  page: {
    snapshot: (request?: PageSnapshotRequest): Promise<PageSnapshotResponse> =>
      safeInvoke<PageSnapshotResponse>(PAGE_CHANNELS.snapshot, request ?? {}),

    screenshot: (request?: PageScreenshotRequest): Promise<PageScreenshotResponse> =>
      safeInvoke<PageScreenshotResponse>(PAGE_CHANNELS.screenshot, request ?? {}),

    /** Subscribe to snapshot update pushes. Returns unsubscribe fn. */
    onSnapshotEvent: (listener: (snapshot: unknown) => void): (() => void) =>
      safeOn(PAGE_CHANNELS.snapshotEvent, listener as ListenerFn),
  },

  // ── tools ──────────────────────────────────────────────────────────────────
  tools: {
    list: (): Promise<ToolsListResponse> =>
      safeInvoke<ToolsListResponse>(TOOLS_CHANNELS.list),

    run: (request: ToolsRunRequest): Promise<ToolsRunResponse> =>
      safeInvoke<ToolsRunResponse>(TOOLS_CHANNELS.run, request),

    respondToApproval: (request: ApprovalResponseRequest): Promise<ApprovalResponseResponse> =>
      safeInvoke<ApprovalResponseResponse>(TOOLS_CHANNELS.approvalResponse, request),

    /** Subscribe to tool activity event pushes. Returns unsubscribe fn. */
    onEvent: (listener: (event: ActivityEvent) => void): (() => void) =>
      safeOn(TOOLS_CHANNELS.event, listener as ListenerFn),

    /** Subscribe to approval request pushes. Returns unsubscribe fn. */
    onApprovalRequest: (listener: (request: ApprovalRequest) => void): (() => void) =>
      safeOn(TOOLS_CHANNELS.approvalRequest, listener as ListenerFn),
  },

  // ── agent ──────────────────────────────────────────────────────────────────
  agent: {
    run: (request: AgentRunRequest): Promise<AgentRunResponse> =>
      safeInvoke<AgentRunResponse>(AGENT_CHANNELS.run, request),

    cancel: (request: AgentCancelRequest): Promise<AgentCancelResponse> =>
      safeInvoke<AgentCancelResponse>(AGENT_CHANNELS.cancel, request),

    /** Subscribe to agent activity event pushes. Returns unsubscribe fn. */
    onEvent: (listener: (event: AgentEventPush) => void): (() => void) =>
      safeOn(AGENT_CHANNELS.event, listener as ListenerFn),
  },

  // ── config ─────────────────────────────────────────────────────────────────
  config: {
    get: (): Promise<ConfigGetResponse> =>
      safeInvoke<ConfigGetResponse>(CONFIG_CHANNELS.get),

    set: (request: ConfigSetRequest): Promise<ConfigSetResponse> =>
      safeInvoke<ConfigSetResponse>(CONFIG_CHANNELS.set, request),
  },

  // ── updates ────────────────────────────────────────────────────────────────
  updates: {
    get: (): Promise<UpdatesGetResponse> =>
      safeInvoke<UpdatesGetResponse>(UPDATES_CHANNELS.get),

    check: (): Promise<UpdatesCheckResponse> =>
      safeInvoke<UpdatesCheckResponse>(UPDATES_CHANNELS.check),

    install: (): Promise<UpdatesInstallResponse> =>
      safeInvoke<UpdatesInstallResponse>(UPDATES_CHANNELS.install),

    /** Subscribe to update state push events. Returns unsubscribe fn. */
    onEvent: (cb: (state: UpdateState) => void): (() => void) =>
      safeOn(UPDATES_CHANNELS.event, cb as ListenerFn),
  },

  // ── app ────────────────────────────────────────────────────────────────────
  app: {
    getVersion: (): Promise<AppGetVersionResponse> =>
      safeInvoke<AppGetVersionResponse>(APP_CHANNELS.getVersion),
  },
} as const;

// Expose to renderer's window object.
contextBridge.exposeInMainWorld('debuggerApp', debuggerApp);

// Type export for the renderer (imported in renderer/env.d.ts or directly).
export type DebuggerAppApi = typeof debuggerApp;
