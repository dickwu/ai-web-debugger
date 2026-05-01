/**
 * ApprovalPolicy — bridges confirm-category tool calls to the UI via IPC.
 * Spec §18.9.
 *
 * Flow:
 *   1. ToolRegistry detects 'confirm' decision from ActionPolicy.
 *   2. Calls requestApproval() here.
 *   3. This emits 'approval-request' event (IpcRouter sends it to renderer).
 *   4. Renderer sends 'tools:approval-response' back via IPC.
 *   5. IpcRouter calls handleResponse(requestId, decision) here.
 *   6. Promise resolves.
 *
 * Times out after APPROVAL_TIMEOUT_MS.
 */

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

export const APPROVAL_TIMEOUT_MS = 30_000;

export interface ApprovalRequestPayload {
  requestId: string;
  toolName: string;
  args: unknown;
  category: string;
  reason?: string;
}

export interface ApprovalResult {
  approved: boolean;
  reason?: string;
}

interface PendingApproval {
  resolve: (result: ApprovalResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface ApprovalPolicy {
  on(event: 'approval-request', listener: (payload: ApprovalRequestPayload) => void): this;
  emit(event: 'approval-request', payload: ApprovalRequestPayload): boolean;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ApprovalPolicy extends EventEmitter {
  private readonly pending: Map<string, PendingApproval> = new Map();

  /**
   * Request approval from the user via the renderer.
   * Returns a promise that resolves when the user responds or on timeout.
   */
  requestApproval(
    toolName: string,
    args: unknown,
    category: string,
    reason?: string,
  ): Promise<ApprovalResult> {
    const requestId = randomUUID();

    return new Promise<ApprovalResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        resolve({ approved: false, reason: 'timeout' });
      }, APPROVAL_TIMEOUT_MS);

      this.pending.set(requestId, { resolve, timer });

      const payload: ApprovalRequestPayload = {
        requestId,
        toolName,
        args,
        category,
        reason,
      };

      this.emit('approval-request', payload);
    });
  }

  /**
   * Called by IpcRouter when the renderer sends tools:approval-response.
   */
  handleResponse(requestId: string, decision: 'approved' | 'denied'): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;

    clearTimeout(pending.timer);
    this.pending.delete(requestId);

    pending.resolve({
      approved: decision === 'approved',
      reason: decision === 'denied' ? 'user_denied' : undefined,
    });
  }

  /**
   * Drain all pending approvals on shutdown, resolving them as denied.
   */
  drainOnShutdown(): void {
    for (const [requestId, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.resolve({ approved: false, reason: 'shutdown' });
      this.pending.delete(requestId);
    }
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}
