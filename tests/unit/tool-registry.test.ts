/**
 * Unit tests for ToolRegistry.
 * Tests: schema validation, deny/confirm/allow paths, output wrapping, error handling.
 */

import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { ToolRegistry } from '@main/tools/ToolRegistry';
import { ActionPolicy } from '@main/security/ActionPolicy';
import { ApprovalPolicy } from '@main/security/ApprovalPolicy';
import { ContentBoundaryWrapper } from '@main/security/ContentBoundaryWrapper';
import { SecretScanner } from '@main/security/SecretScanner';

function makeRegistry() {
  const actionPolicy = new ActionPolicy();
  const approvalPolicy = new ApprovalPolicy();
  const contentBoundary = new ContentBoundaryWrapper();
  contentBoundary.setRunNonce('testnonce00000000testnonce000000');
  const secretScanner = new SecretScanner();

  const registry = new ToolRegistry();
  const events: unknown[] = [];

  registry.configure({
    actionPolicy,
    approvalPolicy,
    contentBoundary,
    secretScanner,
    sessionId: 'test-session',
    onEvent: (e) => events.push(e),
  });

  return { registry, actionPolicy, approvalPolicy, contentBoundary, events };
}

const simpleSchema = z.object({ value: z.string() });

describe('ToolRegistry', () => {
  describe('register / get / list', () => {
    it('registers a tool and retrieves it by name', () => {
      const { registry } = makeRegistry();
      registry.register({
        name: 'test.tool',
        description: 'A test tool',
        category: 'get',
        risk: 'read',
        requiresApproval: false,
        output: 'plain',
        inputSchema: simpleSchema,
        handler: async () => ({ result: 'ok' }),
      });

      const tool = registry.get('test.tool');
      expect(tool).toBeDefined();
      expect(tool?.name).toBe('test.tool');
    });

    it('throws when registering duplicate tool name', () => {
      const { registry } = makeRegistry();
      registry.register({
        name: 'dup.tool',
        description: '',
        category: 'get',
        risk: 'read',
        requiresApproval: false,
        output: 'plain',
        inputSchema: z.object({}),
        handler: async () => ({}),
      });

      expect(() =>
        registry.register({
          name: 'dup.tool',
          description: '',
          category: 'get',
          risk: 'read',
          requiresApproval: false,
          output: 'plain',
          inputSchema: z.object({}),
          handler: async () => ({}),
        }),
      ).toThrow('already registered');
    });

    it('list returns metadata without handler', () => {
      const { registry } = makeRegistry();
      registry.register({
        name: 'meta.tool',
        description: 'Tool for metadata test',
        category: 'snapshot',
        risk: 'read',
        requiresApproval: false,
        output: 'plain',
        inputSchema: z.object({}),
        handler: async () => ({}),
      });

      const list = registry.list();
      const meta = list.find((t) => t.name === 'meta.tool');
      expect(meta).toBeDefined();
      expect(meta?.description).toBe('Tool for metadata test');
      expect(meta?.category).toBe('snapshot');
      expect(meta?.risk).toBe('read');
      // Ensure handler is not exposed
      expect((meta as unknown as Record<string, unknown>)?.handler).toBeUndefined();
    });
  });

  describe('run — tool not found', () => {
    it('returns tool_not_found for unknown tool', async () => {
      const { registry } = makeRegistry();
      const result = await registry.run('nonexistent.tool', {}, {});
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe('tool_not_found');
      }
    });
  });

  describe('run — schema validation', () => {
    it('returns invalid_input when schema fails', async () => {
      const { registry } = makeRegistry();
      registry.register({
        name: 'schema.tool',
        description: '',
        category: 'get',
        risk: 'read',
        requiresApproval: false,
        output: 'plain',
        inputSchema: z.object({ count: z.number().int() }),
        handler: async () => ({}),
      });

      const result = await registry.run('schema.tool', { count: 'not-a-number' }, {});
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe('invalid_input');
        expect(result.issues).toBeTruthy();
      }
    });
  });

  describe('run — action policy', () => {
    it('returns denied_by_policy for denied category', async () => {
      const { registry } = makeRegistry();
      registry.register({
        name: 'eval.tool',
        description: '',
        category: 'eval',  // denied by default policy
        risk: 'unsafe_js',
        requiresApproval: false,
        output: 'plain',
        inputSchema: z.object({}),
        handler: async () => ({}),
      });

      const result = await registry.run('eval.tool', {}, {});
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe('denied_by_policy');
      }
    });

    it('returns ok for allowed category', async () => {
      const { registry } = makeRegistry();
      registry.register({
        name: 'get.tool',
        description: '',
        category: 'get',  // allowed by default
        risk: 'read',
        requiresApproval: false,
        output: 'plain',
        inputSchema: z.object({}),
        handler: async () => ({ data: 'result' }),
      });

      const result = await registry.run('get.tool', {}, {});
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toEqual({ data: 'result' });
      }
    });
  });

  describe('run — approval flow', () => {
    it('returns denied_by_user when user denies confirm request', async () => {
      const { registry, approvalPolicy } = makeRegistry();
      // Auto-deny all approvals
      approvalPolicy.on('approval-request', (payload) => {
        const p = payload as { requestId: string };
        setImmediate(() => approvalPolicy.handleResponse(p.requestId, 'denied'));
      });

      registry.register({
        name: 'click.tool',
        description: '',
        category: 'click',  // confirm by default
        risk: 'page_action',
        requiresApproval: true,
        output: 'plain',
        inputSchema: z.object({}),
        handler: async () => ({ clicked: true }),
      });

      const result = await registry.run('click.tool', {}, {});
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe('denied_by_user');
      }
    });

    it('runs handler when user approves confirm request', async () => {
      const { registry, approvalPolicy } = makeRegistry();
      // Auto-approve all approvals
      approvalPolicy.on('approval-request', (payload) => {
        const p = payload as { requestId: string };
        setImmediate(() => approvalPolicy.handleResponse(p.requestId, 'approved'));
      });

      registry.register({
        name: 'click.approved',
        description: '',
        category: 'click',
        risk: 'page_action',
        requiresApproval: true,
        output: 'plain',
        inputSchema: z.object({}),
        handler: async () => ({ clicked: true }),
      });

      const result = await registry.run('click.approved', {}, {});
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toEqual({ clicked: true });
      }
    });
  });

  describe('run — output wrapping', () => {
    it('wraps page-data outputs with ContentBoundary', async () => {
      const { registry } = makeRegistry();
      registry.register({
        name: 'page.data.tool',
        description: '',
        category: 'snapshot',
        risk: 'read',
        requiresApproval: false,
        output: 'page-data',
        inputSchema: z.object({}),
        handler: async () => ({ elements: [1, 2, 3] }),
      });

      const result = await registry.run('page.data.tool', {}, {});
      expect(result.ok).toBe(true);
      if (result.ok) {
        const wrapped = result.value as {
          data: unknown;
          _boundary: { nonce: string; trust: string };
        };
        expect(wrapped._boundary).toBeDefined();
        expect(wrapped._boundary.trust).toBe('untrusted_page_content');
        expect(wrapped._boundary.nonce).toBe('testnonce00000000testnonce000000');
        expect(wrapped.data).toEqual({ elements: [1, 2, 3] });
      }
    });

    it('does not wrap plain outputs', async () => {
      const { registry } = makeRegistry();
      registry.register({
        name: 'plain.tool',
        description: '',
        category: 'get',
        risk: 'read',
        requiresApproval: false,
        output: 'plain',
        inputSchema: z.object({}),
        handler: async () => ({ status: 'ok' }),
      });

      const result = await registry.run('plain.tool', {}, {});
      expect(result.ok).toBe(true);
      if (result.ok) {
        const val = result.value as Record<string, unknown>;
        expect(val._boundary).toBeUndefined();
        expect(val.status).toBe('ok');
      }
    });
  });

  describe('run — handler error', () => {
    it('returns handler_error when handler throws', async () => {
      const { registry } = makeRegistry();
      registry.register({
        name: 'throw.tool',
        description: '',
        category: 'get',
        risk: 'read',
        requiresApproval: false,
        output: 'plain',
        inputSchema: z.object({}),
        handler: async () => {
          throw new Error('something went wrong');
        },
      });

      const result = await registry.run('throw.tool', {}, {});
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe('handler_error');
        expect(String(result.details)).toContain('something went wrong');
      }
    });
  });

  describe('run — activity events', () => {
    it('emits tool_call and tool_result events for successful run', async () => {
      const { registry, events } = makeRegistry();
      registry.register({
        name: 'event.tool',
        description: '',
        category: 'get',
        risk: 'read',
        requiresApproval: false,
        output: 'plain',
        inputSchema: z.object({}),
        handler: async () => ({ done: true }),
      });

      await registry.run('event.tool', {}, {});
      const types = (events as Array<{ type: string }>).map((e) => e.type);
      expect(types).toContain('tool_call');
      expect(types).toContain('tool_result');
    });
  });
});
