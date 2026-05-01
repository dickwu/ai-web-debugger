/**
 * BrowserTools — navigation and browser-state tools.
 * Spec §7.2, §18.5, §18.7.
 *
 * Tools:
 *   browser.open_url, browser.open_blank, browser.reload,
 *   browser.back, browser.forward, browser.stop,
 *   browser.wait_for_load_state, browser.batch
 */

import type { ToolRegistry, ToolContext } from './ToolRegistry.js';
import type { BrowserManager } from '../browser/BrowserManager.js';
import type { WaitService } from '../wait/WaitService.js';
import { UrlPolicy } from '../security/UrlPolicy.js';
import { DomainAllowlist } from '../security/DomainAllowlist.js';
import { logger } from '../logging/logger.js';
import {
  browser_open_urlSchema,
  browser_open_blankSchema,
  browser_reloadSchema,
  browser_backSchema,
  browser_forwardSchema,
  browser_stopSchema,
  browser_wait_for_load_stateSchema,
  browser_batchSchema,
} from './toolSchemas.js';

interface BrowserCtx extends ToolContext {
  browserManager: BrowserManager;
  waitService: WaitService;
  domainAllowlist: DomainAllowlist;
  // The registry reference for batch sub-tool execution
  toolRegistry: import('./ToolRegistry.js').ToolRegistry;
}

export function registerBrowserTools(registry: ToolRegistry): void {
  // ── browser.open_url ────────────────────────────────────────────────────────

  registry.register({
    name: 'browser.open_url',
    description: 'Navigate to a URL. Validates URL against policy before navigating.',
    category: 'navigate',
    risk: 'page_action',
    requiresApproval: false,
    output: 'plain',
    inputSchema: browser_open_urlSchema,
    async handler(input, ctx) {
      const { browserManager, waitService, domainAllowlist } = ctx as BrowserCtx;

      // URL policy check
      const urlCheck = UrlPolicy.check(input.url, {
        allowPrivateNetworkTargets: false,
      });
      if (!urlCheck.allowed) {
        throw new Error(`url_blocked:${urlCheck.reason}`);
      }

      // Domain allowlist check
      if (!domainAllowlist.checkMainNav(input.url)) {
        throw new Error('domain_not_allowed');
      }

      logger.info('tool_browser_open_url', { url: input.url });
      browserManager.navigate(input.url);

      // Wait for the requested load state
      const waitUntil = input.waitUntil ?? 'domcontentloaded';
      const waitResult = await waitService.waitFor({
        target: { kind: 'load', state: waitUntil },
        timeoutMs: input.timeoutMs ?? 30_000,
      });

      return {
        ok: waitResult.ok,
        url: input.url,
        waitUntil,
        elapsedMs: waitResult.elapsedMs,
        error: waitResult.error,
      };
    },
  });

  // ── browser.open_blank ──────────────────────────────────────────────────────

  registry.register({
    name: 'browser.open_blank',
    description: 'Navigate to about:blank. Used to set up cookies/headers before real navigation.',
    category: 'navigate',
    risk: 'page_action',
    requiresApproval: false,
    output: 'plain',
    inputSchema: browser_open_blankSchema,
    async handler(_input, ctx) {
      const { browserManager } = ctx as BrowserCtx;
      browserManager.navigate('about:blank');
      return { ok: true, url: 'about:blank' };
    },
  });

  // ── browser.reload ──────────────────────────────────────────────────────────

  registry.register({
    name: 'browser.reload',
    description: 'Reload the current page.',
    category: 'navigate',
    risk: 'page_action',
    requiresApproval: false,
    output: 'plain',
    inputSchema: browser_reloadSchema,
    async handler(input, ctx) {
      const { browserManager } = ctx as BrowserCtx;
      browserManager.reload(input.ignoreCache ?? false);
      return { ok: true };
    },
  });

  // ── browser.back ────────────────────────────────────────────────────────────

  registry.register({
    name: 'browser.back',
    description: 'Navigate back in browser history.',
    category: 'navigate',
    risk: 'page_action',
    requiresApproval: false,
    output: 'plain',
    inputSchema: browser_backSchema,
    async handler(_input, ctx) {
      const { browserManager } = ctx as BrowserCtx;
      const navigated = browserManager.back();
      return { ok: true, navigated };
    },
  });

  // ── browser.forward ─────────────────────────────────────────────────────────

  registry.register({
    name: 'browser.forward',
    description: 'Navigate forward in browser history.',
    category: 'navigate',
    risk: 'page_action',
    requiresApproval: false,
    output: 'plain',
    inputSchema: browser_forwardSchema,
    async handler(_input, ctx) {
      const { browserManager } = ctx as BrowserCtx;
      const navigated = browserManager.forward();
      return { ok: true, navigated };
    },
  });

  // ── browser.stop ────────────────────────────────────────────────────────────

  registry.register({
    name: 'browser.stop',
    description: 'Stop the current page load.',
    category: 'navigate',
    risk: 'page_action',
    requiresApproval: false,
    output: 'plain',
    inputSchema: browser_stopSchema,
    async handler(_input, ctx) {
      const { browserManager } = ctx as BrowserCtx;
      browserManager.stop();
      return { ok: true };
    },
  });

  // ── browser.wait_for_load_state ─────────────────────────────────────────────

  registry.register({
    name: 'browser.wait_for_load_state',
    description: 'Wait until the page reaches a given load state.',
    category: 'wait',
    risk: 'read',
    requiresApproval: false,
    output: 'plain',
    inputSchema: browser_wait_for_load_stateSchema,
    async handler(input, ctx) {
      const { waitService } = ctx as BrowserCtx;
      const result = await waitService.waitFor({
        target: { kind: 'load', state: input.state },
        timeoutMs: input.timeoutMs,
      });
      return result;
    },
  });

  // ── browser.batch ───────────────────────────────────────────────────────────

  registry.register({
    name: 'browser.batch',
    description:
      'Execute multiple browser/page tool calls in sequence. Stops on first failure if bail=true.',
    category: 'navigate',
    risk: 'page_action',
    requiresApproval: false,
    output: 'plain',
    inputSchema: browser_batchSchema,
    async handler(input, ctx) {
      const { toolRegistry } = ctx as BrowserCtx;
      const maxCommands = input.maxCommands ?? 20;
      const bail = input.bail ?? true;

      const commands = input.commands.slice(0, maxCommands);
      const results: Array<{
        label?: string;
        tool: string;
        result: import('./ToolRegistry.js').ToolRunResult;
      }> = [];

      for (const cmd of commands) {
        // Spec §18.5: disallow eval/network/state/download/upload inside batch
        const tool = toolRegistry.get(cmd.tool);
        if (!tool) {
          const res = { ok: false as const, error: 'tool_not_found' };
          results.push({ label: cmd.label, tool: cmd.tool, result: res });
          if (bail) break;
          continue;
        }

        const blockedCategories = new Set(['eval', 'network', 'state', 'download', 'upload']);
        if (blockedCategories.has(tool.category)) {
          const res = { ok: false as const, error: 'denied_by_policy' };
          results.push({ label: cmd.label, tool: cmd.tool, result: res });
          if (bail) break;
          continue;
        }

        // Run through registry (enforces all policy/schema/boundary)
        const result = await toolRegistry.run(cmd.tool, cmd.args, ctx);
        results.push({ label: cmd.label, tool: cmd.tool, result });

        if (!result.ok && bail) break;
      }

      const allOk = results.every((r) => r.result.ok);
      return { ok: allOk, results };
    },
  });
}
