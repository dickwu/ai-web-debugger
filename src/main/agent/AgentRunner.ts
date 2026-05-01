/**
 * AgentRunner — orchestrates the LLM tool-use loop.
 * Spec §8 (AgentRunner), §11.Phase4, §18.11 (ActivityEvent).
 *
 * Security:
 *  - Sets ContentBoundaryWrapper nonce per run.
 *  - All tool calls go through ToolRegistry (never direct CDP access).
 *  - Denied tool calls are reported to the model; never silently retried.
 */

import { randomUUID, randomBytes } from 'node:crypto';
import { AGENT_MAX_STEPS } from '@shared/constants.js';
import type { ActivityEvent } from '@shared/types.js';
import type { LLMProvider, LLMMessage } from './LLMProvider.js';
import type { PromptBuilder } from './PromptBuilder.js';
import type { ToolRegistry, ToolContext } from '../tools/ToolRegistry.js';
import type { ContentBoundaryWrapper } from '../security/ContentBoundaryWrapper.js';

// ─── Public types ─────────────────────────────────────────────────────────────

export interface AgentRunOptions {
  task: string;
  providerName: string;
  signal?: AbortSignal;
}

export interface AgentRunResult {
  runId: string;
  finished: boolean;
  finalContent?: string;
  evidenceRefs: string[];
  steps: number;
  error?: string;
}

export type ProviderFactory = (name: string) => LLMProvider;

export interface AgentRunnerDeps {
  toolRegistry: ToolRegistry;
  contentBoundary: ContentBoundaryWrapper;
  promptBuilder: PromptBuilder;
  providerFactory: ProviderFactory;
  logger: {
    info(event: string, fields: Record<string, unknown>): void;
    warn(event: string, fields: Record<string, unknown>): void;
    error(event: string, fields: Record<string, unknown>): void;
  };
  eventEmitter: (event: ActivityEvent) => void;
  buildToolContext: () => ToolContext;
  sessionId: string;
}

// ─── AgentRunner ──────────────────────────────────────────────────────────────

export class AgentRunner {
  private readonly deps: AgentRunnerDeps;
  // Map of runId → AbortController for external cancellation
  private readonly activeRuns = new Map<string, AbortController>();

  constructor(deps: AgentRunnerDeps) {
    this.deps = deps;
  }

  async run(options: AgentRunOptions): Promise<AgentRunResult> {
    const { task, providerName, signal: externalSignal } = options;
    const {
      toolRegistry,
      contentBoundary,
      promptBuilder,
      providerFactory,
      logger,
      eventEmitter,
      buildToolContext,
      sessionId,
    } = this.deps;

    // 1. Generate run identity
    const runId = randomUUID();
    const nonce = randomBytes(16).toString('hex');

    // Internal AbortController so we can cancel via runId
    const internalController = new AbortController();
    this.activeRuns.set(runId, internalController);

    // Merge external signal with internal
    const signal = mergeSignals(internalController.signal, externalSignal);

    // 2. Set boundary nonce for this run
    contentBoundary.setRunNonce(nonce);

    // 3. Resolve provider
    let provider: LLMProvider;
    try {
      provider = providerFactory(providerName);
    } catch (err) {
      this.activeRuns.delete(runId);
      return {
        runId,
        finished: false,
        evidenceRefs: [],
        steps: 0,
        error: `provider_not_found: ${String(err)}`,
      };
    }

    // 4. Build initial conversation
    const messages: LLMMessage[] = [{ role: 'user', content: task }];

    // 5. Build prompt artifacts
    const systemPrompt = promptBuilder.buildSystemPrompt(nonce);
    const tools = promptBuilder.buildToolDescriptors();

    let step = 0;
    let finalContent: string | undefined;
    let runError: string | undefined;
    const allAssistantText: string[] = [];

    // 6. Tool-use loop
    while (step < AGENT_MAX_STEPS) {
      if (signal.aborted) {
        runError = 'cancelled';
        break;
      }

      emitEvent(eventEmitter, sessionId, runId, {
        type: 'agent_message',
        title: `Step ${step + 1}`,
        summary: 'agent_step_started',
        status: 'pending',
      });

      const output = await provider.completeWithTools(
        { systemPrompt, messages, tools },
        signal,
      );

      step++;

      if (output.stopReason === 'final') {
        finalContent = output.content ?? '';
        if (finalContent) allAssistantText.push(finalContent);

        emitEvent(eventEmitter, sessionId, runId, {
          type: 'agent_message',
          title: 'Final answer',
          summary: finalContent.slice(0, 200),
          status: 'ok',
        });
        break;
      }

      if (output.stopReason === 'error') {
        runError = output.error ?? 'unknown_error';
        emitEvent(eventEmitter, sessionId, runId, {
          type: 'agent_message',
          title: 'Agent error',
          summary: runError,
          status: 'error',
        });
        break;
      }

      if (output.stopReason === 'length') {
        // Context window pressure — remind the model and continue
        messages.push({
          role: 'user',
          content:
            'Context window pressure detected. Please summarise the evidence collected so far and provide a partial diagnosis before continuing.',
        });
        logger.warn('agent_context_pressure', { runId, step });
        continue;
      }

      if (output.stopReason === 'tool_calls' && output.toolCalls && output.toolCalls.length > 0) {
        // Accumulate any text the assistant produced alongside tool calls
        if (output.content) {
          allAssistantText.push(output.content);
        }

        // Add assistant message with tool call metadata to conversation
        // We encode each tool call as a separate assistant entry with toolCallId/toolName
        for (const toolCall of output.toolCalls) {
          const callArgs = JSON.stringify(toolCall.arguments);

          emitEvent(eventEmitter, sessionId, runId, {
            type: 'tool_call',
            title: toolCall.name,
            summary: callArgs.slice(0, 200),
            status: 'pending',
          });

          // Append assistant tool-call message
          messages.push({
            role: 'assistant',
            content: callArgs,
            toolCallId: toolCall.id,
            toolName: toolCall.name,
          });

          // Execute via registry
          const ctx: ToolContext = {
            ...buildToolContext(),
            agentRunId: runId,
            fromAgent: true,
          };

          const result = await toolRegistry.run(toolCall.name, toolCall.arguments, ctx);

          let resultText: string;
          if (result.ok) {
            // Use PromptInjectionGuard to ensure page-data is wrapped
            // (registry already wraps, but we serialise for the LLM message)
            resultText = serializeToolResult(result.value);
          } else {
            // Tool error — report to model, never silently retry
            resultText = JSON.stringify({ error: result.error, details: result.details ?? null });
          }

          emitEvent(eventEmitter, sessionId, runId, {
            type: 'tool_result',
            title: toolCall.name,
            summary: resultText.slice(0, 200),
            status: result.ok ? 'ok' : 'error',
          });

          // Append tool result message
          messages.push({
            role: 'tool',
            content: resultText,
            toolCallId: toolCall.id,
            toolName: toolCall.name,
          });
        }
      }
    }

    // 7. Handle max-steps exhaustion
    if (step >= AGENT_MAX_STEPS && finalContent === undefined && runError === undefined) {
      finalContent = 'Max steps reached. Returning known evidence.';
      emitEvent(eventEmitter, sessionId, runId, {
        type: 'agent_message',
        title: 'Max steps reached',
        summary: finalContent,
        status: 'ok',
      });
      allAssistantText.push(finalContent);
    }

    // 8. Extract evidence refs from all assistant text
    const combinedText = allAssistantText.join('\n');
    const evidenceRefs = extractEvidenceRefs(combinedText);

    this.activeRuns.delete(runId);

    return {
      runId,
      finished: runError === undefined,
      finalContent,
      evidenceRefs,
      steps: step,
      error: runError,
    };
  }

  /** Cancel a specific run by runId. No-op if runId is unknown. */
  cancel(runId: string): void {
    const controller = this.activeRuns.get(runId);
    if (controller) {
      controller.abort();
      this.activeRuns.delete(runId);
    }
  }

  /** Cancel all active runs. Called on AppController shutdown. */
  cancelAll(): void {
    for (const [runId, controller] of this.activeRuns) {
      controller.abort();
      this.activeRuns.delete(runId);
    }
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function emitEvent(
  emitter: (e: ActivityEvent) => void,
  sessionId: string,
  runId: string,
  partial: Partial<ActivityEvent> & Pick<ActivityEvent, 'type' | 'title'>,
): void {
  const event: ActivityEvent = {
    id: randomUUID(),
    sessionId,
    startedAt: new Date().toISOString(),
    // Attach runId as part of category so the renderer can correlate events
    category: `agent_run:${runId}`,
    ...partial,
  };
  emitter(event);
}

function serializeToolResult(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

/** Merge two AbortSignals: aborts if either fires. */
function mergeSignals(
  a: AbortSignal,
  b: AbortSignal | undefined,
): AbortSignal {
  if (!b) return a;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (a.aborted || b.aborted) {
    controller.abort();
  } else {
    a.addEventListener('abort', abort, { once: true });
    b.addEventListener('abort', abort, { once: true });
  }
  return controller.signal;
}

/** Extract evidence references from text (inline — avoids circular dep). */
const EVIDENCE_REF_RE = /\b(?:network:req_\S+|console:msg_\S+|dom:[^\s,]+|screenshot:\S+)\b/g;

function extractEvidenceRefs(text: string): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(EVIDENCE_REF_RE)) {
    seen.add(match[0]);
  }
  return [...seen];
}
