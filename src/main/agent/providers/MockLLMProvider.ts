/**
 * MockLLMProvider — deterministic provider for unit tests and AC4.1.
 * Plays back a fixed script of LLMToolCallOutput in order.
 * After the script is exhausted, returns { stopReason: 'final', content: 'mock done' }.
 */

import type { LLMProvider, LLMToolCallInput, LLMToolCallOutput } from '../LLMProvider.js';

export class MockLLMProvider implements LLMProvider {
  readonly name = 'mock';
  private readonly script: LLMToolCallOutput[];
  private index = 0;

  constructor(script: LLMToolCallOutput[]) {
    this.script = script;
  }

  async completeWithTools(
    _input: LLMToolCallInput,
    signal?: AbortSignal,
  ): Promise<LLMToolCallOutput> {
    if (signal?.aborted) {
      return { stopReason: 'error', error: 'aborted' };
    }

    if (this.index < this.script.length) {
      const result = this.script[this.index++];
      return result;
    }

    return { stopReason: 'final', content: 'mock done' };
  }

  /**
   * Default acceptance test script:
   * Turns 1–4 each request one tool call, then turn 5 is the final answer.
   */
  static fromAcceptanceScript(): MockLLMProvider {
    const script: LLMToolCallOutput[] = [
      {
        stopReason: 'tool_calls',
        toolCalls: [{ id: 'call_1', name: 'page.snapshot', arguments: {} }],
      },
      {
        stopReason: 'tool_calls',
        toolCalls: [
          {
            id: 'call_2',
            name: 'console.list_messages',
            arguments: { level: 'error' },
          },
        ],
      },
      {
        stopReason: 'tool_calls',
        toolCalls: [
          {
            id: 'call_3',
            name: 'network.list_requests',
            arguments: { failedOnly: true },
          },
        ],
      },
      {
        stopReason: 'tool_calls',
        toolCalls: [
          {
            id: 'call_4',
            name: 'diagnostics.summarize_current_page',
            arguments: {},
          },
        ],
      },
      {
        stopReason: 'final',
        content: 'Diagnosis: see evidence in tool results.',
      },
    ];

    return new MockLLMProvider(script);
  }
}
