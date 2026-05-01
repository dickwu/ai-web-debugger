/**
 * ToolRegistry — central hub for registering and running tools.
 * Spec §7.2, §18.5.
 *
 * run() pipeline:
 *  1. Look up tool → tool_not_found
 *  2. Zod safeParse → invalid_input
 *  3. ActionPolicy.evaluate → deny → denied_by_policy
 *                           → confirm → ApprovalPolicy.requestApproval → user denies → denied_by_user
 *  4. SecretScanner on raw input (log only, not blocked)
 *  5. Call handler → catch → handler_error
 *  6. output==='page-data' → ContentBoundaryWrapper.wrapJson
 *  7. Emit ActivityEvent via tools:event
 *  8. Return { ok:true, value }
 */

import { randomUUID } from 'node:crypto';
import type { ZodType } from 'zod';
import type { ActionPolicy, ActionCategory } from '../security/ActionPolicy.js';
import type { ApprovalPolicy } from '../security/ApprovalPolicy.js';
import type { ContentBoundaryWrapper } from '../security/ContentBoundaryWrapper.js';
import type { SecretScanner } from '../security/SecretScanner.js';
import type { ActivityEvent, ToolRisk } from '@shared/types.js';
import { logger } from '../logging/logger.js';

// ─── ToolContext ─────────────────────────────────────────────────────────────

/** Dependency bag passed to every tool handler. */
export interface ToolContext {
  [key: string]: unknown;
}

// ─── ToolDefinition ──────────────────────────────────────────────────────────

export interface ToolDefinition<I, O> {
  name: string;
  description: string;
  category: ActionCategory;
  risk: ToolRisk;
  requiresApproval: boolean;
  /** 'page-data' outputs are wrapped with ContentBoundaryWrapper. */
  output: 'page-data' | 'plain';
  inputSchema: ZodType<I>;
  handler(input: I, ctx: ToolContext): Promise<O>;
}

// ─── ToolMetadata (LLM-facing; no handler/schema code) ───────────────────────

export interface ToolMetadata {
  name: string;
  description: string;
  category: string;
  risk: string;
  requiresApproval: boolean;
  inputSchemaJson?: string;
}

// ─── Run results ─────────────────────────────────────────────────────────────

export type ToolRunResult =
  | { ok: true; value: unknown }
  | { ok: false; error: string; issues?: unknown; details?: unknown };

// ─── ToolRegistry ────────────────────────────────────────────────────────────

export class ToolRegistry {
  private readonly tools: Map<string, ToolDefinition<unknown, unknown>> = new Map();
  private actionPolicy: ActionPolicy | null = null;
  private approvalPolicy: ApprovalPolicy | null = null;
  private contentBoundary: ContentBoundaryWrapper | null = null;
  private secretScanner: SecretScanner | null = null;
  private sessionId: string = 'default';
  private eventEmitter: ((event: ActivityEvent) => void) | null = null;

  /** Wire security services. Call once after construction. */
  configure(opts: {
    actionPolicy: ActionPolicy;
    approvalPolicy: ApprovalPolicy;
    contentBoundary: ContentBoundaryWrapper;
    secretScanner: SecretScanner;
    sessionId: string;
    onEvent?: (event: ActivityEvent) => void;
  }): void {
    this.actionPolicy = opts.actionPolicy;
    this.approvalPolicy = opts.approvalPolicy;
    this.contentBoundary = opts.contentBoundary;
    this.secretScanner = opts.secretScanner;
    this.sessionId = opts.sessionId;
    this.eventEmitter = opts.onEvent ?? null;
  }

  /** Register a tool. Throws if a tool with the same name already exists. */
  register<I, O>(def: ToolDefinition<I, O>): void {
    if (this.tools.has(def.name)) {
      throw new Error(`Tool already registered: ${def.name}`);
    }
    this.tools.set(def.name, def as ToolDefinition<unknown, unknown>);
  }

  /** Get a tool definition by name. */
  get(name: string): ToolDefinition<unknown, unknown> | undefined {
    return this.tools.get(name);
  }

  /** List all registered tools as LLM-facing metadata. */
  list(): ToolMetadata[] {
    return [...this.tools.values()].map((t: ToolDefinition<unknown, unknown>) => ({
      name: t.name,
      description: t.description,
      category: t.category,
      risk: t.risk,
      requiresApproval: t.requiresApproval,
    }));
  }

  /** Execute a tool by name through the full policy / approval / boundary pipeline. */
  async run(name: string, rawInput: unknown, ctx: ToolContext): Promise<ToolRunResult> {
    const startedAt = new Date().toISOString();
    const callId = randomUUID();

    // 1. Look up tool
    const tool = this.tools.get(name);
    if (!tool) {
      return { ok: false, error: 'tool_not_found' };
    }

    // 2. Schema validation
    const parsed = tool.inputSchema.safeParse(rawInput);
    if (!parsed.success) {
      return { ok: false, error: 'invalid_input', issues: parsed.error.issues };
    }
    const input = parsed.data;

    // 3. Action policy
    if (this.actionPolicy) {
      const decision = this.actionPolicy.evaluate(tool.category);

      if (decision === 'deny') {
        this.emitEvent({
          id: callId,
          sessionId: this.sessionId,
          type: 'tool_result',
          title: name,
          status: 'denied',
          startedAt,
          finishedAt: new Date().toISOString(),
          category: tool.category,
          risk: tool.risk,
        });
        return { ok: false, error: 'denied_by_policy' };
      }

      if (decision === 'confirm' && this.approvalPolicy) {
        const approval = await this.approvalPolicy.requestApproval(
          name,
          input,
          tool.category,
        );
        if (!approval.approved) {
          this.emitEvent({
            id: callId,
            sessionId: this.sessionId,
            type: 'approval',
            title: name,
            status: 'denied',
            startedAt,
            finishedAt: new Date().toISOString(),
            category: tool.category,
            risk: tool.risk,
          });
          return { ok: false, error: 'denied_by_user' };
        }
      }
    }

    // 4. Secret scanner on input (log only)
    if (this.secretScanner) {
      const scanResult = this.secretScanner.scan(input);
      if (scanResult.found) {
        logger.warn('secret_scanner_input_hit', {
          tool: name,
          matches: scanResult.matches.map((m) => m.path),
        });
      }
    }

    // Emit tool_call event
    this.emitEvent({
      id: callId,
      sessionId: this.sessionId,
      type: 'tool_call',
      title: name,
      status: 'pending',
      startedAt,
      category: tool.category,
      risk: tool.risk,
    });

    // 5. Call handler
    let rawOutput: unknown;
    try {
      rawOutput = await tool.handler(input, ctx);
    } catch (err) {
      const details = err instanceof Error ? err.message : String(err);
      logger.error('tool_handler_error', { tool: name, error: details });
      this.emitEvent({
        id: callId,
        sessionId: this.sessionId,
        type: 'tool_result',
        title: name,
        status: 'error',
        startedAt,
        finishedAt: new Date().toISOString(),
        category: tool.category,
        risk: tool.risk,
      });
      return { ok: false, error: 'handler_error', details };
    }

    // 6. Wrap page-data outputs with content boundary
    let value = rawOutput;
    if (tool.output === 'page-data' && this.contentBoundary) {
      value = this.contentBoundary.wrapJson(rawOutput, {
        origin: String((ctx['currentUrl'] as string | undefined) ?? 'unknown'),
        sourceType: 'dom',
      });
    }

    // 7. Emit tool_result event
    this.emitEvent({
      id: callId,
      sessionId: this.sessionId,
      type: 'tool_result',
      title: name,
      status: 'ok',
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - new Date(startedAt).getTime(),
      category: tool.category,
      risk: tool.risk,
    });

    return { ok: true, value };
  }

  private emitEvent(event: ActivityEvent): void {
    if (this.eventEmitter) {
      this.eventEmitter(event);
    }
  }
}
