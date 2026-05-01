/**
 * StorageTools — tools for reading browser storage.
 * Spec §7.2.
 */

import type { ToolRegistry, ToolContext } from './ToolRegistry.js';
import type { StorageInspector } from '../capture/StorageInspector.js';
import {
  storage_get_cookiesSchema,
  storage_get_local_storageSchema,
  storage_get_session_storageSchema,
} from './toolSchemas.js';

interface StorageCtx extends ToolContext {
  storageInspector: StorageInspector;
  currentUrl?: string;
}

export function registerStorageTools(registry: ToolRegistry): void {
  registry.register({
    name: 'storage.get_cookies',
    description: 'Get cookies for the current page URL or a specified URL.',
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'page-data',
    inputSchema: storage_get_cookiesSchema,
    async handler(input, ctx) {
      const { storageInspector, currentUrl } = ctx as StorageCtx;
      const url = input.url ?? currentUrl ?? '';
      const cookies = await storageInspector.getCookies(url, {
        revealValues: input.revealValues,
      });
      return { cookies };
    },
  });

  registry.register({
    name: 'storage.get_local_storage',
    description: 'Read localStorage entries for the current page.',
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'page-data',
    inputSchema: storage_get_local_storageSchema,
    async handler(input, ctx) {
      const { storageInspector, currentUrl } = ctx as StorageCtx;
      const origin = input.url ?? currentUrl ?? '';
      const entries = await storageInspector.getLocalStorage(origin);
      return { entries };
    },
  });

  registry.register({
    name: 'storage.get_session_storage',
    description: 'Read sessionStorage entries for the current page.',
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'page-data',
    inputSchema: storage_get_session_storageSchema,
    async handler(input, ctx) {
      const { storageInspector, currentUrl } = ctx as StorageCtx;
      const origin = input.url ?? currentUrl ?? '';
      const entries = await storageInspector.getSessionStorage(origin);
      return { entries };
    },
  });
}
