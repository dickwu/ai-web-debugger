/**
 * ConsoleTools — tools for inspecting captured console messages.
 * Spec §7.2.
 */

import type { ToolRegistry, ToolContext } from './ToolRegistry.js';
import type { CaptureStore } from '../capture/CaptureStore.js';
import { console_list_messagesSchema } from './toolSchemas.js';

interface ConsoleCtx extends ToolContext {
  captureStore: CaptureStore;
}

export function registerConsoleTools(registry: ToolRegistry): void {
  registry.register({
    name: 'console.list_messages',
    description: 'List captured browser console messages with optional filters.',
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'page-data',
    inputSchema: console_list_messagesSchema,
    async handler(input, ctx) {
      const { captureStore } = ctx as ConsoleCtx;
      const messages = captureStore.listConsoleMessages({
        navigationId: input.navigationId,
        level: input.level,
        textIncludes: input.textIncludes,
        limit: input.limit,
      });
      return { messages };
    },
  });
}
