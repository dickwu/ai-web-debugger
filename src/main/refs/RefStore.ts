/**
 * RefStore — per-tabId snapshot ref map storage.
 * Spec §18.2.
 *
 * - Assigns @e1, @e2, … refs in document order.
 * - Tracks version per tabId (bumped each snapshot).
 * - Retains last 5 snapshots per tab for stale-ref diagnostics; older are GC-ed.
 * - Generates a stable internal elementId (uuid-v4) per record.
 */

import { randomUUID } from 'node:crypto';
import type {
  ElementRef,
  ElementRefRecord,
  InteractiveElement,
  SnapshotRefMap,
} from '@shared/types';

const MAX_SNAPSHOTS_PER_TAB = 5;

function makeElementRef(n: number): ElementRef {
  return `@e${n}` as ElementRef;
}

function makeSnapshotId(): string {
  return `snap_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

export class RefStore {
  /** tabId → list of snapshots, newest last (max MAX_SNAPSHOTS_PER_TAB) */
  private readonly snapshots: Map<string, SnapshotRefMap[]> = new Map();
  /** snapshotId → SnapshotRefMap for fast lookup */
  private readonly byId: Map<string, SnapshotRefMap> = new Map();
  /** tabId → current version counter */
  private readonly versions: Map<string, number> = new Map();

  /**
   * Create a new snapshot ref map for a tab, assigning @e1…@eN in document
   * order. Bumps the version counter and GC-s snapshots beyond the limit.
   */
  createSnapshot(
    tabId: string,
    frameId: string | undefined,
    navigationId: string | undefined,
    elements: InteractiveElement[],
  ): SnapshotRefMap {
    const snapshotId = makeSnapshotId();
    const version = (this.versions.get(tabId) ?? 0) + 1;
    this.versions.set(tabId, version);

    const refs: Record<ElementRef, ElementRefRecord> = {};

    elements.forEach((el, idx) => {
      const ref = makeElementRef(idx + 1);
      const record: ElementRefRecord = {
        ref,
        snapshotId,
        elementId: randomUUID(),
        frameId: el.frameId ?? frameId,
        // backendNodeId not available at this layer — caller may patch later
        backendNodeId: undefined,
        objectId: undefined,
        selector: el.selector,
        role: el.role,
        tagName: el.tagName,
        name: el.name,
        text: el.text,
        valuePreview: el.value,
        placeholder: el.placeholder,
        href: el.href,
        type: el.type,
        disabled: el.disabled,
        checked: el.checked,
        visible: el.visible,
        bounds: el.bounds,
        confidence: 'high',
        source: 'dom',
      };
      refs[ref] = record;
    });

    const map: SnapshotRefMap = {
      snapshotId,
      navigationId,
      tabId,
      frameId,
      version,
      createdAt: new Date().toISOString(),
      refs,
    };

    // Store
    const existing = this.snapshots.get(tabId) ?? [];
    existing.push(map);

    // GC: keep only last MAX_SNAPSHOTS_PER_TAB
    if (existing.length > MAX_SNAPSHOTS_PER_TAB) {
      const removed = existing.splice(0, existing.length - MAX_SNAPSHOTS_PER_TAB);
      for (const old of removed) {
        this.byId.delete(old.snapshotId);
      }
    }

    this.snapshots.set(tabId, existing);
    this.byId.set(snapshotId, map);

    return map;
  }

  /** Get the active (most recent) snapshot for a tab. */
  getActive(tabId: string): SnapshotRefMap | undefined {
    const list = this.snapshots.get(tabId);
    if (!list || list.length === 0) return undefined;
    return list[list.length - 1];
  }

  /** Get a snapshot by its snapshotId (including stale ones within the window). */
  get(snapshotId: string): SnapshotRefMap | undefined {
    return this.byId.get(snapshotId);
  }

  /**
   * Mark the active snapshot for a tab as invalidated.
   * Does nothing if there is no active snapshot.
   */
  invalidate(
    tabId: string,
    reason: SnapshotRefMap['invalidationReason'],
  ): void {
    const active = this.getActive(tabId);
    if (!active || active.invalidatedAt) return;
    active.invalidatedAt = new Date().toISOString();
    active.invalidationReason = reason ?? 'unknown';
  }

  /**
   * Look up a ref in the active snapshot map for a tab.
   * Returns undefined if no active snapshot or ref not found.
   */
  lookupRef(tabId: string, ref: ElementRef): ElementRefRecord | undefined {
    const active = this.getActive(tabId);
    if (!active) return undefined;
    return active.refs[ref];
  }

  /** Return all snapshot ids retained for a tab (newest last). */
  listSnapshotIds(tabId: string): string[] {
    return (this.snapshots.get(tabId) ?? []).map((s) => s.snapshotId);
  }

  /** Clear all data for a tab. */
  clearTab(tabId: string): void {
    const list = this.snapshots.get(tabId) ?? [];
    for (const s of list) {
      this.byId.delete(s.snapshotId);
    }
    this.snapshots.delete(tabId);
    this.versions.delete(tabId);
  }
}
