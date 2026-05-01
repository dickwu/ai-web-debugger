/**
 * Unit tests for LocatorResolver.
 * - Mock cdpSend to simulate node-not-found vs found
 * - Staleness detection on bounds drift
 */

import { describe, it, expect, vi } from 'vitest';
import { LocatorResolver } from '@main/refs/LocatorResolver';
import type { ElementRefRecord } from '@shared/types';

function makeRecord(overrides?: Partial<ElementRefRecord>): ElementRefRecord {
  return {
    ref: '@e1' as const,
    snapshotId: 'snap-1',
    elementId: 'uuid-1',
    selector: '#btn-submit',
    role: 'button',
    tagName: 'button',
    name: 'Submit',
    confidence: 'high',
    source: 'dom',
    bounds: { x: 10, y: 20, width: 100, height: 30 },
    ...overrides,
  };
}

describe('LocatorResolver', () => {
  describe('resolveByRef — no CDP', () => {
    it('returns ok with selector when no CDP client and selector exists', async () => {
      const resolver = new LocatorResolver(undefined);
      const rec = makeRecord();
      const result = await resolver.resolveByRef(rec);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.selector).toBe('#btn-submit');
    });

    it('returns not_found when no CDP and no selector', async () => {
      const resolver = new LocatorResolver(undefined);
      const rec = makeRecord({ selector: undefined });
      const result = await resolver.resolveByRef(rec);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('not_found');
    });
  });

  describe('resolveByRef — with CDP backendNodeId', () => {
    it('returns ok with objectId when DOM.resolveNode succeeds and bounds are stable', async () => {
      const stableBounds = { x: 10, y: 20, width: 100, height: 30 };
      const cdpSend = vi.fn().mockImplementation((method: string) => {
        if (method === 'DOM.resolveNode') {
          return Promise.resolve({ object: { objectId: 'obj-1', type: 'object' } });
        }
        if (method === 'Runtime.callFunctionOn') {
          return Promise.resolve({ result: { value: stableBounds } });
        }
        return Promise.resolve({});
      });

      const resolver = new LocatorResolver(cdpSend);
      const rec = makeRecord({ backendNodeId: 42 });
      const result = await resolver.resolveByRef(rec);

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.objectId).toBe('obj-1');
        expect(result.backendNodeId).toBe(42);
      }
    });

    it('returns stale_ref when bounds drift > 50%', async () => {
      // Original: 100x30 area = 3000; Fresh: 10x3 area = 30 → >50% drift
      const driftedBounds = { x: 100, y: 200, width: 10, height: 3 };
      const cdpSend = vi.fn().mockImplementation((method: string) => {
        if (method === 'DOM.resolveNode') {
          return Promise.resolve({ object: { objectId: 'obj-1', type: 'object' } });
        }
        if (method === 'Runtime.callFunctionOn') {
          return Promise.resolve({ result: { value: driftedBounds } });
        }
        return Promise.resolve({});
      });

      const resolver = new LocatorResolver(cdpSend);
      const rec = makeRecord({ backendNodeId: 42 });
      const result = await resolver.resolveByRef(rec);

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('stale_ref');
    });

    it('falls back to selector when DOM.resolveNode throws', async () => {
      const cdpSend = vi.fn().mockImplementation((method: string) => {
        if (method === 'DOM.resolveNode') {
          return Promise.reject(new Error('Node not found'));
        }
        if (method === 'Runtime.evaluate') {
          return Promise.resolve({ result: { value: true, type: 'boolean' } });
        }
        return Promise.resolve({});
      });

      const resolver = new LocatorResolver(cdpSend);
      const rec = makeRecord({ backendNodeId: 99 });
      const result = await resolver.resolveByRef(rec);

      expect(result.ok).toBe(true);
      if (result.ok) expect(result.selector).toBe('#btn-submit');
    });

    it('returns not_found when both backendNodeId and selector fail', async () => {
      const cdpSend = vi.fn().mockImplementation((method: string) => {
        if (method === 'DOM.resolveNode') {
          return Promise.reject(new Error('Node not found'));
        }
        if (method === 'Runtime.evaluate') {
          return Promise.resolve({ result: { value: null, type: 'object' } });
        }
        return Promise.resolve({});
      });

      const resolver = new LocatorResolver(cdpSend);
      const rec = makeRecord({ backendNodeId: 99 });
      const result = await resolver.resolveByRef(rec);

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('not_found');
    });
  });

  describe('findBy', () => {
    it('returns CDP not available error without cdpSend', async () => {
      const resolver = new LocatorResolver(undefined);
      const result = await resolver.findBy({ by: 'role', value: 'button' });
      expect(result.found).toBe(false);
      expect(result.error).toContain('CDP not available');
    });

    it('returns found elements from cdpSend response', async () => {
      const mockEl = {
        id: 'btn1', tagName: 'button', role: 'button',
        name: 'Submit', text: 'Submit', placeholder: '', href: '', type: 'submit',
        selector: '#btn1', visible: true,
        bounds: { x: 0, y: 0, width: 80, height: 32 },
      };
      const cdpSend = vi.fn().mockResolvedValue({
        result: { type: 'object', value: { found: true, elements: [mockEl] } },
      });

      const resolver = new LocatorResolver(cdpSend);
      const result = await resolver.findBy({ by: 'role', value: 'button', timeoutMs: 500 });

      expect(result.found).toBe(true);
      expect(result.element).toBeDefined();
    });

    it('returns found:false when CDP returns empty elements', async () => {
      const cdpSend = vi.fn().mockResolvedValue({
        result: { type: 'object', value: { found: false, elements: [] } },
      });

      const resolver = new LocatorResolver(cdpSend);
      const result = await resolver.findBy({ by: 'text', value: 'nonexistent', timeoutMs: 100 });

      expect(result.found).toBe(false);
    });

    it('returns error on CDP exception', async () => {
      const cdpSend = vi.fn().mockResolvedValue({
        result: { type: 'undefined' },
        exceptionDetails: { text: 'SyntaxError: unexpected token' },
      });

      const resolver = new LocatorResolver(cdpSend);
      const result = await resolver.findBy({ by: 'selector', value: '##invalid' });

      expect(result.found).toBe(false);
      expect(result.error).toBeTruthy();
    });
  });
});
