/**
 * Unit tests for ActionPolicy.
 * Spec §18.9 — default policy, custom policy, exhaustive category coverage.
 */

import { describe, it, expect } from 'vitest';
import { ActionPolicy } from '@main/security/ActionPolicy';
import type { ActionCategory } from '@main/security/ActionPolicy';

describe('ActionPolicy', () => {
  describe('default policy', () => {
    const policy = new ActionPolicy();

    it('allows navigate', () => {
      expect(policy.evaluate('navigate')).toBe('allow');
    });

    it('allows snapshot', () => {
      expect(policy.evaluate('snapshot')).toBe('allow');
    });

    it('allows get', () => {
      expect(policy.evaluate('get')).toBe('allow');
    });

    it('allows wait', () => {
      expect(policy.evaluate('wait')).toBe('allow');
    });

    it('allows dialog', () => {
      expect(policy.evaluate('dialog')).toBe('allow');
    });

    it('confirms click', () => {
      expect(policy.evaluate('click')).toBe('confirm');
    });

    it('confirms fill', () => {
      expect(policy.evaluate('fill')).toBe('confirm');
    });

    it('confirms interact', () => {
      expect(policy.evaluate('interact')).toBe('confirm');
    });

    it('confirms eval-readonly', () => {
      expect(policy.evaluate('eval-readonly')).toBe('confirm');
    });

    it('denies eval', () => {
      expect(policy.evaluate('eval')).toBe('deny');
    });

    it('denies network', () => {
      expect(policy.evaluate('network')).toBe('deny');
    });

    it('denies state', () => {
      expect(policy.evaluate('state')).toBe('deny');
    });

    it('denies download', () => {
      expect(policy.evaluate('download')).toBe('deny');
    });

    it('denies upload', () => {
      expect(policy.evaluate('upload')).toBe('deny');
    });

    it('confirms unknown categories (safe default)', () => {
      // Cast to test the unknown path
      expect(policy.evaluate('unknown_category' as ActionCategory)).toBe('confirm');
    });
  });

  describe('custom policy', () => {
    it('overrides to allow everything', () => {
      const policy = new ActionPolicy({
        allow: ['navigate', 'snapshot', 'get', 'wait', 'click', 'fill', 'interact',
                'eval', 'eval-readonly', 'network', 'state', 'download', 'upload', 'dialog'],
        confirm: [],
        deny: [],
      });

      expect(policy.evaluate('eval')).toBe('allow');
      expect(policy.evaluate('download')).toBe('allow');
      expect(policy.evaluate('click')).toBe('allow');
    });

    it('deny takes priority over confirm', () => {
      const policy = new ActionPolicy({
        allow: [],
        confirm: ['click'],
        deny: ['click'],
      });
      // deny wins
      expect(policy.evaluate('click')).toBe('deny');
    });

    it('confirm takes priority over allow', () => {
      const policy = new ActionPolicy({
        allow: ['navigate'],
        confirm: ['navigate'],
        deny: [],
      });
      // confirm wins (deny checked first, then confirm, then allow)
      expect(policy.evaluate('navigate')).toBe('confirm');
    });

    it('custom deny list', () => {
      const policy = new ActionPolicy({
        deny: ['click', 'fill'],
        confirm: [],
        allow: ['navigate', 'snapshot', 'get', 'wait', 'interact', 'eval',
                'eval-readonly', 'network', 'state', 'download', 'upload', 'dialog'],
      });
      expect(policy.evaluate('click')).toBe('deny');
      expect(policy.evaluate('fill')).toBe('deny');
      expect(policy.evaluate('navigate')).toBe('allow');
    });
  });
});
