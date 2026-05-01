/**
 * NetworkTools — tools for inspecting captured network requests.
 * Spec §7.2.
 *
 * All tools are 'page-data' output (content-boundary wrapped by registry).
 */

import type { ToolRegistry } from './ToolRegistry.js';
import type { ToolContext } from './ToolRegistry.js';
import type { CaptureStore } from '../capture/CaptureStore.js';
import type { Redactor } from '../capture/Redactor.js';
import {
  network_list_requestsSchema,
  network_get_requestSchema,
  network_get_response_bodySchema,
} from './toolSchemas.js';

interface NetworkCtx extends ToolContext {
  captureStore: CaptureStore;
  redactor: Redactor;
}

export function registerNetworkTools(registry: ToolRegistry): void {
  registry.register({
    name: 'network.list_requests',
    description: 'List captured network requests with optional filters.',
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'page-data',
    inputSchema: network_list_requestsSchema,
    async handler(input, ctx) {
      const { captureStore } = ctx as NetworkCtx;
      const requests = captureStore.listNetworkRequests({
        navigationId: input.navigationId,
        urlIncludes: input.urlIncludes,
        method: input.method,
        statusMin: input.statusMin,
        statusMax: input.statusMax,
        resourceType: input.resourceType,
        failedOnly: input.failedOnly,
        limit: input.limit,
      });
      return { requests };
    },
  });

  registry.register({
    name: 'network.get_request',
    description: 'Get a single captured network request by its requestId.',
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'page-data',
    inputSchema: network_get_requestSchema,
    async handler(input, ctx) {
      const { captureStore } = ctx as NetworkCtx;
      const record = captureStore.getNetworkRequest(input.requestId);
      if (!record) {
        throw new Error(`request_not_found:${input.requestId}`);
      }
      return record;
    },
  });

  registry.register({
    name: 'network.get_response_body',
    description: 'Get the response body of a captured network request.',
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'page-data',
    inputSchema: network_get_response_bodySchema,
    async handler(input, ctx) {
      const { captureStore } = ctx as NetworkCtx;
      const record = captureStore.getNetworkRequest(input.requestId);
      if (!record) {
        throw new Error(`request_not_found:${input.requestId}`);
      }
      if (!record.responseBody) {
        throw new Error('body_not_captured');
      }
      return record.responseBody;
    },
  });
}
