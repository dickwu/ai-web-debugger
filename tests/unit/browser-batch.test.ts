/**
 * Unit tests for browser.batch tool.
 * Tests: runs through registry, deny propagates, bail behavior, blocked categories.
 */

import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { ToolRegistry } from '@main/tools/ToolRegistry';
import { ActionPolicy } from '@main/security/ActionPolicy';
import { ApprovalPolicy } from '@main/security/ApprovalPolicy';
import { ContentBoundaryWrapper } from '@main/security/ContentBoundaryWrapper';
import { SecretScanner } from '@main/security/SecretScanner';
import { registerBrowserTools } from '@main/tools/BrowserTools';
import type { BrowserManager } from '@main/browser/BrowserManager';
import type { WaitService } from '@main/wait/WaitService';
import type { DomainAllowlist } from '@main/security/DomainAllowlist';

// ─── Test registry setup ──────────────────────────────────────────────────────

function makeBaseRegistry() {
  const registry = new ToolRegistry();
  registry.configure({
    actionPolicy: new ActionPolicy(),
    approvalPolicy: new ApprovalPolicy(),
    contentBoundary: new ContentBoundaryWrapper(),
    secretScanner: new SecretScanner(),
    sessionId: 'test',
  });
  return registry;
}

/** Register a simple get tool that always succeeds. */
function registerSuccessGetTool(registry: ToolRegistry, name: string, value = 'ok') {
  registry.register({
    name,
    description: '',
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'plain',
    inputSchema: z.object({}),
    handler: async () => ({ result: value }),
  });
}

/** Register a simple get tool that always fails. */
function registerFailGetTool(registry: ToolRegistry, name: string) {
  registry.register({
    name,
    description: '',
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'plain',
    inputSchema: z.object({}),
    handler: async () => {
      throw new Error('handler_failed');
    },
  });
}

/** Register a tool in a blocked-in-batch category (eval). */
function registerEvalTool(registry: ToolRegistry, name: string) {
  registry.register({
    name,
    description: '',
    category: 'eval',  // denied by default policy anyway
    risk: 'unsafe_js',
    requiresApproval: false,
    output: 'plain',
    inputSchema: z.object({}),
    handler: async () => ({ result: 'eval_ran' }),
  });
}

/** Register a navigate tool (allowed by policy). */
function registerNavigateTool(registry: ToolRegistry, name: string, value = 'navigated') {
  registry.register({
    name,
    description: '',
    category: 'navigate',
    risk: 'page_action',
    requiresApproval: false,
    output: 'plain',
    inputSchema: z.object({}),
    handler: async () => ({ result: value }),
  });
}

// ─── Batch tool context builder ───────────────────────────────────────────────

function makeBatchCtx(registry: ToolRegistry) {
  const mockBrowserManager = {
    navigate: vi.fn(),
    back: vi.fn().mockReturnValue(false),
    forward: vi.fn().mockReturnValue(false),
    reload: vi.fn(),
    stop: vi.fn(),
    getState: undefined,
  } as unknown as BrowserManager;

  const mockWaitService = {
    waitFor: vi.fn().mockResolvedValue({ ok: true, elapsedMs: 0, matchedAt: new Date().toISOString() }),
  } as unknown as WaitService;

  const mockDomainAllowlist = {
    checkMainNav: vi.fn().mockReturnValue(true),
  } as unknown as DomainAllowlist;

  return {
    browserManager: mockBrowserManager,
    waitService: mockWaitService,
    domainAllowlist: mockDomainAllowlist,
    toolRegistry: registry,
  };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('browser.batch', () => {
  it('runs all commands and returns results array', async () => {
    const registry = makeBaseRegistry();
    registerBrowserTools(registry);
    registerSuccessGetTool(registry, 'tool.a', 'result_a');
    registerSuccessGetTool(registry, 'tool.b', 'result_b');

    const ctx = makeBatchCtx(registry);

    const result = await registry.run(
      'browser.batch',
      {
        commands: [
          { tool: 'tool.a', args: {} },
          { tool: 'tool.b', args: {} },
        ],
      },
      ctx,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const batch = result.value as {
        ok: boolean;
        results: Array<{ tool: string; result: { ok: boolean } }>;
      };
      expect(batch.results).toHaveLength(2);
      expect(batch.results[0]?.tool).toBe('tool.a');
      expect(batch.results[1]?.tool).toBe('tool.b');
      expect(batch.results[0]?.result.ok).toBe(true);
      expect(batch.results[1]?.result.ok).toBe(true);
    }
  });

  it('returns tool_not_found for unknown sub-tool', async () => {
    const registry = makeBaseRegistry();
    registerBrowserTools(registry);

    const ctx = makeBatchCtx(registry);

    const result = await registry.run(
      'browser.batch',
      {
        commands: [{ tool: 'unknown.tool', args: {} }],
        bail: false,
      },
      ctx,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const batch = result.value as {
        results: Array<{ tool: string; result: { ok: boolean; error: string } }>;
      };
      expect(batch.results[0]?.result.ok).toBe(false);
      expect(batch.results[0]?.result.error).toBe('tool_not_found');
    }
  });

  it('bails on first failure when bail=true', async () => {
    const registry = makeBaseRegistry();
    registerBrowserTools(registry);
    registerFailGetTool(registry, 'fail.tool');
    registerSuccessGetTool(registry, 'after.tool');

    const ctx = makeBatchCtx(registry);

    const result = await registry.run(
      'browser.batch',
      {
        commands: [
          { tool: 'fail.tool', args: {} },
          { tool: 'after.tool', args: {} },
        ],
        bail: true,
      },
      ctx,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const batch = result.value as {
        ok: boolean;
        results: Array<{ tool: string; result: { ok: boolean } }>;
      };
      // Only 1 result — bailed after failure
      expect(batch.results).toHaveLength(1);
      expect(batch.results[0]?.result.ok).toBe(false);
      expect(batch.ok).toBe(false);
    }
  });

  it('continues after failure when bail=false', async () => {
    const registry = makeBaseRegistry();
    registerBrowserTools(registry);
    registerFailGetTool(registry, 'fail2.tool');
    registerSuccessGetTool(registry, 'after2.tool');

    const ctx = makeBatchCtx(registry);

    const result = await registry.run(
      'browser.batch',
      {
        commands: [
          { tool: 'fail2.tool', args: {} },
          { tool: 'after2.tool', args: {} },
        ],
        bail: false,
      },
      ctx,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const batch = result.value as {
        results: Array<{ tool: string; result: { ok: boolean } }>;
      };
      // Both results present
      expect(batch.results).toHaveLength(2);
      expect(batch.results[0]?.result.ok).toBe(false);
      expect(batch.results[1]?.result.ok).toBe(true);
    }
  });

  it('blocks eval-category tools inside batch', async () => {
    const registry = makeBaseRegistry();
    registerBrowserTools(registry);
    registerEvalTool(registry, 'eval.unsafe');

    const ctx = makeBatchCtx(registry);

    const result = await registry.run(
      'browser.batch',
      {
        commands: [{ tool: 'eval.unsafe', args: {} }],
        bail: false,
      },
      ctx,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const batch = result.value as {
        results: Array<{ tool: string; result: { ok: boolean; error: string } }>;
      };
      // eval category is blocked inside batch
      expect(batch.results[0]?.result.ok).toBe(false);
      expect(batch.results[0]?.result.error).toBe('denied_by_policy');
    }
  });

  it('respects maxCommands limit', async () => {
    const registry = makeBaseRegistry();
    registerBrowserTools(registry);
    for (let i = 0; i < 5; i++) {
      registerSuccessGetTool(registry, `tool${i}`, `v${i}`);
    }

    const ctx = makeBatchCtx(registry);

    const result = await registry.run(
      'browser.batch',
      {
        commands: [
          { tool: 'tool0', args: {} },
          { tool: 'tool1', args: {} },
          { tool: 'tool2', args: {} },
          { tool: 'tool3', args: {} },
          { tool: 'tool4', args: {} },
        ],
        maxCommands: 3,
        bail: false,
      },
      ctx,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const batch = result.value as {
        results: Array<unknown>;
      };
      // Only first 3 commands run
      expect(batch.results).toHaveLength(3);
    }
  });

  it('labels are preserved in results', async () => {
    const registry = makeBaseRegistry();
    registerBrowserTools(registry);
    registerSuccessGetTool(registry, 'labeled.tool');

    const ctx = makeBatchCtx(registry);

    const result = await registry.run(
      'browser.batch',
      {
        commands: [
          { tool: 'labeled.tool', args: {}, label: 'step_1' },
        ],
      },
      ctx,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const batch = result.value as {
        results: Array<{ label?: string }>;
      };
      expect(batch.results[0]?.label).toBe('step_1');
    }
  });

  it('runs navigate tools (allowed category) inside batch', async () => {
    const registry = makeBaseRegistry();
    registerBrowserTools(registry);
    registerNavigateTool(registry, 'nav.tool');

    const ctx = makeBatchCtx(registry);

    const result = await registry.run(
      'browser.batch',
      {
        commands: [{ tool: 'nav.tool', args: {} }],
      },
      ctx,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const batch = result.value as {
        results: Array<{ result: { ok: boolean } }>;
      };
      expect(batch.results[0]?.result.ok).toBe(true);
    }
  });
});
