/**
 * Unit tests for MockLLMProvider.
 * Tests: script playback, exhaustion fallback, abort signal, fromAcceptanceScript.
 */

import { describe, it, expect } from 'vitest';
import { MockLLMProvider } from '@main/agent/providers/MockLLMProvider';
import type { LLMToolCallOutput } from '@main/agent/LLMProvider';

describe('MockLLMProvider', () => {
  describe('script playback', () => {
    it('plays back script entries in order', async () => {
      const script: LLMToolCallOutput[] = [
        { stopReason: 'tool_calls', toolCalls: [{ id: 'c1', name: 'tool.a', arguments: {} }] },
        { stopReason: 'final', content: 'done' },
      ];
      const provider = new MockLLMProvider(script);

      const first = await provider.completeWithTools({
        systemPrompt: '',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      });
      expect(first.stopReason).toBe('tool_calls');
      expect(first.toolCalls?.[0]?.name).toBe('tool.a');

      const second = await provider.completeWithTools({
        systemPrompt: '',
        messages: [],
        tools: [],
      });
      expect(second.stopReason).toBe('final');
      expect(second.content).toBe('done');
    });

    it('returns fallback when script is exhausted', async () => {
      const provider = new MockLLMProvider([
        { stopReason: 'final', content: 'first' },
      ]);

      // Consume the only entry
      await provider.completeWithTools({ systemPrompt: '', messages: [], tools: [] });

      // Next call should use fallback
      const fallback = await provider.completeWithTools({
        systemPrompt: '',
        messages: [],
        tools: [],
      });
      expect(fallback.stopReason).toBe('final');
      expect(fallback.content).toBe('mock done');
    });

    it('returns fallback for empty script immediately', async () => {
      const provider = new MockLLMProvider([]);
      const result = await provider.completeWithTools({
        systemPrompt: '',
        messages: [],
        tools: [],
      });
      expect(result.stopReason).toBe('final');
      expect(result.content).toBe('mock done');
    });
  });

  describe('abort signal', () => {
    it('returns error stopReason when signal is pre-aborted', async () => {
      const controller = new AbortController();
      controller.abort();
      const provider = new MockLLMProvider([{ stopReason: 'final', content: 'x' }]);

      const result = await provider.completeWithTools(
        { systemPrompt: '', messages: [], tools: [] },
        controller.signal,
      );
      expect(result.stopReason).toBe('error');
      expect(result.error).toBe('aborted');
    });
  });

  describe('fromAcceptanceScript', () => {
    it('has name "mock"', () => {
      const provider = MockLLMProvider.fromAcceptanceScript();
      expect(provider.name).toBe('mock');
    });

    it('plays back 4 tool_calls then final', async () => {
      const provider = MockLLMProvider.fromAcceptanceScript();
      const input = { systemPrompt: '', messages: [{ role: 'user' as const, content: 'task' }], tools: [] };

      const t1 = await provider.completeWithTools(input);
      expect(t1.stopReason).toBe('tool_calls');
      expect(t1.toolCalls?.[0]?.name).toBe('page.snapshot');

      const t2 = await provider.completeWithTools(input);
      expect(t2.stopReason).toBe('tool_calls');
      expect(t2.toolCalls?.[0]?.name).toBe('console.list_messages');

      const t3 = await provider.completeWithTools(input);
      expect(t3.stopReason).toBe('tool_calls');
      expect(t3.toolCalls?.[0]?.name).toBe('network.list_requests');

      const t4 = await provider.completeWithTools(input);
      expect(t4.stopReason).toBe('tool_calls');
      expect(t4.toolCalls?.[0]?.name).toBe('diagnostics.summarize_current_page');

      const t5 = await provider.completeWithTools(input);
      expect(t5.stopReason).toBe('final');
      expect(t5.content).toBe('Diagnosis: see evidence in tool results.');

      // After exhaustion: fallback
      const t6 = await provider.completeWithTools(input);
      expect(t6.stopReason).toBe('final');
      expect(t6.content).toBe('mock done');
    });

    it('default tool calls have expected argument shapes', async () => {
      const provider = MockLLMProvider.fromAcceptanceScript();
      const input = { systemPrompt: '', messages: [], tools: [] };

      const t1 = await provider.completeWithTools(input);
      expect(t1.toolCalls?.[0]?.arguments).toEqual({});

      const t2 = await provider.completeWithTools(input);
      expect(t2.toolCalls?.[0]?.arguments).toEqual({ level: 'error' });

      const t3 = await provider.completeWithTools(input);
      expect(t3.toolCalls?.[0]?.arguments).toEqual({ failedOnly: true });

      const t4 = await provider.completeWithTools(input);
      expect(t4.toolCalls?.[0]?.arguments).toEqual({});
    });
  });
});
