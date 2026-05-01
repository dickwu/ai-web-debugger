/**
 * TargetPage — wraps a single WebContentsView + WebContents lifecycle.
 *
 * Spec §3.1 (Electron target hosting), §6.2 (BrowserManager / TargetPage).
 * Phase 1: view + webContents lifecycle only.
 * Phase 2 will fill in the `cdp` field with a CDPClient instance.
 *
 * Security (spec §10.1, non-negotiable):
 *   nodeIntegration: false
 *   contextIsolation: true
 *   sandbox: true         ← target view sandbox is non-negotiable (spec §1 principle 3)
 *   webSecurity: true
 *   allowRunningInsecureContent: false
 *   No preload on target view.
 */

import { WebContentsView } from 'electron';
import type { WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import type { TabId } from '@shared/types.js';
import { CDPClient } from '../cdp/CDPClient.js';
import { CDPSessionRouter } from '../cdp/CDPSessionRouter.js';
import { logger } from '../logging/logger.js';

export class TargetPage {
  readonly id: string;
  readonly tabId: TabId;
  readonly view: WebContentsView;
  readonly webContents: WebContents;

  /** CDPClient — attached by attachCdp() in Phase 2. */
  cdp?: CDPClient;

  /** CDPSessionRouter — set up alongside CDPClient. */
  sessionRouter?: CDPSessionRouter;

  /** Current navigation ID — updated on every did-navigate event. */
  private currentNavigationId: string | undefined;

  /** Callback fired when navigation ID changes — set by BrowserManager. */
  onNavigationIdChanged?: (navId: string) => void;

  constructor(tabIndex: number) {
    this.id = randomUUID();
    this.tabId = `t${tabIndex}` as TabId;

    // Spec §10.1 — target webPreferences (non-negotiable sandbox).
    this.view = new WebContentsView({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        javascript: true,
        // No preload on the target view — spec §10.1 explicit.
      },
    });

    this.webContents = this.view.webContents;

    // Deny any attempt to open new windows from the target page.
    this.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  }

  /**
   * Attach CDP debugger and enable MVP domains.
   * Also sets up CDPSessionRouter for iframe session tracking.
   * Wire webContents 'did-navigate' to update currentNavigationId.
   *
   * Called by BrowserManager after the target page is ready.
   */
  async attachCdp(): Promise<void> {
    const client = new CDPClient(this.webContents);
    this.cdp = client;

    client.attach();
    await client.enableMvpDomains();

    // Set up session router for iframe / OOPIF tracking
    const router = new CDPSessionRouter(client);
    this.sessionRouter = router;
    try {
      await router.enable();
    } catch (err) {
      logger.warn('cdp_session_router_enable_failed', { error: String(err) });
    }

    // Re-enable domains and re-attach on detach (e.g. when DevTools opened)
    client.on('detach', () => {
      logger.warn('cdp_reattaching', {});
      setTimeout(() => {
        if (!this.webContents.isDestroyed()) {
          try {
            client.attach();
            void client.enableMvpDomains();
          } catch (err) {
            logger.error('cdp_reattach_failed', { error: String(err) });
          }
        }
      }, 200);
    });

    // Track navigation IDs on did-navigate
    this.webContents.on('did-navigate', () => {
      const navId = randomUUID();
      this.currentNavigationId = navId;
      logger.info('target_did_navigate', { navId, url: this.webContents.getURL() });
      this.onNavigationIdChanged?.(navId);
    });

    // Also track in-page navigations (SPA pushState etc.)
    this.webContents.on('did-navigate-in-page', () => {
      const navId = randomUUID();
      this.currentNavigationId = navId;
      this.onNavigationIdChanged?.(navId);
    });

    logger.info('cdp_setup_complete', { tabId: this.tabId });
  }

  /** Detach debugger gracefully. */
  detachCdp(): void {
    this.cdp?.detach();
  }

  getNavigationId(): string | undefined {
    return this.currentNavigationId;
  }

  setNavigationId(navId: string): void {
    this.currentNavigationId = navId;
  }

  getURL(): string {
    return this.webContents.getURL();
  }

  getTitle(): string {
    return this.webContents.getTitle();
  }

  destroy(): void {
    // WebContentsView doesn't have an explicit destroy in Electron 33 but
    // removing it from the parent window cleans up the native handle.
    // The caller (BrowserManager) removes it from contentView before calling this.
    this.detachCdp();
  }
}
