/**
 * AppController — top-level orchestrator for the main process.
 *
 * Owns:
 *   - Single BaseWindow (1400×900)
 *   - UI WebContentsView (React renderer)
 *   - WindowLayout instance
 *   - BrowserManager instance
 *   - IpcRouter instance
 *   - sessionId for artifact paths under userData/sessions/<sessionId>/
 *
 * Spec §6.1.
 */

import { app, BaseWindow, WebContentsView, session } from 'electron';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { logger } from '../logging/logger.js';
import { WindowLayout } from './WindowLayout.js';
import { BrowserManager } from '../browser/BrowserManager.js';
import { IpcRouter } from './IpcRouter.js';
import { ConfigManager } from '../config/ConfigManager.js';
import { JsonlEventStore } from '../persistence/JsonlEventStore.js';
import { SessionStore } from '../persistence/SessionStore.js';
import { UpdateChecker } from '../updates/UpdateChecker.js';
import {
  DEFAULT_WINDOW_WIDTH,
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_MAX_TEXT_BODY_BYTES,
  DEFAULT_PRESERVE_LOG_ACROSS_NAVIGATIONS,
  DEFAULT_CAPTURE_RESPONSE_BODIES,
  DEFAULT_CAPTURE_REQUEST_POST_DATA,
  DEFAULT_REDACT_SECRETS,
  DEFAULT_ALLOW_PRIVATE_NETWORK_TARGETS,
} from '@shared/constants.js';
import type { CaptureSettings } from '@shared/types.js';

export class AppController {
  private win: BaseWindow | null = null;
  private uiView: WebContentsView | null = null;
  private browserManager: BrowserManager | null = null;
  private ipcRouter: IpcRouter | null = null;
  private layout: WindowLayout | null = null;
  private configManager: ConfigManager | null = null;
  private jsonlEventStore: JsonlEventStore | null = null;
  private sessionStore: SessionStore | null = null;
  private updateChecker: UpdateChecker | null = null;
  readonly sessionId: string = randomUUID();

  getUpdateChecker(): UpdateChecker | null {
    return this.updateChecker;
  }

  async start(): Promise<void> {
    const userData = app.getPath('userData');

    // Initialise logger first so everything after can use it.
    logger.init(userData);
    logger.info('app_starting', { sessionId: this.sessionId, version: app.getVersion() });

    // Initialise ConfigManager (reads layered config: defaults → user → project → env)
    this.configManager = new ConfigManager(userData);

    // Create session artifact directory.
    const sessionDir = join(userData, 'sessions', this.sessionId);
    mkdirSync(join(sessionDir, 'screenshots'), { recursive: true });

    // Create the main window.
    this.win = new BaseWindow({
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
      minWidth: 800,
      minHeight: 600,
      show: false,
      title: 'AI Web Debugger',
    });

    // ── UI WebContentsView ─────────────────────────────────────────────────────
    // Spec §10.1 — UI view webPreferences (with preload).
    const preloadPath = join(__dirname, '../../preload/uiPreload.js');
    this.uiView = new WebContentsView({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        preload: preloadPath,
      },
    });

    // Transparent background so the target view shows through the lower-left.
    this.uiView.setBackgroundColor('#00000000');

    // ── Layout ─────────────────────────────────────────────────────────────────
    this.layout = new WindowLayout(this.win);

    // ── Persistence stores ─────────────────────────────────────────────────────
    const defaultSettings: CaptureSettings = {
      maxTextBodyBytes: DEFAULT_MAX_TEXT_BODY_BYTES,
      preserveLogAcrossNavigations: DEFAULT_PRESERVE_LOG_ACROSS_NAVIGATIONS,
      captureResponseBodies: DEFAULT_CAPTURE_RESPONSE_BODIES,
      captureRequestPostData: DEFAULT_CAPTURE_REQUEST_POST_DATA,
      redactSecrets: DEFAULT_REDACT_SECRETS,
      allowPrivateNetworkTargets: DEFAULT_ALLOW_PRIVATE_NETWORK_TARGETS,
    };

    this.jsonlEventStore = new JsonlEventStore();
    this.jsonlEventStore.init(sessionDir);

    this.sessionStore = new SessionStore();
    this.sessionStore.init(sessionDir, this.sessionId, defaultSettings);

    // ── BrowserManager (creates target WebContentsView) ────────────────────────
    this.browserManager = new BrowserManager(this.win, defaultSettings, sessionDir);
    this.browserManager.setSessionId(this.sessionId);

    // Wire CaptureStore events to JSONL store
    this.browserManager.captureStore.setEventWriter((event) => {
      this.jsonlEventStore?.append(event);
    });

    const targetPage = this.browserManager.getTargetPage();

    // ── Add views to the window ────────────────────────────────────────────────
    // Target view first (lower z-order), then UI view on top.
    this.win.contentView.addChildView(targetPage.view);
    this.win.contentView.addChildView(this.uiView);

    // Apply initial bounds.
    this.layout.setViews(this.uiView, targetPage.view);

    // ── Update checker — auto-checks for new releases. No-op in dev. ──────────
    this.updateChecker = new UpdateChecker(logger);

    // ── IPC Router ─────────────────────────────────────────────────────────────
    this.ipcRouter = new IpcRouter();
    this.ipcRouter.register(
      this.browserManager,
      this.uiView.webContents,
      this.configManager ?? undefined,
      this.updateChecker ?? undefined,
    );

    // ── Harden any new webContents created in this app ─────────────────────────
    // Handled globally in main.ts via app.on('web-contents-created').

    // ── Load the renderer ─────────────────────────────────────────────────────
    const isDev = !app.isPackaged;
    if (isDev) {
      // electron-vite dev server URL.
      const devServerUrl = process.env['VITE_DEV_SERVER_URL'] ?? 'http://localhost:5173';
      await this.uiView.webContents.loadURL(devServerUrl);
      // Open DevTools for the UI in development only.
      // this.uiView.webContents.openDevTools();
    } else {
      await this.uiView.webContents.loadFile(join(__dirname, '../../renderer/index.html'));
    }

    // Apply partition to isolate target page browsing from the user's Chrome.
    const targetSession = session.fromPartition(`persist:target-${this.sessionId}`);
    // The session is already set on the WebContentsView; just log it.
    logger.info('target_session_partition', { partition: targetSession.storagePath ?? 'in-memory' });

    this.win.show();

    // Start auto-check loop after window show (renderer is subscribed by this point).
    this.updateChecker.startAutoCheck();

    // ── Init CDP capture stack (after window show so WebContents is ready) ─────
    try {
      await this.browserManager.initCaptureStack(sessionDir);
    } catch (err) {
      // CDP attach failure is non-fatal — app continues without capture.
      logger.error('capture_stack_init_failed', { error: String(err) });
    }

    logger.info('app_started', { sessionId: this.sessionId });
  }

  async shutdown(): Promise<void> {
    logger.info('app_shutting_down', { sessionId: this.sessionId });

    // Cancel any active agent runs before shutdown
    this.browserManager?.getAgentRunner()?.cancelAll();

    // Drain any pending approval requests before shutdown
    this.browserManager?.approvalPolicy.drainOnShutdown();

    this.updateChecker?.stopAutoCheck();
    this.browserManager?.shutdown();
    this.ipcRouter?.unregisterAll();

    // Flush and close JSONL event store
    this.jsonlEventStore?.close();

    logger.flush();
  }
}
