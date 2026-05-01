/**
 * IpcRouter — registers typed IPC handlers for every channel in events.ts.
 *
 * Phase 1: browser channels are live; everything else returns
 *   { ok: false, error: 'not_implemented_phase_1' }
 * so the renderer can call without crashing.
 *
 * Spec §10.2 — IPC whitelist; all handlers wrap work in try/catch and return
 * the IpcResult<T> discriminated union.
 */

import { app, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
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
  type IpcResult,
  type BrowserNavigateResponse,
  type BrowserReloadResponse,
  type BrowserBackResponse,
  type BrowserForwardResponse,
  type BrowserStopResponse,
  type NetworkListRequest,
  type NetworkListResponse,
  type NetworkGetRequest,
  type NetworkGetResponse,
  type NetworkGetBodyRequest,
  type NetworkGetBodyResponse,
  type ConsoleListRequest,
  type ConsoleListResponse,
  type PageSnapshotResponse,
  type PageScreenshotRequest,
  type PageScreenshotResponse,
  type ToolsListResponse,
  type ToolsRunResponse,
  type AgentRunResponse,
  type AgentCancelResponse,
  type AgentRunRequest,
  type ConfigGetResponse,
  type ConfigSetResponse,
  type ApprovalResponseRequest,
} from '@shared/events.js';
import type { BrowserManager } from '../browser/BrowserManager.js';
import type { ConfigManager } from '../config/ConfigManager.js';
import type { UpdateChecker } from '../updates/UpdateChecker.js';
import { logger } from '../logging/logger.js';
import type { CaptureSettings } from '@shared/types.js';
import {
  DEFAULT_MAX_TEXT_BODY_BYTES,
  DEFAULT_PRESERVE_LOG_ACROSS_NAVIGATIONS,
  DEFAULT_CAPTURE_RESPONSE_BODIES,
  DEFAULT_CAPTURE_REQUEST_POST_DATA,
  DEFAULT_REDACT_SECRETS,
  DEFAULT_ALLOW_PRIVATE_NETWORK_TARGETS,
} from '@shared/constants.js';

function ok<T>(value: T): IpcResult<T> {
  return { ok: true, value };
}

function err(error: string): IpcResult<never> {
  return { ok: false, error };
}

export class IpcRouter {
  private browserManager: BrowserManager | null = null;
  private configManager: ConfigManager | null = null;
  private updateChecker: UpdateChecker | null = null;
  private rendererWebContents: WebContents | null = null;
  /** Map of runId → AbortController for agent cancellation. */
  private readonly agentControllers = new Map<string, AbortController>();
  private settings: CaptureSettings = {
    maxTextBodyBytes: DEFAULT_MAX_TEXT_BODY_BYTES,
    preserveLogAcrossNavigations: DEFAULT_PRESERVE_LOG_ACROSS_NAVIGATIONS,
    captureResponseBodies: DEFAULT_CAPTURE_RESPONSE_BODIES,
    captureRequestPostData: DEFAULT_CAPTURE_REQUEST_POST_DATA,
    redactSecrets: DEFAULT_REDACT_SECRETS,
    allowPrivateNetworkTargets: DEFAULT_ALLOW_PRIVATE_NETWORK_TARGETS,
  };

  /**
   * Wire all handlers. Call once from AppController.start() after
   * BrowserManager and the UI WebContentsView are created.
   */
  register(
    browserManager: BrowserManager,
    rendererWebContents: WebContents,
    configManager?: ConfigManager,
    updateChecker?: UpdateChecker,
  ): void {
    this.browserManager = browserManager;
    this.configManager = configManager ?? null;
    this.updateChecker = updateChecker ?? null;
    this.rendererWebContents = rendererWebContents;

    this.registerBrowserChannels();
    this.registerNetworkChannels();
    this.registerConsoleChannels();
    this.registerPageChannels();
    this.registerToolsChannels();
    this.registerAgentChannels();
    this.registerConfigChannels();
    this.registerUpdatesChannels();
    this.registerAppChannels();

    // Forward browser state changes to renderer.
    browserManager.on('stateChanged', (state) => {
      this.pushToRenderer(BROWSER_CHANNELS.state, state);
    });

    // Forward tool ActivityEvents to renderer.
    browserManager.setToolEventHandler((event) => {
      this.pushToRenderer(TOOLS_CHANNELS.event, event);
    });

    // Forward approval-request events from ApprovalPolicy to renderer.
    browserManager.approvalPolicy.on('approval-request', (payload) => {
      this.pushToRenderer(TOOLS_CHANNELS.approvalRequest, payload);
    });

    // Forward capture store events to renderer.
    browserManager.captureStore.on('network', (record) => {
      this.pushToRenderer(NETWORK_CHANNELS.event, record);
    });
    browserManager.captureStore.on('console', (record) => {
      this.pushToRenderer(CONSOLE_CHANNELS.event, record);
    });
    browserManager.captureStore.on('snapshot', (snap) => {
      this.pushToRenderer(PAGE_CHANNELS.snapshotEvent, snap);
    });

    // Forward update state changes to renderer.
    if (updateChecker) {
      updateChecker.on('state', (state: unknown) => {
        this.pushToRenderer(UPDATES_CHANNELS.event, state);
      });
    }

    logger.info('ipc_router_registered', {});
  }

  /** Push an event to the renderer without waiting for a reply. */
  pushToRenderer(channel: string, payload: unknown): void {
    if (this.rendererWebContents && !this.rendererWebContents.isDestroyed()) {
      this.rendererWebContents.send(channel, payload);
    }
  }

  unregisterAll(): void {
    // Remove all handlers registered by this router.
    const allChannels = [
      ...Object.values(BROWSER_CHANNELS),
      ...Object.values(NETWORK_CHANNELS),
      ...Object.values(CONSOLE_CHANNELS),
      ...Object.values(PAGE_CHANNELS),
      ...Object.values(TOOLS_CHANNELS),
      ...Object.values(AGENT_CHANNELS),
      ...Object.values(CONFIG_CHANNELS),
      ...Object.values(UPDATES_CHANNELS),
      ...Object.values(APP_CHANNELS),
    ];
    // Only remove invoke-able channels (not push channels).
    for (const ch of allChannels) {
      try {
        ipcMain.removeHandler(ch);
      } catch {
        // Handler may not have been registered (push-only channels).
      }
    }
    // Remove the state listener from updateChecker.
    this.updateChecker?.removeAllListeners('state');
  }

  // ─── Browser channels ───────────────────────────────────────────────────────

  private registerBrowserChannels(): void {
    ipcMain.handle(
      BROWSER_CHANNELS.navigate,
      async (_event: IpcMainInvokeEvent, url: unknown): Promise<BrowserNavigateResponse> => {
        try {
          if (typeof url !== 'string' || !url) {
            return err('url_required');
          }
          const bm = this.requireBrowserManager();
          bm.navigate(url);
          // NavigationRecord will be emitted via stateChanged; return minimal ack.
          return ok({ navigationRecord: { id: 'pending', url, startedAt: new Date().toISOString(), status: 'started', mainFrame: true } });
        } catch (e) {
          logger.error('ipc_navigate_error', { error: String(e) });
          return err(String(e));
        }
      },
    );

    ipcMain.handle(
      BROWSER_CHANNELS.reload,
      async (_event: IpcMainInvokeEvent, ignoreCache: unknown): Promise<BrowserReloadResponse> => {
        try {
          this.requireBrowserManager().reload(ignoreCache === true);
          return ok(undefined);
        } catch (e) {
          return err(String(e));
        }
      },
    );

    ipcMain.handle(
      BROWSER_CHANNELS.back,
      async (): Promise<BrowserBackResponse> => {
        try {
          const navigated = this.requireBrowserManager().back();
          return ok({ navigated });
        } catch (e) {
          return err(String(e));
        }
      },
    );

    ipcMain.handle(
      BROWSER_CHANNELS.forward,
      async (): Promise<BrowserForwardResponse> => {
        try {
          const navigated = this.requireBrowserManager().forward();
          return ok({ navigated });
        } catch (e) {
          return err(String(e));
        }
      },
    );

    ipcMain.handle(
      BROWSER_CHANNELS.stop,
      async (): Promise<BrowserStopResponse> => {
        try {
          this.requireBrowserManager().stop();
          return ok(undefined);
        } catch (e) {
          return err(String(e));
        }
      },
    );

    ipcMain.handle(
      BROWSER_CHANNELS.requestDevtools,
      async (): Promise<IpcResult<void>> => {
        try {
          this.requireBrowserManager().getTargetPage().webContents.openDevTools();
          return ok(undefined);
        } catch (e) {
          return err(String(e));
        }
      },
    );
  }

  // ─── Network channels (Phase 2) ─────────────────────────────────────────────

  private registerNetworkChannels(): void {
    ipcMain.handle(
      NETWORK_CHANNELS.list,
      async (_event: IpcMainInvokeEvent, filter: unknown): Promise<NetworkListResponse> => {
        try {
          const bm = this.requireBrowserManager();
          const f = (filter ?? {}) as NetworkListRequest;
          const requests = bm.captureStore.listNetworkRequests(f);
          return ok({ requests });
        } catch (e) {
          return err(String(e));
        }
      },
    );

    ipcMain.handle(
      NETWORK_CHANNELS.get,
      async (_event: IpcMainInvokeEvent, req: unknown): Promise<NetworkGetResponse> => {
        try {
          const bm = this.requireBrowserManager();
          const { requestId } = (req ?? {}) as NetworkGetRequest;
          if (!requestId) return err('requestId_required');
          const record = bm.captureStore.getNetworkRequest(requestId);
          if (!record) return err('not_found');
          return ok(record);
        } catch (e) {
          return err(String(e));
        }
      },
    );

    ipcMain.handle(
      NETWORK_CHANNELS.getBody,
      async (_event: IpcMainInvokeEvent, req: unknown): Promise<NetworkGetBodyResponse> => {
        try {
          const bm = this.requireBrowserManager();
          const { requestId } = (req ?? {}) as NetworkGetBodyRequest;
          if (!requestId) return err('requestId_required');
          const record = bm.captureStore.getNetworkRequest(requestId);
          if (!record) return err('not_found');
          if (!record.responseBody) return err('body_not_captured');
          return ok(record.responseBody);
        } catch (e) {
          return err(String(e));
        }
      },
    );
  }

  // ─── Console channels (Phase 2) ─────────────────────────────────────────────

  private registerConsoleChannels(): void {
    ipcMain.handle(
      CONSOLE_CHANNELS.list,
      async (_event: IpcMainInvokeEvent, filter: unknown): Promise<ConsoleListResponse> => {
        try {
          const bm = this.requireBrowserManager();
          const f = (filter ?? {}) as ConsoleListRequest;
          const messages = bm.captureStore.listConsoleMessages(f);
          return ok({ messages });
        } catch (e) {
          return err(String(e));
        }
      },
    );
  }

  // ─── Page / snapshot channels (Phase 2) ─────────────────────────────────────

  private registerPageChannels(): void {
    ipcMain.handle(
      PAGE_CHANNELS.snapshot,
      async (): Promise<PageSnapshotResponse> => {
        try {
          const bm = this.requireBrowserManager();
          const inspector = bm.getPageInspector();
          if (!inspector) return err('capture_not_initialized');
          const snapshot = await inspector.snapshot();
          bm.captureStore.setCurrentSnapshot(snapshot);
          return ok(snapshot);
        } catch (e) {
          logger.error('ipc_snapshot_error', { error: String(e) });
          return err(String(e));
        }
      },
    );

    ipcMain.handle(
      PAGE_CHANNELS.screenshot,
      async (_event: IpcMainInvokeEvent, req: unknown): Promise<PageScreenshotResponse> => {
        try {
          const bm = this.requireBrowserManager();
          const inspector = bm.getPageInspector();
          if (!inspector) return err('capture_not_initialized');
          const opts = (req ?? {}) as PageScreenshotRequest;
          const result = await inspector.screenshot({
            fullPage: opts.fullPage,
            format: opts.format,
            quality: opts.quality,
          });
          return ok(result);
        } catch (e) {
          logger.error('ipc_screenshot_error', { error: String(e) });
          return err(String(e));
        }
      },
    );
  }

  // ─── Tools channels (Phase 3) ───────────────────────────────────────────────

  private registerToolsChannels(): void {
    ipcMain.handle(TOOLS_CHANNELS.list, async (): Promise<ToolsListResponse> => {
      try {
        const bm = this.requireBrowserManager();
        const registry = bm.getToolRegistry();
        if (!registry) return err('tool_registry_not_initialized');
        return ok({ tools: registry.list() });
      } catch (e) {
        return err(String(e));
      }
    });

    ipcMain.handle(
      TOOLS_CHANNELS.run,
      async (_event: IpcMainInvokeEvent, req: unknown): Promise<ToolsRunResponse> => {
        try {
          const bm = this.requireBrowserManager();
          const registry = bm.getToolRegistry();
          if (!registry) return err('tool_registry_not_initialized');

          const { name, args } = (req ?? {}) as { name?: string; args?: unknown };
          if (!name) return err('name_required');

          // Build context with configManager injected
          const ctx = {
            ...bm.buildToolContext(),
            configManager: this.configManager,
          };

          const result = await registry.run(name, args, ctx);
          if (result.ok) {
            return ok(result.value);
          }
          return err(result.error);
        } catch (e) {
          logger.error('ipc_tools_run_error', { error: String(e) });
          return err(String(e));
        }
      },
    );

    ipcMain.handle(
      TOOLS_CHANNELS.approvalResponse,
      async (_event: IpcMainInvokeEvent, req: unknown): Promise<IpcResult<void>> => {
        try {
          const bm = this.requireBrowserManager();
          const { requestId, decision } = (req ?? {}) as ApprovalResponseRequest;
          if (!requestId || !decision) return err('requestId_and_decision_required');
          bm.approvalPolicy.handleResponse(requestId, decision);
          return ok(undefined);
        } catch (e) {
          return err(String(e));
        }
      },
    );
  }

  // ─── Agent channels (Phase 4) ───────────────────────────────────────────────

  private registerAgentChannels(): void {
    ipcMain.handle(
      AGENT_CHANNELS.run,
      async (_event: IpcMainInvokeEvent, req: unknown): Promise<AgentRunResponse> => {
        try {
          const bm = this.requireBrowserManager();
          const runner = bm.getAgentRunner();
          if (!runner) return err('agent_runner_not_initialized');

          const { task, providerName } = (req ?? {}) as AgentRunRequest;
          if (!task || typeof task !== 'string') return err('task_required');

          // Create an AbortController for this run (for cancel support)
          const controller = new AbortController();

          // Run the agent — this resolves when done; events stream via pushToRenderer
          const result = await runner.run({
            task,
            providerName: providerName ?? 'mock',
            signal: controller.signal,
          });

          // Clean up controller after completion
          this.agentControllers.delete(result.runId);

          // Push final event to renderer
          this.pushToRenderer(AGENT_CHANNELS.event, {
            id: result.runId,
            sessionId: 'default',
            type: 'agent_message',
            title: 'Run complete',
            summary: result.finalContent?.slice(0, 200),
            status: result.finished ? 'ok' : 'error',
            startedAt: new Date().toISOString(),
          });

          return ok(result);
        } catch (e) {
          logger.error('ipc_agent_run_error', { error: String(e) });
          return err(String(e));
        }
      },
    );

    ipcMain.handle(
      AGENT_CHANNELS.cancel,
      async (_event: IpcMainInvokeEvent, req: unknown): Promise<AgentCancelResponse> => {
        try {
          const bm = this.requireBrowserManager();
          const runner = bm.getAgentRunner();
          if (!runner) return err('agent_runner_not_initialized');

          const { runId } = (req ?? {}) as { runId?: string };
          if (!runId) return err('runId_required');

          runner.cancel(runId);

          // Also abort via our local controller if present
          const ctrl = this.agentControllers.get(runId);
          if (ctrl) {
            ctrl.abort();
            this.agentControllers.delete(runId);
          }

          return ok(undefined);
        } catch (e) {
          return err(String(e));
        }
      },
    );
  }

  // ─── Config channels ────────────────────────────────────────────────────────

  private registerConfigChannels(): void {
    ipcMain.handle(CONFIG_CHANNELS.get, async (): Promise<ConfigGetResponse> => {
      return ok(this.settings);
    });

    ipcMain.handle(
      CONFIG_CHANNELS.set,
      async (_event: IpcMainInvokeEvent, partial: unknown): Promise<ConfigSetResponse> => {
        try {
          if (partial === null || typeof partial !== 'object') {
            return err('invalid_settings');
          }
          this.settings = { ...this.settings, ...(partial as Partial<CaptureSettings>) };
          this.browserManager?.updateSettings(this.settings);
          return ok(this.settings);
        } catch (e) {
          return err(String(e));
        }
      },
    );
  }

  // ─── App channels ───────────────────────────────────────────────────────────

  private registerAppChannels(): void {
    ipcMain.handle(APP_CHANNELS.getVersion, (): { ok: true; value: string } => {
      return { ok: true, value: app.getVersion() };
    });
  }

  // ─── Updates channels ───────────────────────────────────────────────────────

  private registerUpdatesChannels(): void {
    ipcMain.handle(UPDATES_CHANNELS.get, async (): Promise<{ ok: true; value: ReturnType<UpdateChecker['getState']> } | { ok: true; value: { status: 'idle' } }> => {
      return { ok: true, value: this.updateChecker?.getState() ?? { status: 'idle' } };
    });

    ipcMain.handle(UPDATES_CHANNELS.check, async (): Promise<{ ok: true; value: ReturnType<UpdateChecker['getState']> } | { ok: true; value: { status: 'idle' } }> => {
      const state = await this.updateChecker?.check();
      return { ok: true, value: state ?? { status: 'idle' } };
    });

    ipcMain.handle(UPDATES_CHANNELS.install, async (): Promise<{ ok: true; value: undefined }> => {
      this.updateChecker?.installNow();
      return { ok: true, value: undefined };
    });
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  private requireBrowserManager(): BrowserManager {
    if (!this.browserManager) {
      throw new Error('BrowserManager not yet initialised');
    }
    return this.browserManager;
  }
}
