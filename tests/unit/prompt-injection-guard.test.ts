/**
 * Unit tests for PromptInjectionGuard.
 * Tests: boundary wrapping, nonce integrity, evidence ref extraction.
 */

import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { PromptInjectionGuard } from '@main/agent/PromptInjectionGuard';
import { ContentBoundaryWrapper } from '@main/security/ContentBoundaryWrapper';
import { ToolRegistry } from '@main/tools/ToolRegistry';
import { ActionPolicy } from '@main/security/ActionPolicy';
import { ApprovalPolicy } from '@main/security/ApprovalPolicy';
import { SecretScanner } from '@main/security/SecretScanner';

const TEST_NONCE = 'testnonce12345678testnonceabcdef';

function makeGuard() {
  const boundary = new ContentBoundaryWrapper();
  boundary.setRunNonce(TEST_NONCE);
  return { guard: new PromptInjectionGuard(boundary), boundary };
}

function makeRegistry() {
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

function registerPlainTool(registry: ToolRegistry, name: string) {
  registry.register({
    name,
    description: 'plain tool',
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'plain',
    inputSchema: z.object({}),
    handler: async () => ({}),
  });
}

function registerPageDataTool(registry: ToolRegistry, name: string) {
  registry.register({
    name,
    description: 'page data tool',
    category: 'snapshot',
    risk: 'read',
    requiresApproval: false,
    output: 'page-data',
    inputSchema: z.object({}),
    handler: async () => ({}),
  });
}

describe('PromptInjectionGuard', () => {
  describe('wrapToolResult — plain tools', () => {
    it('returns string value unchanged for plain tool', () => {
      const { guard } = makeGuard();
      const registry = makeRegistry();
      registerPlainTool(registry, 'plain.tool');

      const result = guard.wrapToolResult('plain.tool', 'hello', registry);
      expect(result).toBe('hello');
    });

    it('JSON-stringifies non-string value for plain tool', () => {
      const { guard } = makeGuard();
      const registry = makeRegistry();
      registerPlainTool(registry, 'plain.tool');

      const result = guard.wrapToolResult('plain.tool', { foo: 'bar' }, registry);
      expect(result).toBe('{"foo":"bar"}');
    });

    it('handles unknown tool name as plain', () => {
      const { guard } = makeGuard();
      const registry = makeRegistry();
      const result = guard.wrapToolResult('unknown.tool', { x: 1 }, registry);
      expect(result).toBe('{"x":1}');
    });
  });

  describe('wrapToolResult — page-data tools', () => {
    it('wraps already-BoundaryWrapped value in text sentinels', () => {
      const { guard } = makeGuard();
      const registry = makeRegistry();
      registerPageDataTool(registry, 'page.snap');

      const boundaryWrapped = {
        data: { title: 'Test Page' },
        _boundary: {
          nonce: TEST_NONCE,
          origin: 'http://example.com',
          sourceType: 'snapshot' as const,
          capturedAt: '2024-01-01T00:00:00Z',
          trust: 'untrusted_page_content' as const,
        },
      };

      const result = guard.wrapToolResult('page.snap', boundaryWrapped, registry);
      expect(result).toContain('AI_WEB_DEBUGGER_PAGE_CONTENT');
      expect(result).toContain(TEST_NONCE);
      expect(result).toContain('Test Page');
    });

    it('wraps raw (non-BoundaryWrapped) page-data value defensively', () => {
      const { guard } = makeGuard();
      const registry = makeRegistry();
      registerPageDataTool(registry, 'page.snap');

      const result = guard.wrapToolResult('page.snap', { raw: 'data' }, registry);
      expect(result).toContain('AI_WEB_DEBUGGER_PAGE_CONTENT');
      expect(result).toContain('raw');
    });
  });

  describe('verifyNonceIntegrity', () => {
    it('returns true when no boundary headers are present', () => {
      const { guard } = makeGuard();
      const text = 'Plain text with no boundary markers';
      expect(guard.verifyNonceIntegrity(text, TEST_NONCE)).toBe(true);
    });

    it('returns true when expected nonce appears in boundary header', () => {
      const { guard } = makeGuard();
      const text = `--- AI_WEB_DEBUGGER_PAGE_CONTENT nonce=${TEST_NONCE} origin=http://example.com source=snapshot capturedAt=2024-01-01T00:00:00.000Z ---\nsome content\n--- END_AI_WEB_DEBUGGER_PAGE_CONTENT nonce=${TEST_NONCE} ---`;
      expect(guard.verifyNonceIntegrity(text, TEST_NONCE)).toBe(true);
    });

    it('returns false when a different nonce appears in boundary header', () => {
      const { guard } = makeGuard();
      const wrongNonce = 'wrongnonce123456';
      const text = `--- AI_WEB_DEBUGGER_PAGE_CONTENT nonce=${wrongNonce} origin=x source=dom capturedAt=2024-01-01T00:00:00.000Z ---\ndata\n--- END_AI_WEB_DEBUGGER_PAGE_CONTENT nonce=${wrongNonce} ---`;
      expect(guard.verifyNonceIntegrity(text, TEST_NONCE)).toBe(false);
    });
  });

  describe('extractEvidenceRefs', () => {
    it('extracts network request refs', () => {
      const { guard } = makeGuard();
      const text = 'Found failure in network:req_abc123 and network:req_def456';
      const refs = guard.extractEvidenceRefs(text);
      expect(refs).toContain('network:req_abc123');
      expect(refs).toContain('network:req_def456');
    });

    it('extracts console message refs', () => {
      const { guard } = makeGuard();
      const text = 'Error at console:msg_xyz789';
      const refs = guard.extractEvidenceRefs(text);
      expect(refs).toContain('console:msg_xyz789');
    });

    it('extracts dom refs', () => {
      const { guard } = makeGuard();
      const text = 'Element dom:#submit-btn is broken';
      const refs = guard.extractEvidenceRefs(text);
      expect(refs).toContain('dom:#submit-btn');
    });

    it('extracts screenshot refs', () => {
      const { guard } = makeGuard();
      const text = 'See screenshot:s_20240101_123456';
      const refs = guard.extractEvidenceRefs(text);
      expect(refs).toContain('screenshot:s_20240101_123456');
    });

    it('deduplicates repeated refs', () => {
      const { guard } = makeGuard();
      const text = 'network:req_abc network:req_abc network:req_abc';
      const refs = guard.extractEvidenceRefs(text);
      expect(refs.filter((r) => r === 'network:req_abc')).toHaveLength(1);
    });

    it('returns empty array when no refs found', () => {
      const { guard } = makeGuard();
      const refs = guard.extractEvidenceRefs('No evidence here, just plain text.');
      expect(refs).toEqual([]);
    });

    it('extracts mixed ref types from the same text', () => {
      const { guard } = makeGuard();
      const text = [
        '## Diagnosis',
        'Network failure at network:req_aaa causes the page to show an error.',
        'console:msg_bbb confirms the JS exception.',
        'dom:.error-banner is visible.',
        'screenshot:s1 shows the broken state.',
      ].join('\n');
      const refs = guard.extractEvidenceRefs(text);
      expect(refs).toContain('network:req_aaa');
      expect(refs).toContain('console:msg_bbb');
      expect(refs).toContain('dom:.error-banner');
      expect(refs).toContain('screenshot:s1');
    });
  });
});
