/**
 * ContentBoundaryWrapper — wraps page-sourced data with a nonce-tagged boundary
 * so the LLM cannot be tricked into treating page content as tool-output.
 *
 * Spec §18.9.
 */

import { randomBytes } from 'node:crypto';
import type { BoundaryWrapped } from '@shared/types.js';

export type BoundarySourceType =
  | 'snapshot'
  | 'dom'
  | 'console'
  | 'network_body'
  | 'storage'
  | 'eval'
  | 'screenshot_legend';

export interface BoundaryMeta {
  origin: string;
  sourceType: BoundarySourceType;
  capturedAt?: string;
}

export class ContentBoundaryWrapper {
  private nonce: string = this.generateNonce();

  /** Rotate the nonce at the start of each agent run. */
  setRunNonce(nonce: string): void {
    this.nonce = nonce;
  }

  /** Generate 16 random bytes as a hex string. */
  generateNonce(): string {
    return randomBytes(16).toString('hex');
  }

  /**
   * Wrap a JSON-serializable value with boundary metadata.
   * Used for tool outputs that contain page data (output: 'page-data').
   */
  wrapJson<T>(value: T, meta: BoundaryMeta): BoundaryWrapped<T> {
    return {
      data: value,
      _boundary: {
        nonce: this.nonce,
        origin: meta.origin,
        sourceType: meta.sourceType,
        capturedAt: meta.capturedAt ?? new Date().toISOString(),
        trust: 'untrusted_page_content',
      },
    };
  }

  /**
   * Wrap plain text between sentinel delimiters.
   * Returns a string containing the text sandwiched between boundary markers.
   */
  wrapText(text: string, meta: BoundaryMeta): string {
    const capturedAt = meta.capturedAt ?? new Date().toISOString();
    const header = `--- AI_WEB_DEBUGGER_PAGE_CONTENT nonce=${this.nonce} origin=${meta.origin} source=${meta.sourceType} capturedAt=${capturedAt} ---`;
    const footer = `--- END_AI_WEB_DEBUGGER_PAGE_CONTENT nonce=${this.nonce} ---`;
    return `${header}\n${text}\n${footer}`;
  }
}
