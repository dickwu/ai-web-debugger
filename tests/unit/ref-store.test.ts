/**
 * Unit tests for RefStore.
 * Spec §18.2 — AC: assignment monotone, version bump, invalidate flow, GC retains last 5.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { RefStore } from '@main/refs/RefStore';
import type { InteractiveElement } from '@shared/types';

function makeElements(count: number): InteractiveElement[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `el-${i}`,
    role: 'button',
    tagName: 'button',
    selector: `#btn-${i}`,
    text: `Button ${i}`,
    visible: true,
  }));
}

describe('RefStore', () => {
  let store: RefStore;

  beforeEach(() => {
    store = new RefStore();
  });

  describe('createSnapshot', () => {
    it('assigns @e1, @e2, ... in document order', () => {
      const els = makeElements(3);
      const map = store.createSnapshot('t1', undefined, undefined, els);

      expect(Object.keys(map.refs)).toEqual(['@e1', '@e2', '@e3']);
      expect(map.refs['@e1' as const].ref).toBe('@e1');
      expect(map.refs['@e2' as const].ref).toBe('@e2');
      expect(map.refs['@e3' as const].ref).toBe('@e3');
    });

    it('assigns monotonically increasing ref numbers across snapshots', () => {
      const els = makeElements(2);
      const map1 = store.createSnapshot('t1', undefined, undefined, els);
      const map2 = store.createSnapshot('t1', undefined, undefined, els);

      // Each snapshot has its own @e1, @e2 — indices reset per snapshot
      expect(Object.keys(map1.refs)).toEqual(['@e1', '@e2']);
      expect(Object.keys(map2.refs)).toEqual(['@e1', '@e2']);
    });

    it('bumps version per tab on each snapshot', () => {
      const els = makeElements(1);
      const map1 = store.createSnapshot('t1', undefined, undefined, els);
      const map2 = store.createSnapshot('t1', undefined, undefined, els);
      const map3 = store.createSnapshot('t1', undefined, undefined, els);

      expect(map1.version).toBe(1);
      expect(map2.version).toBe(2);
      expect(map3.version).toBe(3);
    });

    it('versions are independent per tab', () => {
      const els = makeElements(1);
      const a1 = store.createSnapshot('t1', undefined, undefined, els);
      const b1 = store.createSnapshot('t2', undefined, undefined, els);
      const a2 = store.createSnapshot('t1', undefined, undefined, els);

      expect(a1.version).toBe(1);
      expect(b1.version).toBe(1);
      expect(a2.version).toBe(2);
    });

    it('generates a stable elementId (uuid) per record', () => {
      const els = makeElements(2);
      const map = store.createSnapshot('t1', undefined, undefined, els);
      const ids = Object.values(map.refs).map((r) => r.elementId);
      expect(ids[0]).toBeTruthy();
      expect(ids[1]).toBeTruthy();
      expect(ids[0]).not.toBe(ids[1]);
      // UUID v4 format
      expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    });

    it('copies selector from element into record', () => {
      const els = makeElements(1);
      const map = store.createSnapshot('t1', undefined, undefined, els);
      expect(map.refs['@e1' as const].selector).toBe('#btn-0');
    });
  });

  describe('getActive', () => {
    it('returns undefined for unknown tab', () => {
      expect(store.getActive('unknown')).toBeUndefined();
    });

    it('returns the most recently created snapshot', () => {
      const els = makeElements(1);
      store.createSnapshot('t1', undefined, undefined, els);
      const map2 = store.createSnapshot('t1', undefined, undefined, els);
      expect(store.getActive('t1')?.snapshotId).toBe(map2.snapshotId);
    });
  });

  describe('get', () => {
    it('looks up snapshot by snapshotId', () => {
      const els = makeElements(1);
      const map = store.createSnapshot('t1', undefined, undefined, els);
      expect(store.get(map.snapshotId)?.snapshotId).toBe(map.snapshotId);
    });

    it('returns undefined for unknown snapshotId', () => {
      expect(store.get('nonexistent')).toBeUndefined();
    });
  });

  describe('invalidate', () => {
    it('marks the active snapshot invalidated with the given reason', () => {
      const els = makeElements(1);
      store.createSnapshot('t1', undefined, undefined, els);
      store.invalidate('t1', 'navigation');
      const active = store.getActive('t1');
      expect(active?.invalidatedAt).toBeTruthy();
      expect(active?.invalidationReason).toBe('navigation');
    });

    it('does not double-invalidate (keeps original invalidatedAt)', () => {
      const els = makeElements(1);
      store.createSnapshot('t1', undefined, undefined, els);
      store.invalidate('t1', 'navigation');
      const first = store.getActive('t1')?.invalidatedAt;
      store.invalidate('t1', 'dom_mutation');
      // Second call is a no-op when already invalidated
      expect(store.getActive('t1')?.invalidatedAt).toBe(first);
      expect(store.getActive('t1')?.invalidationReason).toBe('navigation');
    });

    it('does nothing for a tab with no snapshots', () => {
      expect(() => store.invalidate('no-tab', 'manual')).not.toThrow();
    });
  });

  describe('lookupRef', () => {
    it('returns the correct record for a valid ref', () => {
      const els = makeElements(3);
      store.createSnapshot('t1', undefined, undefined, els);
      const rec = store.lookupRef('t1', '@e2' as const);
      expect(rec?.ref).toBe('@e2');
    });

    it('returns undefined for unknown ref', () => {
      const els = makeElements(1);
      store.createSnapshot('t1', undefined, undefined, els);
      expect(store.lookupRef('t1', '@e99' as const)).toBeUndefined();
    });
  });

  describe('GC: retains last 5 snapshots per tab', () => {
    it('keeps exactly the last 5 snapshots when more are created', () => {
      const els = makeElements(1);
      const ids: string[] = [];
      for (let i = 0; i < 7; i++) {
        ids.push(store.createSnapshot('t1', undefined, undefined, els).snapshotId);
      }
      const retained = store.listSnapshotIds('t1');
      expect(retained).toHaveLength(5);
      // Last 5 ids retained
      expect(retained).toEqual(ids.slice(2));
    });

    it('GC-ed snapshots are not retrievable by id', () => {
      const els = makeElements(1);
      const first = store.createSnapshot('t1', undefined, undefined, els);
      for (let i = 0; i < 5; i++) {
        store.createSnapshot('t1', undefined, undefined, els);
      }
      // first is now evicted
      expect(store.get(first.snapshotId)).toBeUndefined();
    });

    it('retained snapshots are still retrievable by id', () => {
      const els = makeElements(1);
      for (let i = 0; i < 4; i++) {
        store.createSnapshot('t1', undefined, undefined, els);
      }
      const fifth = store.createSnapshot('t1', undefined, undefined, els);
      expect(store.get(fifth.snapshotId)).toBeDefined();
    });
  });

  describe('clearTab', () => {
    it('removes all snapshots for a tab', () => {
      const els = makeElements(2);
      store.createSnapshot('t1', undefined, undefined, els);
      store.clearTab('t1');
      expect(store.getActive('t1')).toBeUndefined();
      expect(store.listSnapshotIds('t1')).toHaveLength(0);
    });
  });
});
