/**
 * DialogTools — tools for interacting with browser dialogs.
 * Spec §18.10.
 */

import type { ToolRegistry, ToolContext } from './ToolRegistry.js';
import type { DialogManager } from '../dialog/DialogManager.js';
import {
  dialog_statusSchema,
  dialog_acceptSchema,
  dialog_dismissSchema,
} from './toolSchemas.js';

interface DialogCtx extends ToolContext {
  dialogManager: DialogManager;
}

export function registerDialogTools(registry: ToolRegistry): void {
  registry.register({
    name: 'dialog.status',
    description: 'Return the list of currently pending browser dialogs (confirm/prompt).',
    category: 'dialog',
    risk: 'read',
    requiresApproval: false,
    output: 'plain',
    inputSchema: dialog_statusSchema,
    async handler(_input, ctx) {
      const { dialogManager } = ctx as DialogCtx;
      return dialogManager.status();
    },
  });

  registry.register({
    name: 'dialog.accept',
    description: 'Accept a pending dialog (confirm/prompt). Optionally supply a value for prompts.',
    category: 'dialog',
    risk: 'page_action',
    requiresApproval: false,
    output: 'plain',
    inputSchema: dialog_acceptSchema,
    async handler(input, ctx) {
      const { dialogManager } = ctx as DialogCtx;
      return dialogManager.accept(input.id, input.value);
    },
  });

  registry.register({
    name: 'dialog.dismiss',
    description: 'Dismiss a pending dialog (confirm/prompt).',
    category: 'dialog',
    risk: 'page_action',
    requiresApproval: false,
    output: 'plain',
    inputSchema: dialog_dismissSchema,
    async handler(input, ctx) {
      const { dialogManager } = ctx as DialogCtx;
      return dialogManager.dismiss(input.id);
    },
  });
}
