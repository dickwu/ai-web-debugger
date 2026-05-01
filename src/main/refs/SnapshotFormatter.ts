/**
 * SnapshotFormatter — pure functions (no Electron deps, no I/O).
 *
 * formatJson()  → EnrichedSnapshot (adds ref field to interactive elements)
 * formatText()  → compact text per spec §18.2 example
 *
 * Text format:
 *   Page: <title>
 *   URL: <url>
 *   Snapshot: <snapshotId> version=<n> origin=<origin>
 *
 *   @e1 [role/tagName] "name/text" key=value …
 *     @e2 [role] "..."
 *     …
 *
 * Capped at ~4000 chars with truncation line.
 */

import type {
  ElementRef,
  ElementRefRecord,
  EnrichedSnapshot,
  InteractiveElement,
  PageSnapshot,
  SnapshotRefMap,
} from '@shared/types';

export interface FormatTextOptions {
  interactiveOnly?: boolean;   // default true
  maxDepth?: number;           // default 5
  maxRefs?: number;            // default 300
  maxTextCharsPerNode?: number; // default 120
  maxOutputChars?: number;     // default 4000
}

const DEFAULTS: Required<FormatTextOptions> = {
  interactiveOnly: true,
  maxDepth: 5,
  maxRefs: 300,
  maxTextCharsPerNode: 120,
  maxOutputChars: 4000,
};

/** Build a ref → record lookup from a SnapshotRefMap. */
function buildRefLookup(refs: SnapshotRefMap['refs']): Map<string, ElementRef> {
  // elementId/selector → ref mapping for matching interactive elements to refs
  const bySelector = new Map<string, ElementRef>();
  for (const [ref, rec] of Object.entries(refs) as [ElementRef, ElementRefRecord][]) {
    if (rec.selector) {
      bySelector.set(rec.selector, ref);
    }
    // Also index by elementId for when caller sets it
    bySelector.set(rec.elementId, ref);
  }
  return bySelector;
}

/**
 * Merge refs into interactive elements by matching selectors/elementIds.
 */
export function formatJson(
  snapshot: PageSnapshot,
  refs: SnapshotRefMap,
): EnrichedSnapshot {
  const lookup = buildRefLookup(refs.refs);

  const enriched: Array<InteractiveElement & { ref?: ElementRef }> =
    snapshot.interactiveElements.map((el) => {
      let ref: ElementRef | undefined;
      if (el.selector) {
        ref = lookup.get(el.selector);
      }
      if (!ref && el.id) {
        ref = lookup.get(el.id);
      }
      return ref ? { ...el, ref } : { ...el };
    });

  return {
    ...snapshot,
    snapshotRefMapId: refs.snapshotId,
    interactiveElements: enriched,
  };
}

// ─── Text format helpers ──────────────────────────────────────────────────────

function truncate(s: string | undefined, max: number): string {
  if (!s) return '';
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + '…';
}

function originFromUrl(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

/**
 * Build a selector→depth map by inferring nesting from selector prefixes.
 * This is a best-effort heuristic for flat element lists.
 *
 * Strategy: longer selectors that start with a shorter selector's value are
 * treated as children of that selector.  We cap at maxDepth.
 */
function inferDepths(
  elements: Array<{ selector?: string }>,
  maxDepth: number,
): Map<string, number> {
  const selectors = elements
    .map((e) => e.selector)
    .filter((s): s is string => Boolean(s));

  // Sort by length ascending so parents come first
  const sorted = [...selectors].sort((a, b) => a.length - b.length);
  const depths = new Map<string, number>();

  for (const sel of sorted) {
    let depth = 0;
    for (const other of sorted) {
      if (other !== sel && sel.startsWith(other) && depths.has(other)) {
        const d = (depths.get(other) ?? 0) + 1;
        depth = Math.max(depth, Math.min(d, maxDepth));
      }
    }
    depths.set(sel, depth);
  }

  return depths;
}

/**
 * Render a single element line.
 */
function renderElementLine(
  el: InteractiveElement & { ref?: ElementRef },
  rec: ElementRefRecord | undefined,
  indent: string,
  maxTextChars: number,
): string {
  const ref = el.ref ?? rec?.ref;
  const refPart = ref ? `${ref} ` : '';
  const roleTag = el.role ?? el.tagName ?? 'element';
  const typePart = el.type ? ` type="${el.type}"` : '';
  const tagPart = `[${roleTag}${typePart}]`;

  const nameOrText = el.name ?? el.text ?? '';
  const namePart = nameOrText
    ? ` "${truncate(nameOrText, maxTextChars)}"`
    : '';

  const extras: string[] = [];
  if (el.placeholder) extras.push(`placeholder="${truncate(el.placeholder, 40)}"`);
  if (el.href) extras.push(`href="${truncate(el.href, 60)}"`);
  if (el.disabled) extras.push('disabled');
  if (el.checked !== undefined) extras.push(`checked=${el.checked}`);
  if (el.value !== undefined && el.value !== '') {
    extras.push(`value="${truncate(el.value, 40)}"`);
  }

  const extPart = extras.length > 0 ? ' ' + extras.join(' ') : '';

  return `${indent}${refPart}${tagPart}${namePart}${extPart}`;
}

/**
 * Produce compact text form per spec §18.2.
 * Pure function, no I/O.
 */
export function formatText(
  snapshot: PageSnapshot,
  refs: SnapshotRefMap,
  opts?: FormatTextOptions,
): string {
  const cfg: Required<FormatTextOptions> = { ...DEFAULTS, ...opts };

  const origin = originFromUrl(snapshot.url);
  const header = [
    `Page: ${snapshot.title}`,
    `URL: ${snapshot.url}`,
    `Snapshot: ${refs.snapshotId} version=${refs.version} origin=${origin}`,
  ].join('\n');

  // Build ref-tagged elements
  const enriched = formatJson(snapshot, refs);
  const elements = enriched.interactiveElements;

  const capped = elements.slice(0, cfg.maxRefs);
  const omitted = elements.length - capped.length;

  // Build selector→ref lookup for depth inference
  const depths = inferDepths(capped, cfg.maxDepth);

  const lines: string[] = [header, ''];

  let charCount = header.length + 1;
  let truncated = false;

  // Build a ref-keyed record lookup for fallback
  const recByRef = new Map<ElementRef, ElementRefRecord>(
    Object.entries(refs.refs) as [ElementRef, ElementRefRecord][],
  );

  for (const el of capped) {
    if (truncated) break;
    const depth = el.selector ? (depths.get(el.selector) ?? 0) : 0;
    const indent = '  '.repeat(Math.min(depth, cfg.maxDepth));

    const rec = el.ref ? recByRef.get(el.ref) : undefined;
    const line = renderElementLine(el, rec, indent, cfg.maxTextCharsPerNode);
    const lineLen = line.length + 1; // +1 for newline

    if (charCount + lineLen > cfg.maxOutputChars - 40) {
      // Reserve room for truncation line
      truncated = true;
      break;
    }

    lines.push(line);
    charCount += lineLen;
  }

  const totalOmitted = omitted + (truncated ? capped.length - lines.length + 2 : 0);
  if (totalOmitted > 0 || truncated) {
    lines.push(`… [${totalOmitted} more elements omitted]`);
  }

  return lines.join('\n');
}
