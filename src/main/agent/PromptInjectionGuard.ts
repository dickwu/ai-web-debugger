/**
 * PromptInjectionGuard — enforces boundary wrapping on page-sourced tool results
 * and extracts evidence references from LLM assistant messages.
 * Spec §10.6 (Prompt injection defense).
 */

import type { BoundaryWrapped } from '@shared/types.js';
import type { ContentBoundaryWrapper } from '../security/ContentBoundaryWrapper.js';
import type { ToolRegistry } from '../tools/ToolRegistry.js';

// Evidence reference patterns per spec §8.4
const EVIDENCE_REF_PATTERN = /\b(?:network:req_\S+|console:msg_\S+|dom:[^\s,]+|screenshot:\S+)\b/g;

// Boundary header pattern used by ContentBoundaryWrapper.wrapText()
const BOUNDARY_NONCE_PATTERN = /--- AI_WEB_DEBUGGER_PAGE_CONTENT nonce=(\S+)/g;

export class PromptInjectionGuard {
  private readonly contentBoundary: ContentBoundaryWrapper;

  constructor(contentBoundary: ContentBoundaryWrapper) {
    this.contentBoundary = contentBoundary;
  }

  /**
   * Ensures a tool result value that comes from a page-data tool is properly
   * wrapped with the content boundary. If the value is already a BoundaryWrapped<T>,
   * it passes through. Otherwise it is wrapped again (defensive fallback).
   */
  wrapToolResult(
    toolName: string,
    value: unknown,
    registry: ToolRegistry,
  ): string {
    const def = registry.get(toolName);
    const isPageData = def?.output === 'page-data';

    if (!isPageData) {
      // Non-page-data tool: just stringify the value as-is.
      return typeof value === 'string' ? value : JSON.stringify(value);
    }

    // Check if already BoundaryWrapped<T>
    if (isBoundaryWrapped(value)) {
      // Already wrapped by the registry — serialize it as text with boundary markers.
      return this.contentBoundary.wrapText(
        JSON.stringify(value.data),
        {
          origin: value._boundary.origin,
          sourceType: value._boundary.sourceType,
          capturedAt: value._boundary.capturedAt,
        },
      );
    }

    // Defensive: wrap it now if the registry somehow missed it.
    return this.contentBoundary.wrapText(
      JSON.stringify(value),
      { origin: 'unknown', sourceType: 'dom' },
    );
  }

  /**
   * Verifies that only the expected nonce appears in any boundary headers
   * within the given text. Returns false if a different nonce is detected
   * (which could indicate a model echoing a stale or injected nonce).
   */
  verifyNonceIntegrity(text: string, expectedNonce: string): boolean {
    const matches = Array.from(text.matchAll(BOUNDARY_NONCE_PATTERN));
    for (const match of matches) {
      if (match[1] !== expectedNonce) {
        return false;
      }
    }
    return true;
  }

  /**
   * Extracts evidence reference strings from assistant message text.
   * Returns deduplicated array of refs like:
   *   ["network:req_abc", "console:msg_xyz", "dom:.my-class", "screenshot:s1"]
   */
  extractEvidenceRefs(text: string): string[] {
    const matches = text.matchAll(EVIDENCE_REF_PATTERN);
    const seen = new Set<string>();
    for (const match of matches) {
      seen.add(match[0]);
    }
    return [...seen];
  }
}

// ─── Type guard ───────────────────────────────────────────────────────────────

function isBoundaryWrapped(value: unknown): value is BoundaryWrapped<unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    '_boundary' in value &&
    'data' in value &&
    typeof (value as Record<string, unknown>)['_boundary'] === 'object'
  );
}
