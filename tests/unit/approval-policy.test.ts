/**
 * Unit tests for ApprovalPolicy.
 * Spec §18.9 — request→response round-trip, timeout, drain on shutdown.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ApprovalPolicy, APPROVAL_TIMEOUT_MS } from '@main/security/ApprovalPolicy';

describe('ApprovalPolicy', () => {
  let policy: ApprovalPolicy;

  beforeEach(() => {
    policy = new ApprovalPolicy();
  });

  describe('requestApproval', () => {
    it('emits approval-request event with correct payload', async () => {
      const requestPayloads: unknown[] = [];
      policy.on('approval-request', (payload) => {
        requestPayloads.push(payload);
        // Immediately resolve so the test doesn't hang
        policy.handleResponse((payload as { requestId: string }).requestId, 'approved');
      });

      await policy.requestApproval('test.tool', { arg: 1 }, 'click');
      expect(requestPayloads).toHaveLength(1);
      const payload = requestPayloads[0] as {
        requestId: string;
        toolName: string;
        args: unknown;
        category: string;
      };
      expect(payload.toolName).toBe('test.tool');
      expect(payload.args).toEqual({ arg: 1 });
      expect(payload.category).toBe('click');
      expect(payload.requestId).toBeTruthy();
    });

    it('resolves approved when handleResponse called with approved', async () => {
      policy.on('approval-request', (payload) => {
        const p = payload as { requestId: string };
        setImmediate(() => policy.handleResponse(p.requestId, 'approved'));
      });

      const result = await policy.requestApproval('tool', {}, 'fill');
      expect(result.approved).toBe(true);
      expect(result.reason).toBeUndefined();
    });

    it('resolves denied when handleResponse called with denied', async () => {
      policy.on('approval-request', (payload) => {
        const p = payload as { requestId: string };
        setImmediate(() => policy.handleResponse(p.requestId, 'denied'));
      });

      const result = await policy.requestApproval('tool', {}, 'fill');
      expect(result.approved).toBe(false);
      expect(result.reason).toBe('user_denied');
    });

    it('resolves denied with timeout reason after APPROVAL_TIMEOUT_MS', async () => {
      vi.useFakeTimers();

      const promise = policy.requestApproval('tool', {}, 'click');
      // Don't call handleResponse - let it timeout
      vi.advanceTimersByTime(APPROVAL_TIMEOUT_MS + 100);

      const result = await promise;
      expect(result.approved).toBe(false);
      expect(result.reason).toBe('timeout');

      vi.useRealTimers();
    }, 10000);

    it('increments pendingCount while awaiting', async () => {
      let capturedCount = 0;
      policy.on('approval-request', (payload) => {
        // Capture count while the request is pending
        capturedCount = policy.pendingCount;
        // Then resolve it
        setImmediate(() =>
          policy.handleResponse((payload as { requestId: string }).requestId, 'approved'),
        );
      });

      await policy.requestApproval('tool', {}, 'click');
      expect(capturedCount).toBe(1);
      expect(policy.pendingCount).toBe(0);
    });
  });

  describe('handleResponse', () => {
    it('ignores unknown requestId without throwing', () => {
      expect(() => policy.handleResponse('non-existent-id', 'approved')).not.toThrow();
    });

    it('resolves exactly one request per requestId', async () => {
      let requestId = '';
      policy.on('approval-request', (payload) => {
        requestId = (payload as { requestId: string }).requestId;
      });

      const promise = policy.requestApproval('tool', {}, 'click');
      // Duplicate handleResponse call — should be silently ignored
      await new Promise((r) => setImmediate(r));
      policy.handleResponse(requestId, 'approved');
      policy.handleResponse(requestId, 'denied'); // second call ignored

      const result = await promise;
      expect(result.approved).toBe(true);
    });
  });

  describe('drainOnShutdown', () => {
    it('resolves all pending requests as denied:shutdown', async () => {
      const results: Array<{ approved: boolean; reason?: string }> = [];

      policy.on('approval-request', () => {
        // Don't respond — let drain handle it
      });

      const p1 = policy.requestApproval('tool1', {}, 'click').then((r) => results.push(r));
      const p2 = policy.requestApproval('tool2', {}, 'fill').then((r) => results.push(r));

      policy.drainOnShutdown();

      await Promise.all([p1, p2]);

      expect(results).toHaveLength(2);
      for (const r of results) {
        expect(r.approved).toBe(false);
        expect(r.reason).toBe('shutdown');
      }
      expect(policy.pendingCount).toBe(0);
    });
  });
});
