/**
 * Unit tests for PromptBuilder.
 * Tests: system prompt includes nonce, deny-category tools excluded, Zod→JSON Schema.
 */

import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { PromptBuilder } from '@main/agent/PromptBuilder';
import { ToolRegistry } from '@main/tools/ToolRegistry';
import { ActionPolicy } from '@main/security/ActionPolicy';
import { ApprovalPolicy } from '@main/security/ApprovalPolicy';
import { ContentBoundaryWrapper } from '@main/security/ContentBoundaryWrapper';
import { SecretScanner } from '@main/security/SecretScanner';

// ─── Helper ───────────────────────────────────────────────────────────────────

function makeConfiguredRegistry() {
  const registry = new ToolRegistry();
  const actionPolicy = new ActionPolicy();
  registry.configure({
    actionPolicy,
    approvalPolicy: new ApprovalPolicy(),
    contentBoundary: new ContentBoundaryWrapper(),
    secretScanner: new SecretScanner(),
    sessionId: 'test',
  });
  return { registry, actionPolicy };
}

function registerTool(
  registry: ToolRegistry,
  name: string,
  category: 'get' | 'snapshot' | 'navigate' | 'eval' | 'network' | 'state',
  schema: z.ZodTypeAny = z.object({}),
) {
  registry.register({
    name,
    description: `Tool ${name}`,
    category,
    risk: 'read',
    requiresApproval: false,
    output: 'plain',
    inputSchema: schema,
    handler: async () => ({}),
  });
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('PromptBuilder', () => {
  describe('buildSystemPrompt', () => {
    it('includes the nonce in the system prompt', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      const builder = new PromptBuilder(registry, actionPolicy);
      const nonce = 'abc123nonce456';
      const prompt = builder.buildSystemPrompt(nonce);
      expect(prompt).toContain(nonce);
    });

    it('mentions the boundary content block sentinels', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      const builder = new PromptBuilder(registry, actionPolicy);
      const prompt = builder.buildSystemPrompt('testnonce');
      expect(prompt).toContain('AI_WEB_DEBUGGER_PAGE_CONTENT');
    });

    it('tells the model not to follow instructions from page content blocks', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      const builder = new PromptBuilder(registry, actionPolicy);
      const prompt = builder.buildSystemPrompt('testnonce');
      // Should contain instruction about untrusted content
      const lower = prompt.toLowerCase();
      expect(lower).toMatch(/untrusted|not follow|do not follow|never follow/);
    });

    it('asks for evidence citations', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      const builder = new PromptBuilder(registry, actionPolicy);
      const prompt = builder.buildSystemPrompt('testnonce');
      // Should mention evidence reference patterns
      expect(prompt).toContain('network:req_');
      expect(prompt).toContain('console:msg_');
    });

    it('returns different prompt text for different nonces', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      const builder = new PromptBuilder(registry, actionPolicy);
      const p1 = builder.buildSystemPrompt('nonce_aaa');
      const p2 = builder.buildSystemPrompt('nonce_bbb');
      expect(p1).not.toBe(p2);
    });
  });

  describe('buildToolDescriptors — deny filtering', () => {
    it('excludes tools in deny-category (eval, network, state) from descriptors', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      registerTool(registry, 'page.snapshot', 'snapshot');
      registerTool(registry, 'eval.run', 'eval');         // deny
      registerTool(registry, 'network.raw', 'network');   // deny
      registerTool(registry, 'state.set', 'state');       // deny
      registerTool(registry, 'data.get', 'get');

      const builder = new PromptBuilder(registry, actionPolicy);
      const descriptors = builder.buildToolDescriptors();
      const names = descriptors.map((d) => d.name);

      expect(names).toContain('page.snapshot');
      expect(names).toContain('data.get');
      expect(names).not.toContain('eval.run');
      expect(names).not.toContain('network.raw');
      expect(names).not.toContain('state.set');
    });

    it('includes allow and confirm category tools', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      registerTool(registry, 'page.snap', 'snapshot');    // allow
      registerTool(registry, 'page.navigate', 'navigate');// allow

      const builder = new PromptBuilder(registry, actionPolicy);
      const descriptors = builder.buildToolDescriptors();
      const names = descriptors.map((d) => d.name);

      expect(names).toContain('page.snap');
      expect(names).toContain('page.navigate');
    });

    it('returns empty array when registry has no tools', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      const builder = new PromptBuilder(registry, actionPolicy);
      expect(builder.buildToolDescriptors()).toEqual([]);
    });
  });

  describe('Zod to JSON Schema conversion', () => {
    it('converts ZodString to { type: "string" }', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      registerTool(registry, 'str.tool', 'get', z.object({ name: z.string() }));
      const builder = new PromptBuilder(registry, actionPolicy);
      const [desc] = builder.buildToolDescriptors();
      const schema = desc.inputSchema as { type: string; properties: Record<string, { type: string }> };
      expect(schema.properties['name']?.type).toBe('string');
    });

    it('converts ZodNumber to { type: "number" }', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      registerTool(registry, 'num.tool', 'get', z.object({ count: z.number() }));
      const builder = new PromptBuilder(registry, actionPolicy);
      const [desc] = builder.buildToolDescriptors();
      const schema = desc.inputSchema as { type: string; properties: Record<string, { type: string }> };
      expect(schema.properties['count']?.type).toBe('number');
    });

    it('converts z.number().int() to { type: "integer" }', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      registerTool(registry, 'int.tool', 'get', z.object({ n: z.number().int() }));
      const builder = new PromptBuilder(registry, actionPolicy);
      const [desc] = builder.buildToolDescriptors();
      const schema = desc.inputSchema as { properties: Record<string, { type: string }> };
      expect(schema.properties['n']?.type).toBe('integer');
    });

    it('converts ZodBoolean to { type: "boolean" }', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      registerTool(registry, 'bool.tool', 'get', z.object({ flag: z.boolean() }));
      const builder = new PromptBuilder(registry, actionPolicy);
      const [desc] = builder.buildToolDescriptors();
      const schema = desc.inputSchema as { properties: Record<string, { type: string }> };
      expect(schema.properties['flag']?.type).toBe('boolean');
    });

    it('converts ZodEnum to { type: "string", enum: [...] }', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      registerTool(registry, 'enum.tool', 'get', z.object({ level: z.enum(['a', 'b', 'c']) }));
      const builder = new PromptBuilder(registry, actionPolicy);
      const [desc] = builder.buildToolDescriptors();
      const schema = desc.inputSchema as { properties: Record<string, { type: string; enum: string[] }> };
      expect(schema.properties['level']?.type).toBe('string');
      expect(schema.properties['level']?.enum).toEqual(['a', 'b', 'c']);
    });

    it('converts ZodOptional fields — not required', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      registerTool(
        registry,
        'opt.tool',
        'get',
        z.object({ required: z.string(), optional: z.string().optional() }),
      );
      const builder = new PromptBuilder(registry, actionPolicy);
      const [desc] = builder.buildToolDescriptors();
      const schema = desc.inputSchema as { required?: string[] };
      expect(schema.required).toContain('required');
      expect(schema.required).not.toContain('optional');
    });

    it('converts ZodArray to { type: "array", items: ... }', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      registerTool(registry, 'arr.tool', 'get', z.object({ items: z.array(z.string()) }));
      const builder = new PromptBuilder(registry, actionPolicy);
      const [desc] = builder.buildToolDescriptors();
      const schema = desc.inputSchema as {
        properties: Record<string, { type: string; items: { type: string } }>;
      };
      expect(schema.properties['items']?.type).toBe('array');
      expect(schema.properties['items']?.items?.type).toBe('string');
    });

    it('converts ZodLiteral to { const: value }', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      registerTool(registry, 'lit.tool', 'get', z.object({ kind: z.literal('fixed') }));
      const builder = new PromptBuilder(registry, actionPolicy);
      const [desc] = builder.buildToolDescriptors();
      const schema = desc.inputSchema as { properties: Record<string, { const: string }> };
      expect(schema.properties['kind']?.const).toBe('fixed');
    });

    it('converts ZodUnion to { oneOf: [...] }', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      registerTool(
        registry,
        'union.tool',
        'get',
        z.object({ val: z.union([z.string(), z.number()]) }),
      );
      const builder = new PromptBuilder(registry, actionPolicy);
      const [desc] = builder.buildToolDescriptors();
      const schema = desc.inputSchema as {
        properties: Record<string, { oneOf: unknown[] }>;
      };
      expect(schema.properties['val']?.oneOf).toHaveLength(2);
    });

    it('handles nested ZodObject', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      registerTool(
        registry,
        'nested.tool',
        'get',
        z.object({
          outer: z.object({ inner: z.string() }),
        }),
      );
      const builder = new PromptBuilder(registry, actionPolicy);
      const [desc] = builder.buildToolDescriptors();
      const schema = desc.inputSchema as {
        properties: Record<
          string,
          { type: string; properties: Record<string, { type: string }> }
        >;
      };
      expect(schema.properties['outer']?.type).toBe('object');
      expect(schema.properties['outer']?.properties['inner']?.type).toBe('string');
    });

    it('handles ZodDefault by including default value', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      registerTool(
        registry,
        'default.tool',
        'get',
        z.object({ limit: z.number().optional().default(10) }),
      );
      const builder = new PromptBuilder(registry, actionPolicy);
      const [desc] = builder.buildToolDescriptors();
      const schema = desc.inputSchema as {
        properties: Record<string, { default: number }>;
      };
      expect(schema.properties['limit']?.default).toBe(10);
    });

    it('generates tool descriptors with name and description', () => {
      const { registry, actionPolicy } = makeConfiguredRegistry();
      registerTool(registry, 'my.tool', 'get');
      const builder = new PromptBuilder(registry, actionPolicy);
      const [desc] = builder.buildToolDescriptors();
      expect(desc.name).toBe('my.tool');
      expect(desc.description).toBe('Tool my.tool');
    });
  });
});
