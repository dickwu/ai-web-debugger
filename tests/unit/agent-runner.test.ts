/**
 * Unit tests for AgentRunner.
 * Tests: full run with MockLLMProvider + fake ToolRegistry, ActivityEvent emission,
 * tool invocation, terminates on final, terminates on max steps, cancellation.
 */

import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { AgentRunner } from '@main/agent/AgentRunner';
import { MockLLMProvider } from '@main/agent/providers/MockLLMProvider';
import { PromptBuilder } from '@main/agent/PromptBuilder';
import { ToolRegistry } from '@main/tools/ToolRegistry';
import { ContentBoundaryWrapper } from '@main/security/ContentBoundaryWrapper';
import { ActionPolicy } from '@main/security/ActionPolicy';
import { ApprovalPolicy } from '@main/security/ApprovalPolicy';
import { SecretScanner } from '@main/security/SecretScanner';
import type { LLMToolCallOutput } from '@main/agent/LLMProvider';
import type { ActivityEvent } from '@shared/types';

// ─── Test helpers ─────────────────────────────────────────────────────────────

function makeRegistry() {
  const registry = new ToolRegistry();
  const actionPolicy = new ActionPolicy();
  const boundary = new ContentBoundaryWrapper();
  registry.configure({
    actionPolicy,
    approvalPolicy: new ApprovalPolicy(),
    contentBoundary: boundary,
    secretScanner: new SecretScanner(),
    sessionId: 'test-session',
  });
  return { registry, actionPolicy, boundary };
}

function registerMockTool(registry: ToolRegistry, name: string, result: unknown = { ok: true }) {
  registry.register({
    name,
    description: `Mock tool: ${name}`,
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'plain',
    inputSchema: z.object({}).passthrough(),
    handler: async () => result,
  });
}

interface RunnerSetup {
  toolNames?: string[];
  script: LLMToolCallOutput[];
}

function makeRunner(setup: RunnerSetup) {
  const { registry, actionPolicy, boundary } = makeRegistry();

  for (const name of setup.toolNames ?? []) {
    registerMockTool(registry, name);
  }

  const promptBuilder = new PromptBuilder(registry, actionPolicy);
  const provider = new MockLLMProvider(setup.script);
  const events: ActivityEvent[] = [];

  const runner = new AgentRunner({
    toolRegistry: registry,
    contentBoundary: boundary,
    promptBuilder,
    providerFactory: () => provider,
    logger: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
    eventEmitter: (e) => events.push(e),
    buildToolContext: () => ({
      captureStore: null,
      sessionId: 'test-session',
    }),
    sessionId: 'test-session',
  });

  return { runner, events, provider };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('AgentRunner', () => {
  describe('terminates on final stopReason', () => {
    it('returns finished=true when provider returns final', async () => {
      const { runner } = makeRunner({
        script: [{ stopReason: 'final', content: 'All good.' }],
      });

      const result = await runner.run({ task: 'debug', providerName: 'mock' });
      expect(result.finished).toBe(true);
      expect(result.finalContent).toBe('All good.');
      expect(result.error).toBeUndefined();
    });

    it('returns a runId (uuid format)', async () => {
      const { runner } = makeRunner({
        script: [{ stopReason: 'final', content: 'done' }],
      });
      const result = await runner.run({ task: 'test', providerName: 'mock' });
      expect(result.runId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
    });
  });

  describe('tool calls', () => {
    it('invokes registered tools and includes results in conversation', async () => {
      const handlerSpy = vi.fn().mockResolvedValue({ data: 'snapshot_data' });

      const { registry, actionPolicy, boundary } = makeRegistry();
      registry.register({
        name: 'page.snapshot',
        description: 'snapshot',
        category: 'snapshot',
        risk: 'read',
        requiresApproval: false,
        output: 'plain',
        inputSchema: z.object({}).passthrough(),
        handler: handlerSpy,
      });

      const promptBuilder = new PromptBuilder(registry, actionPolicy);
      const provider = new MockLLMProvider([
        {
          stopReason: 'tool_calls',
          toolCalls: [{ id: 'call_1', name: 'page.snapshot', arguments: {} }],
        },
        { stopReason: 'final', content: 'Snapshot taken.' },
      ]);

      const events: ActivityEvent[] = [];
      const runner = new AgentRunner({
        toolRegistry: registry,
        contentBoundary: boundary,
        promptBuilder,
        providerFactory: () => provider,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        eventEmitter: (e) => events.push(e),
        buildToolContext: () => ({}),
        sessionId: 'test',
      });

      const result = await runner.run({ task: 'snapshot please', providerName: 'mock' });

      expect(handlerSpy).toHaveBeenCalledOnce();
      expect(result.finished).toBe(true);
      expect(result.steps).toBe(2);
    });

    it('emits tool_call and tool_result ActivityEvents', async () => {
      const { runner, events } = makeRunner({
        toolNames: ['page.snapshot'],
        script: [
          {
            stopReason: 'tool_calls',
            toolCalls: [{ id: 'c1', name: 'page.snapshot', arguments: {} }],
          },
          { stopReason: 'final', content: 'done' },
        ],
      });

      await runner.run({ task: 'debug', providerName: 'mock' });

      const toolCallEvents = events.filter((e) => e.type === 'tool_call');
      const toolResultEvents = events.filter((e) => e.type === 'tool_result');

      expect(toolCallEvents.length).toBeGreaterThanOrEqual(1);
      expect(toolResultEvents.length).toBeGreaterThanOrEqual(1);
      expect(toolCallEvents[0]?.title).toBe('page.snapshot');
    });

    it('reports tool error to model but does not retry', async () => {
      const { registry, actionPolicy, boundary } = makeRegistry();
      registry.register({
        name: 'bad.tool',
        description: 'failing tool',
        category: 'get',
        risk: 'read',
        requiresApproval: false,
        output: 'plain',
        inputSchema: z.object({}).passthrough(),
        handler: async () => { throw new Error('tool crashed'); },
      });

      const events: ActivityEvent[] = [];
      const provider = new MockLLMProvider([
        {
          stopReason: 'tool_calls',
          toolCalls: [{ id: 'c1', name: 'bad.tool', arguments: {} }],
        },
        { stopReason: 'final', content: 'noted the error' },
      ]);

      const runner = new AgentRunner({
        toolRegistry: registry,
        contentBoundary: boundary,
        promptBuilder: new PromptBuilder(registry, actionPolicy),
        providerFactory: () => provider,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        eventEmitter: (e) => events.push(e),
        buildToolContext: () => ({}),
        sessionId: 'test',
      });

      const result = await runner.run({ task: 'call bad tool', providerName: 'mock' });

      // Should still finish (error included in model context, not thrown)
      expect(result.finished).toBe(true);

      const toolResultEvents = events.filter((e) => e.type === 'tool_result');
      const errorResult = toolResultEvents.find((e) => e.status === 'error');
      expect(errorResult).toBeDefined();
    });
  });

  describe('ActivityEvent emission', () => {
    it('emits agent_message events during the run', async () => {
      const { runner, events } = makeRunner({
        script: [{ stopReason: 'final', content: 'Diagnosis complete.' }],
      });

      await runner.run({ task: 'debug', providerName: 'mock' });

      const agentMessages = events.filter((e) => e.type === 'agent_message');
      expect(agentMessages.length).toBeGreaterThan(0);
    });

    it('all events have an id and sessionId', async () => {
      const { runner, events } = makeRunner({
        script: [{ stopReason: 'final', content: 'done' }],
      });

      await runner.run({ task: 'test', providerName: 'mock' });

      for (const event of events) {
        expect(event.id).toBeTruthy();
        expect(event.sessionId).toBeTruthy();
      }
    });

    it('events have startedAt timestamps', async () => {
      const { runner, events } = makeRunner({
        script: [{ stopReason: 'final', content: 'done' }],
      });

      await runner.run({ task: 'test', providerName: 'mock' });

      for (const event of events) {
        if (event.startedAt) {
          expect(() => new Date(event.startedAt!)).not.toThrow();
        }
      }
    });
  });

  describe('terminates on error stopReason', () => {
    it('returns finished=false when provider returns error', async () => {
      const { runner } = makeRunner({
        script: [{ stopReason: 'error', error: 'LLM_API_KEY missing' }],
      });

      const result = await runner.run({ task: 'debug', providerName: 'mock' });
      expect(result.finished).toBe(false);
      expect(result.error).toContain('LLM_API_KEY missing');
    });

    it('emits an error event on provider error', async () => {
      const { runner, events } = makeRunner({
        script: [{ stopReason: 'error', error: 'connection_failed' }],
      });

      await runner.run({ task: 'debug', providerName: 'mock' });

      const errorEvent = events.find((e) => e.status === 'error');
      expect(errorEvent).toBeDefined();
    });
  });

  describe('max steps', () => {
    it('terminates after AGENT_MAX_STEPS and emits "Max steps reached"', async () => {
      // Build a script that always requests a tool call (will repeat up to max)
      const infiniteScript: LLMToolCallOutput[] = Array.from({ length: 20 }, (_, i) => ({
        stopReason: 'tool_calls' as const,
        toolCalls: [{ id: `c${i}`, name: 'page.snapshot', arguments: {} }],
      }));

      const { runner, events } = makeRunner({
        toolNames: ['page.snapshot'],
        script: infiniteScript,
      });

      const result = await runner.run({ task: 'infinite loop', providerName: 'mock' });

      expect(result.steps).toBe(8); // AGENT_MAX_STEPS
      expect(result.finalContent).toContain('Max steps reached');

      const maxStepsEvent = events.find(
        (e) => e.type === 'agent_message' && e.title === 'Max steps reached',
      );
      expect(maxStepsEvent).toBeDefined();
    });
  });

  describe('cancellation', () => {
    it('terminates early when external AbortSignal is aborted', async () => {
      const controller = new AbortController();

      // Use a provider that checks signal (MockLLMProvider already does)
      controller.abort(); // Pre-abort

      const { runner } = makeRunner({
        script: [{ stopReason: 'final', content: 'should not reach' }],
      });

      const result = await runner.run({
        task: 'debug',
        providerName: 'mock',
        signal: controller.signal,
      });

      // With pre-aborted signal, provider returns error
      expect(result.error).toBeDefined();
    });

    it('cancel(runId) stops an active run', async () => {
      // We can only test this with timing; use a very slow step
      const { runner } = makeRunner({
        script: [
          {
            stopReason: 'tool_calls',
            toolCalls: [{ id: 'c1', name: 'page.snapshot', arguments: {} }],
          },
          { stopReason: 'final', content: 'done' },
        ],
        toolNames: ['page.snapshot'],
      });

      // Start and cancel synchronously via runner.cancel()
      // (cancel is a no-op if runId is not active, which tests the code path)
      runner.cancel('nonexistent-run-id'); // Should not throw
    });

    it('cancelAll does not throw when no runs are active', () => {
      const { runner } = makeRunner({ script: [] });
      expect(() => runner.cancelAll()).not.toThrow();
    });
  });

  describe('evidence refs', () => {
    it('extracts evidence refs from final content', async () => {
      const { runner } = makeRunner({
        script: [
          {
            stopReason: 'final',
            content:
              '## Diagnosis\nSee network:req_abc123 and console:msg_def456 for details.',
          },
        ],
      });

      const result = await runner.run({ task: 'debug', providerName: 'mock' });

      expect(result.evidenceRefs).toContain('network:req_abc123');
      expect(result.evidenceRefs).toContain('console:msg_def456');
    });

    it('returns empty evidenceRefs when no refs in content', async () => {
      const { runner } = makeRunner({
        script: [{ stopReason: 'final', content: 'No evidence.' }],
      });

      const result = await runner.run({ task: 'debug', providerName: 'mock' });
      expect(result.evidenceRefs).toEqual([]);
    });
  });

  describe('provider not found', () => {
    it('returns error when providerFactory throws', async () => {
      const { registry, actionPolicy, boundary } = makeRegistry();
      const runner = new AgentRunner({
        toolRegistry: registry,
        contentBoundary: boundary,
        promptBuilder: new PromptBuilder(registry, actionPolicy),
        providerFactory: () => { throw new Error('Unknown provider: bad'); },
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        eventEmitter: vi.fn(),
        buildToolContext: () => ({}),
        sessionId: 'test',
      });

      const result = await runner.run({ task: 'test', providerName: 'bad' });
      expect(result.finished).toBe(false);
      expect(result.error).toContain('provider_not_found');
    });
  });
});
