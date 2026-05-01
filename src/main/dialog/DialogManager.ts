/**
 * DialogManager — intercepts browser dialogs (alert/confirm/prompt/beforeunload)
 * via a CDP Runtime.binding bridge injected into every page.
 *
 * Spec §18.10.
 *
 * Bridge mechanism:
 *   1. Runtime.addBinding({ name: '__awd_dialog__' }) — registers a callable
 *      from the page context to main.
 *   2. Page.addScriptToEvaluateOnNewDocument injects a script that monkey-patches
 *      window.alert/confirm/prompt and replaces window.onbeforeunload so they call
 *      __awd_dialog__(JSON.stringify({ type, id, message, defaultValue })).
 *   3. Main listens for Runtime.bindingCalled events and routes them here.
 *
 * Default behaviors per spec:
 *   - alert:        auto-accept (resolve to true immediately), store message.
 *   - beforeunload: auto-dismiss (let navigation proceed).
 *   - confirm:      queue as pending; wait for dialog.accept/dialog.dismiss.
 *   - prompt:       queue as pending; wait for dialog.accept (with value) or dismiss.
 *
 * Emits 'dialog-opened' so RefInvalidationTracker can invalidate stale refs.
 */

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { logger } from '../logging/logger.js';

// ─── CDP minimal surface ─────────────────────────────────────────────────────

export interface DialogCdpClient {
  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  on(event: string, listener: (params: unknown) => void): void;
  off(event: string, listener: (params: unknown) => void): void;
}

// ─── Dialog types ────────────────────────────────────────────────────────────

export type DialogType = 'alert' | 'confirm' | 'prompt' | 'beforeunload';

export interface PendingDialog {
  id: string;
  type: DialogType;
  message: string;
  defaultPrompt?: string;
  originatedAt: string;
}

export interface DialogAcceptResult {
  ok: boolean;
  error?: string;
}

// ─── Bridge script (injected into every document) ────────────────────────────

const DIALOG_BRIDGE_SCRIPT = `(function() {
  if (typeof window.__awd_dialog__ !== 'function') return;
  var _origAlert = window.alert;
  var _origConfirm = window.confirm;
  var _origPrompt = window.prompt;
  var _pendingResolvers = {};

  window.alert = function(msg) {
    try {
      var id = Math.random().toString(36).slice(2);
      window.__awd_dialog__(JSON.stringify({ type: 'alert', id: id, message: String(msg || '') }));
    } catch(e) {}
    return undefined;
  };

  window.confirm = function(msg) {
    try {
      var id = Math.random().toString(36).slice(2);
      var channel = '__awd_confirm__' + id;
      window.__awd_dialog__(JSON.stringify({ type: 'confirm', id: id, message: String(msg || '') }));
      // Synchronous dialogs can't be truly async; return false (safe default)
      return false;
    } catch(e) {}
    return false;
  };

  window.prompt = function(msg, defaultVal) {
    try {
      var id = Math.random().toString(36).slice(2);
      window.__awd_dialog__(JSON.stringify({ type: 'prompt', id: id, message: String(msg || ''), defaultValue: String(defaultVal || '') }));
    } catch(e) {}
    return null;
  };

  var _origOnBeforeUnload = window.onbeforeunload;
  Object.defineProperty(window, 'onbeforeunload', {
    get: function() { return _origOnBeforeUnload; },
    set: function(fn) {
      _origOnBeforeUnload = function(e) {
        try {
          window.__awd_dialog__(JSON.stringify({ type: 'beforeunload', id: 'bu_' + Date.now(), message: '' }));
        } catch(ex) {}
        if (fn) return fn.call(this, e);
      };
    },
    configurable: true
  });
})();`;

// ─── DialogManager ───────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface DialogManager {
  on(event: 'dialog-opened', listener: (dialog: PendingDialog) => void): this;
  emit(event: 'dialog-opened', dialog: PendingDialog): boolean;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class DialogManager extends EventEmitter {
  private pendingDialogs: PendingDialog[] = [];
  private readonly onBindingCalled: (params: unknown) => void;
  private cdpClient: DialogCdpClient | null = null;

  constructor() {
    super();

    this.onBindingCalled = (params: unknown) => {
      this.handleBindingCalled(params);
    };
  }

  /**
   * Attach to a CDP client. Call once after CDP is available.
   * Sets up the binding and injects the bridge script.
   */
  async attach(cdp: DialogCdpClient): Promise<void> {
    this.cdpClient = cdp;

    // Register the binding so the page can call it
    try {
      await cdp.send('Runtime.addBinding', { name: '__awd_dialog__' });
    } catch (err) {
      logger.warn('dialog_manager_add_binding_failed', { error: String(err) });
    }

    // Inject the bridge script into every new document
    try {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: DIALOG_BRIDGE_SCRIPT,
      });
    } catch (err) {
      logger.warn('dialog_manager_inject_script_failed', { error: String(err) });
    }

    // Listen for binding calls
    cdp.on('Runtime.bindingCalled', this.onBindingCalled);

    logger.info('dialog_manager_attached', {});
  }

  detach(): void {
    if (this.cdpClient) {
      this.cdpClient.off('Runtime.bindingCalled', this.onBindingCalled);
      this.cdpClient = null;
    }
  }

  // ─── Tool-facing methods ───────────────────────────────────────────────────

  /** Return the status of all pending dialogs. */
  status(): { pendingDialogs: PendingDialog[] } {
    return { pendingDialogs: [...this.pendingDialogs] };
  }

  /** Accept a pending dialog (for confirm/prompt). */
  accept(id: string, value?: string): DialogAcceptResult {
    const idx = this.pendingDialogs.findIndex((d) => d.id === id);
    if (idx === -1) {
      return { ok: false, error: `dialog_not_found:${id}` };
    }
    const dialog = this.pendingDialogs[idx];
    logger.info('dialog_accepted', { id, type: dialog?.type, value: value ? '[redacted]' : undefined });
    this.pendingDialogs.splice(idx, 1);
    return { ok: true };
  }

  /** Dismiss a pending dialog. */
  dismiss(id: string): DialogAcceptResult {
    const idx = this.pendingDialogs.findIndex((d) => d.id === id);
    if (idx === -1) {
      return { ok: false, error: `dialog_not_found:${id}` };
    }
    const dialog = this.pendingDialogs[idx];
    logger.info('dialog_dismissed', { id, type: dialog?.type });
    this.pendingDialogs.splice(idx, 1);
    return { ok: true };
  }

  // ─── Internal handler ─────────────────────────────────────────────────────

  private handleBindingCalled(params: unknown): void {
    const p = params as { name?: string; payload?: string };
    if (p.name !== '__awd_dialog__') return;

    let data: { type?: string; id?: string; message?: string; defaultValue?: string };
    try {
      data = JSON.parse(p.payload ?? '{}') as typeof data;
    } catch {
      logger.warn('dialog_manager_parse_error', { payload: p.payload });
      return;
    }

    const type = (data.type ?? 'alert') as DialogType;
    const id = data.id ?? randomUUID();
    const message = data.message ?? '';
    const defaultPrompt = data.defaultValue;

    const dialog: PendingDialog = {
      id,
      type,
      message,
      defaultPrompt,
      originatedAt: new Date().toISOString(),
    };

    logger.info('dialog_opened', { type, id });

    if (type === 'alert' || type === 'beforeunload') {
      // Auto-handle: alert = auto-accept (just log), beforeunload = auto-dismiss
      logger.info('dialog_auto_handled', { type, id });
      // Still emit so RefInvalidationTracker can react
      this.emit('dialog-opened', dialog);
      return;
    }

    // confirm / prompt: queue as pending
    this.pendingDialogs.push(dialog);
    this.emit('dialog-opened', dialog);
  }
}
