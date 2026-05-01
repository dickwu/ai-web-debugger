/**
 * BrowserManager — manages the single TargetPage (multi-tab deferred to v0.2).
 *
 * Responsibilities (spec §6.2):
 *   - Create and manage the target WebContentsView.
 *   - Navigation API: navigate, reload, back, forward, stop.
 *   - Bind webContents events for navigation tracking.
 *   - Apply security policies: permission, window-open, download, will-navigate.
 *   - Emit state changes via EventEmitter so IpcRouter can push to renderer.
 *
 * Spec §3.1 — use WebContentsView, never BrowserView (deprecated).
 */

import { EventEmitter } from 'node:events';
import type { BaseWindow } from 'electron';
import { logger } from '../logging/logger.js';
import { TargetPage } from './TargetPage.js';
import { NavigationTracker } from './NavigationTracker.js';
import { PermissionPolicy } from './PermissionPolicy.js';
import { UrlPolicy } from '../security/UrlPolicy.js';
import { DomainAllowlist } from '../security/DomainAllowlist.js';
import { CaptureStore } from '../capture/CaptureStore.js';
import { NetworkRecorder } from '../capture/NetworkRecorder.js';
import { ConsoleRecorder } from '../capture/ConsoleRecorder.js';
import { PageInspector } from '../capture/PageInspector.js';
import { StorageInspector } from '../capture/StorageInspector.js';
import { ScreenshotService } from '../capture/ScreenshotService.js';
import { Redactor } from '../capture/Redactor.js';
import { RefStore } from '../refs/RefStore.js';
import { RefInvalidationTracker } from '../refs/RefInvalidationTracker.js';
import { LocatorResolver } from '../refs/LocatorResolver.js';
import { WaitService } from '../wait/WaitService.js';
import { NetworkIdleTracker } from '../wait/NetworkIdleTracker.js';
import { ContentBoundaryWrapper } from '../security/ContentBoundaryWrapper.js';
import { ActionPolicy } from '../security/ActionPolicy.js';
import { ApprovalPolicy } from '../security/ApprovalPolicy.js';
import { SecretScanner } from '../security/SecretScanner.js';
import { DialogManager } from '../dialog/DialogManager.js';
import { ToolRegistry } from '../tools/ToolRegistry.js';
import { registerBrowserTools } from '../tools/BrowserTools.js';
import { registerPageTools } from '../tools/PageTools.js';
import { registerNetworkTools } from '../tools/NetworkTools.js';
import { registerConsoleTools } from '../tools/ConsoleTools.js';
import { registerStorageTools } from '../tools/StorageTools.js';
import { registerDialogTools } from '../tools/DialogTools.js';
import { registerDiagnosticTools } from '../tools/DiagnosticTools.js';
import { AgentRunner } from '../agent/AgentRunner.js';
import { PromptBuilder } from '../agent/PromptBuilder.js';
import { createProvider } from '../agent/ProviderFactory.js';
import type { BrowserState, ActivityEvent } from '@shared/types.js';
import type { CaptureSettings } from '@shared/types.js';

export interface BrowserManagerEvents {
  stateChanged: (state: BrowserState) => void;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface BrowserManager {
  on(event: 'stateChanged', listener: (state: BrowserState) => void): this;
  emit(event: 'stateChanged', state: BrowserState): boolean;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class BrowserManager extends EventEmitter {
  private readonly targetPage: TargetPage;
  private readonly navTracker: NavigationTracker;
  private lastError: string | undefined;
  private settings: CaptureSettings;

  // ── Phase 2 capture stack (initialized in initCaptureStack) ─────────────────
  readonly captureStore: CaptureStore;
  private networkRecorder: NetworkRecorder | null = null;
  private consoleRecorder: ConsoleRecorder | null = null;
  private pageInspectorInstance: PageInspector | null = null;
  private storageInspectorInstance: StorageInspector | null = null;
  private screenshotServiceInstance: ScreenshotService | null = null;
  private readonly redactor: Redactor;

  // ── Phase 3b tool layer (initialized in initCaptureStack) ────────────────────
  readonly refStore: RefStore;
  private refInvalidationTracker: RefInvalidationTracker | null = null;
  private locatorResolver: LocatorResolver | null = null;
  private waitService: WaitService | null = null;
  private networkIdleTracker: NetworkIdleTracker | null = null;
  readonly contentBoundary: ContentBoundaryWrapper;
  readonly actionPolicy: ActionPolicy;
  readonly approvalPolicy: ApprovalPolicy;
  private readonly secretScanner: SecretScanner;
  private dialogManager: DialogManager | null = null;
  private toolRegistry: ToolRegistry | null = null;
  private readonly domainAllowlist: DomainAllowlist;
  private sessionId: string = 'default';
  private sessionDir: string | undefined;
  private toolEventHandler: ((event: ActivityEvent) => void) | null = null;

  // ── Phase 4 agent layer ───────────────────────────────────────────────────────
  private agentRunnerInstance: AgentRunner | null = null;

  constructor(private readonly win: BaseWindow, settings: CaptureSettings, sessionDir?: string) {
    super();
    this.settings = settings;
    this.targetPage = new TargetPage(1);
    this.navTracker = new NavigationTracker(this.targetPage.webContents);
    this.captureStore = new CaptureStore();
    this.redactor = new Redactor();

    // Phase 3b — construct eagerly (no CDP dependency)
    this.refStore = new RefStore();
    this.contentBoundary = new ContentBoundaryWrapper();
    this.actionPolicy = new ActionPolicy();
    this.approvalPolicy = new ApprovalPolicy();
    this.secretScanner = new SecretScanner();
    this.domainAllowlist = new DomainAllowlist({ blockSubresourcesOutsideAllowlist: false });
    this.sessionDir = sessionDir;

    if (sessionDir) {
      this.screenshotServiceInstance = new ScreenshotService(sessionDir);
    }

    this.wireEvents();
  }

  /**
   * Initialize CDP and capture stack. Call after the window is shown.
   * sessionDir is the per-session artifact directory.
   */
  async initCaptureStack(sessionDir: string): Promise<void> {
    this.screenshotServiceInstance = new ScreenshotService(sessionDir);

    const tp = this.targetPage;

    // Wire navigation ID changes from TargetPage to CaptureStore
    tp.onNavigationIdChanged = (navId) => {
      logger.info('navigation_id_changed', { navId });
    };

    // Attach CDP
    await tp.attachCdp();

    const cdp = tp.cdp!;

    // Start recorders
    this.networkRecorder = new NetworkRecorder(
      cdp,
      this.captureStore,
      this.redactor,
      () => this.settings,
      () => tp.getNavigationId(),
    );
    this.networkRecorder.start();

    this.consoleRecorder = new ConsoleRecorder(
      cdp,
      this.captureStore,
      () => tp.getNavigationId(),
      tp.webContents,
    );
    this.consoleRecorder.start();

    this.pageInspectorInstance = new PageInspector(
      cdp,
      this.screenshotServiceInstance,
      () => tp.getNavigationId(),
    );

    this.storageInspectorInstance = new StorageInspector(
      cdp,
      this.redactor,
      tp.webContents.session,
    );

    // ── Phase 3b wiring ──────────────────────────────────────────────────────
    this.networkIdleTracker = new NetworkIdleTracker(cdp);

    this.locatorResolver = new LocatorResolver(
      (method, params) => cdp.send(method, params),
    );

    this.waitService = new WaitService(
      cdp,
      () => this.captureStore.getCurrentSnapshot(),
      this.refStore,
      this.locatorResolver,
      this.networkIdleTracker,
    );

    this.refInvalidationTracker = new RefInvalidationTracker(
      't1',
      this.refStore,
      tp.webContents as import('../refs/RefInvalidationTracker.js').WebContentsLike,
      cdp as import('../refs/RefInvalidationTracker.js').CDPClientLike,
    );

    // DialogManager
    this.dialogManager = new DialogManager();
    this.dialogManager.on('dialog-opened', () => {
      this.refInvalidationTracker?.notifyDialogOpened();
    });
    await this.dialogManager.attach(cdp);

    // ToolRegistry
    this.toolRegistry = new ToolRegistry();
    this.toolRegistry.configure({
      actionPolicy: this.actionPolicy,
      approvalPolicy: this.approvalPolicy,
      contentBoundary: this.contentBoundary,
      secretScanner: this.secretScanner,
      sessionId: this.sessionId,
      onEvent: (event) => {
        if (this.toolEventHandler) {
          this.toolEventHandler(event);
        }
      },
    });

    // Register all tools
    registerBrowserTools(this.toolRegistry);
    registerPageTools(this.toolRegistry);
    registerNetworkTools(this.toolRegistry);
    registerConsoleTools(this.toolRegistry);
    registerStorageTools(this.toolRegistry);
    registerDialogTools(this.toolRegistry);
    registerDiagnosticTools(this.toolRegistry);

    // ── Phase 4: AgentRunner ─────────────────────────────────────────────────
    const promptBuilder = new PromptBuilder(this.toolRegistry, this.actionPolicy);

    this.agentRunnerInstance = new AgentRunner({
      toolRegistry: this.toolRegistry,
      contentBoundary: this.contentBoundary,
      promptBuilder,
      providerFactory: (name: string) => createProvider(name as 'mock' | 'anthropic'),
      logger: {
        info: logger.info.bind(logger),
        warn: logger.warn.bind(logger),
        error: logger.error.bind(logger),
      },
      // Use live reference so handler set after construction is picked up.
      eventEmitter: (event: ActivityEvent) => {
        if (this.toolEventHandler) {
          this.toolEventHandler(event);
        }
      },
      buildToolContext: () => this.buildToolContext(),
      sessionId: this.sessionId,
    });

    logger.info('capture_stack_initialized', {});
  }

  getTargetPage(): TargetPage {
    return this.targetPage;
  }

  getNavigationTracker(): NavigationTracker {
    return this.navTracker;
  }

  /** Update runtime settings (e.g. after user changes config). */
  updateSettings(settings: CaptureSettings): void {
    this.settings = settings;
  }

  // ─── Navigation API ─────────────────────────────────────────────────────────

  navigate(url: string): void {
    const check = UrlPolicy.check(url, {
      allowPrivateNetworkTargets: this.settings.allowPrivateNetworkTargets,
    });
    if (!check.allowed) {
      logger.warn('navigate_blocked', { url, reason: check.reason });
      this.lastError = `Navigation blocked: ${check.reason ?? 'unknown'}`;
      this.emitState();
      return;
    }
    this.lastError = undefined;
    logger.info('navigate', { url });
    this.targetPage.webContents.loadURL(url).catch((err: unknown) => {
      logger.error('navigate_error', { url, error: String(err) });
      this.lastError = String(err);
      this.emitState();
    });
  }

  reload(ignoreCache = false): void {
    if (ignoreCache) {
      this.targetPage.webContents.reloadIgnoringCache();
    } else {
      this.targetPage.webContents.reload();
    }
  }

  stop(): void {
    this.targetPage.webContents.stop();
  }

  back(): boolean {
    if (this.targetPage.webContents.canGoBack()) {
      this.targetPage.webContents.goBack();
      return true;
    }
    return false;
  }

  forward(): boolean {
    if (this.targetPage.webContents.canGoForward()) {
      this.targetPage.webContents.goForward();
      return true;
    }
    return false;
  }

  getURL(): string {
    return this.targetPage.webContents.getURL();
  }

  getTitle(): string {
    return this.targetPage.webContents.getTitle();
  }

  getState(): BrowserState {
    const wc = this.targetPage.webContents;
    return {
      url: wc.getURL(),
      title: wc.getTitle(),
      canGoBack: wc.canGoBack(),
      canGoForward: wc.canGoForward(),
      isLoading: wc.isLoading(),
      lastError: this.lastError,
    };
  }

  // ─── Private wiring ─────────────────────────────────────────────────────────

  private wireEvents(): void {
    const wc = this.targetPage.webContents;

    // Attach permission policy to the session of the target page.
    PermissionPolicy.attach(wc.session);

    // Block download attempts in Phase 1 (Phase 2 adds approval flow).
    // The 'will-download' callback receives (event, item, webContents).
    wc.session.on('will-download', (_event, item) => {
      logger.warn('download_denied', { url: item.getURL() });
      item.cancel();
    });

    // Block navigation to disallowed URLs before they happen.
    wc.on('will-navigate', (event, url) => {
      const check = UrlPolicy.check(url, {
        allowPrivateNetworkTargets: this.settings.allowPrivateNetworkTargets,
      });
      if (!check.allowed) {
        logger.warn('will_navigate_blocked', { url, reason: check.reason });
        event.preventDefault();
        this.lastError = `Navigation blocked: ${check.reason ?? 'unknown'}`;
        this.emitState();
      }
    });

    // Emit state on every notable webContents event.
    for (const evt of [
      'did-start-loading',
      'did-stop-loading',
      'did-finish-load',
      'did-fail-load',
      'did-navigate',
      'did-navigate-in-page',
      'page-title-updated',
    ] as const) {
      wc.on(evt as Parameters<typeof wc.on>[0], () => {
        this.emitState();
      });
    }

    // Forward navigation records to listeners if needed.
    this.navTracker.on('navigation', () => {
      this.emitState();
    });
  }

  private emitState(): void {
    this.emit('stateChanged', this.getState());
  }

  // ─── Phase 4 getter ─────────────────────────────────────────────────────────

  getAgentRunner(): AgentRunner | null {
    return this.agentRunnerInstance;
  }

  // ─── Phase 2 getters ────────────────────────────────────────────────────────

  getPageInspector(): PageInspector | null {
    return this.pageInspectorInstance;
  }

  getStorageInspector(): StorageInspector | null {
    return this.storageInspectorInstance;
  }

  getScreenshotService(): ScreenshotService | null {
    return this.screenshotServiceInstance;
  }

  // ─── Phase 3b getters ───────────────────────────────────────────────────────

  getToolRegistry(): ToolRegistry | null {
    return this.toolRegistry;
  }

  getDialogManager(): DialogManager | null {
    return this.dialogManager;
  }

  getWaitService(): WaitService | null {
    return this.waitService;
  }

  getLocatorResolver(): LocatorResolver | null {
    return this.locatorResolver;
  }

  getRefInvalidationTracker(): RefInvalidationTracker | null {
    return this.refInvalidationTracker;
  }

  getDomainAllowlist(): DomainAllowlist {
    return this.domainAllowlist;
  }

  /** Set a session ID used by tool activity events. */
  setSessionId(id: string): void {
    this.sessionId = id;
  }

  /** Register a handler for ActivityEvents emitted by tools. */
  setToolEventHandler(handler: (event: ActivityEvent) => void): void {
    this.toolEventHandler = handler;
  }

  /**
   * Build the ToolContext used by every tool handler invocation.
   * The context bag exposes all services tools need.
   */
  buildToolContext(): import('../tools/ToolRegistry.js').ToolContext {
    const tp = this.targetPage;
    return {
      browserManager: this,
      refStore: this.refStore,
      refTracker: this.refInvalidationTracker,
      captureStore: this.captureStore,
      redactor: this.redactor,
      pageInspector: this.pageInspectorInstance,
      screenshotService: this.screenshotServiceInstance,
      storageInspector: this.storageInspectorInstance,
      waitService: this.waitService,
      networkIdleTracker: this.networkIdleTracker,
      dialogManager: this.dialogManager,
      contentBoundary: this.contentBoundary,
      actionPolicy: this.actionPolicy,
      approvalPolicy: this.approvalPolicy,
      configManager: null, // set by IpcRouter after AppController wires it
      sessionId: this.sessionId,
      sessionDir: this.sessionDir,
      tabId: 't1',
      currentUrl: tp.webContents.getURL(),
      isCdpAttached: tp.cdp !== undefined,
      cdpSend: tp.cdp
        ? (method: string, params?: Record<string, unknown>) => tp.cdp!.send(method, params)
        : undefined,
      domainAllowlist: this.domainAllowlist,
      toolRegistry: this.toolRegistry,
      locatorResolver: this.locatorResolver,
      logger: { info: logger.info.bind(logger), warn: logger.warn.bind(logger), error: logger.error.bind(logger) },
    };
  }

  // ─── Lifecycle ───────────────────────────────────────────────────────────────

  /**
   * Called by AppController.shutdown().
   * Detaches debugger and clears the view from the window.
   */
  shutdown(): void {
    this.networkRecorder?.stop();
    this.consoleRecorder?.stop();

    // Phase 4 cleanup
    this.agentRunnerInstance?.cancelAll();

    // Phase 3b cleanup
    this.refInvalidationTracker?.dispose();
    this.networkIdleTracker?.dispose();
    this.dialogManager?.detach();
    this.approvalPolicy.drainOnShutdown();

    this.targetPage.detachCdp();
    try {
      this.win.contentView.removeChildView(this.targetPage.view);
    } catch {
      // May already be removed.
    }
    logger.info('browser_manager_shutdown', {});
  }
}
