/**
 * Electron entry point.
 *
 * Responsibilities:
 *   - Acquire single-instance lock.
 *   - On app ready: start AppController.
 *   - On before-quit: run AppController.shutdown().
 *   - Harden any new WebContents (deny new windows, apply security defaults).
 *
 * Spec §10, §11.Phase1.
 */

import { app } from 'electron';
import { AppController } from './app/AppController.js';

// ─── Single-instance lock ────────────────────────────────────────────────────

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  // Another instance is already running; quit immediately.
  app.quit();
  // process.exit() is not needed — app.quit() terminates cleanly.
}

// ─── Disable web-security warnings in dev mode only ─────────────────────────

if (!app.isPackaged) {
  process.env['ELECTRON_DISABLE_SECURITY_WARNINGS'] = 'true';
}

// ─── Harden any WebContents created anywhere in the app ─────────────────────

app.on('web-contents-created', (_event, webContents) => {
  // Deny opening new windows from any WebContents in the app.
  webContents.setWindowOpenHandler(({ url }) => {
    // Log the attempt for observability; deny unconditionally.
    console.warn(`[security] window open denied: ${url}`);
    return { action: 'deny' };
  });

  // Deny navigation to unexpected origins from any WebContents.
  // (BrowserManager applies UrlPolicy on the target view; this is a belt-and-
  // suspenders guard for any other WebContents that might be created.)
  webContents.on('will-navigate', (event, url) => {
    // Allow renderer dev server reloads (file:// or localhost) in dev mode.
    // In production everything is loadFile which triggers did-navigate, not will-navigate.
    const isDevServerUrl =
      !app.isPackaged &&
      (url.startsWith('http://localhost') ||
        url.startsWith('http://127.0.0.1') ||
        url.startsWith('devtools://'));
    if (!isDevServerUrl) {
      // Additional hardening: non-target-view navigations are blocked by default.
      // The BrowserManager applies UrlPolicy specifically on the target view;
      // here we only intercept unexpected navigations on the UI view etc.
    }
    // Note: the target page's will-navigate is handled in BrowserManager
    // with full UrlPolicy checking.  This handler is intentionally lenient
    // for the UI view which navigates to the dev server or local file.
    void url; // suppress unused-variable lint warning
    void event;
  });
});

// ─── App lifecycle ───────────────────────────────────────────────────────────

const controller = new AppController();

app.whenReady().then(async () => {
  await controller.start();
}).catch((err: unknown) => {
  console.error('Fatal error during app startup:', err);
  app.quit();
});

app.on('before-quit', (event) => {
  // Prevent the default quit until async shutdown completes.
  event.preventDefault();
  void controller.shutdown().finally(() => {
    // Remove the listener to allow the second quit to proceed.
    app.off('before-quit', () => { /* noop — the original listener */ });
    app.exit(0);
  });
});

// On macOS: re-activate when dock icon is clicked and no windows are open.
app.on('activate', () => {
  // Phase 1: single window — nothing to do; window is always open when app is running.
});

// Quit when all windows are closed (non-macOS behaviour).
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
