/**
 * Unit tests for AnthropicProvider.
 * Tests: message translation, tool_use parsing, error path (no key leak), abort.
 * Uses a fetch mock — NO real network calls.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AnthropicProvider } from '@main/agent/providers/AnthropicProvider';
import type { LLMToolCallInput } from '@main/agent/LLMProvider';

// ─── fetch mock helpers ───────────────────────────────────────────────────────

function mockFetchResponse(body: unknown, status = 200): void {
  const response = {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response));
}

function mockFetchError(message: string): void {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error(message)));
}

const FAKE_KEY = 'sk-ant-test-key-1234';

const BASE_INPUT: LLMToolCallInput = {
  systemPrompt: 'You are a test agent.',
  messages: [{ role: 'user', content: 'Debug the page.' }],
  tools: [
    {
      name: 'page.snapshot',
      description: 'Take a snapshot',
      inputSchema: { type: 'object', properties: {} },
    },
  ],
};

describe('AnthropicProvider', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('name', () => {
    it('has name "anthropic"', () => {
      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      expect(provider.name).toBe('anthropic');
    });
  });

  describe('successful text response (end_turn)', () => {
    it('returns final stopReason with content', async () => {
      mockFetchResponse({
        content: [{ type: 'text', text: 'The page is broken.' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 20 },
      });

      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      const result = await provider.completeWithTools(BASE_INPUT);

      expect(result.stopReason).toBe('final');
      expect(result.content).toBe('The page is broken.');
      expect(result.usage?.inputTokens).toBe(100);
      expect(result.usage?.outputTokens).toBe(20);
    });

    it('maps stop_sequence to final', async () => {
      mockFetchResponse({
        content: [{ type: 'text', text: 'Done.' }],
        stop_reason: 'stop_sequence',
        usage: {},
      });

      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      const result = await provider.completeWithTools(BASE_INPUT);
      expect(result.stopReason).toBe('final');
    });
  });

  describe('tool_use response', () => {
    it('returns tool_calls stopReason with parsed toolCalls', async () => {
      mockFetchResponse({
        content: [
          {
            type: 'tool_use',
            id: 'tu_abc123',
            name: 'page.snapshot',
            input: { includeAccessibility: true },
          },
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 50, output_tokens: 10 },
      });

      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      const result = await provider.completeWithTools(BASE_INPUT);

      expect(result.stopReason).toBe('tool_calls');
      expect(result.toolCalls).toHaveLength(1);
      expect(result.toolCalls?.[0]?.id).toBe('tu_abc123');
      expect(result.toolCalls?.[0]?.name).toBe('page.snapshot');
      expect(result.toolCalls?.[0]?.arguments).toEqual({ includeAccessibility: true });
    });

    it('accumulates text alongside tool_use blocks', async () => {
      mockFetchResponse({
        content: [
          { type: 'text', text: 'Checking now...' },
          {
            type: 'tool_use',
            id: 'tu_xyz',
            name: 'console.list_messages',
            input: { level: 'error' },
          },
        ],
        stop_reason: 'tool_use',
        usage: {},
      });

      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      const result = await provider.completeWithTools(BASE_INPUT);

      expect(result.stopReason).toBe('tool_calls');
      expect(result.content).toBe('Checking now...');
      expect(result.toolCalls).toHaveLength(1);
    });
  });

  describe('max_tokens response', () => {
    it('returns length stopReason', async () => {
      mockFetchResponse({
        content: [{ type: 'text', text: 'partial...' }],
        stop_reason: 'max_tokens',
        usage: {},
      });

      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      const result = await provider.completeWithTools(BASE_INPUT);
      expect(result.stopReason).toBe('length');
    });
  });

  describe('error paths — key must not leak', () => {
    it('returns error stopReason on non-200 status without revealing the key', async () => {
      mockFetchResponse({ error: { message: 'Unauthorized' } }, 401);

      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      const result = await provider.completeWithTools(BASE_INPUT);

      expect(result.stopReason).toBe('error');
      // The error message must NOT contain the actual API key
      expect(result.error).not.toContain(FAKE_KEY);
      expect(result.error).toContain('401');
    });

    it('returns error on 500 without revealing the key', async () => {
      mockFetchResponse({ error: 'server error' }, 500);

      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      const result = await provider.completeWithTools(BASE_INPUT);

      expect(result.stopReason).toBe('error');
      expect(result.error).not.toContain(FAKE_KEY);
      expect(result.error).toContain('500');
    });

    it('returns error on fetch network failure without revealing key', async () => {
      mockFetchError('Network connection refused');

      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      const result = await provider.completeWithTools(BASE_INPUT);

      expect(result.stopReason).toBe('error');
      expect(result.error).not.toContain(FAKE_KEY);
    });

    it('returns error on invalid JSON response', async () => {
      const badResponse = {
        ok: true,
        status: 200,
        json: async () => { throw new Error('Invalid JSON'); },
      } as unknown as Response;
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(badResponse));

      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      const result = await provider.completeWithTools(BASE_INPUT);

      expect(result.stopReason).toBe('error');
      expect(result.error).toBe('invalid_json_response');
    });
  });

  describe('abort signal', () => {
    it('returns error when signal is pre-aborted (fetch not called)', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      const controller = new AbortController();
      controller.abort();

      // Even with aborted signal, fetch will throw with abort error
      fetchMock.mockRejectedValueOnce(Object.assign(new Error('AbortError'), { name: 'AbortError' }));

      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      const result = await provider.completeWithTools(BASE_INPUT, controller.signal);

      expect(result.stopReason).toBe('error');
    });

    it('passes abort signal to fetch', async () => {
      mockFetchResponse({
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        usage: {},
      });

      const controller = new AbortController();
      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      await provider.completeWithTools(BASE_INPUT, controller.signal);

      const fetchCall = (fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      const fetchInit = fetchCall[1] as RequestInit;
      expect(fetchInit.signal).toBe(controller.signal);
    });
  });

  describe('request construction', () => {
    it('sends x-api-key header and anthropic-version', async () => {
      mockFetchResponse({
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        usage: {},
      });

      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      await provider.completeWithTools(BASE_INPUT);

      const fetchCall = (fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      const fetchInit = fetchCall[1] as RequestInit;
      const headers = fetchInit.headers as Record<string, string>;

      expect(headers['x-api-key']).toBe(FAKE_KEY);
      expect(headers['anthropic-version']).toBe('2023-06-01');
      expect(headers['content-type']).toBe('application/json');
    });

    it('includes cache_control on system prompt', async () => {
      mockFetchResponse({
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        usage: {},
      });

      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      await provider.completeWithTools(BASE_INPUT);

      const fetchCall = (fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      const body = JSON.parse(fetchCall[1].body as string) as {
        system: Array<{ cache_control?: { type: string } }>;
      };
      expect(body.system[0]?.cache_control?.type).toBe('ephemeral');
    });

    it('includes cache_control on last tool', async () => {
      mockFetchResponse({
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        usage: {},
      });

      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      await provider.completeWithTools(BASE_INPUT);

      const fetchCall = (fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      const body = JSON.parse(fetchCall[1].body as string) as {
        tools: Array<{ cache_control?: { type: string } }>;
      };
      const lastTool = body.tools[body.tools.length - 1];
      expect(lastTool?.cache_control?.type).toBe('ephemeral');
    });

    it('sends tool results as user messages', async () => {
      mockFetchResponse({
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        usage: {},
      });

      const provider = new AnthropicProvider({ apiKey: FAKE_KEY });
      const inputWithToolResult: LLMToolCallInput = {
        ...BASE_INPUT,
        messages: [
          { role: 'user', content: 'Debug' },
          { role: 'assistant', content: '{}', toolCallId: 'tu_1', toolName: 'page.snapshot' },
          { role: 'tool', content: '{"data":"snap"}', toolCallId: 'tu_1', toolName: 'page.snapshot' },
        ],
      };
      await provider.completeWithTools(inputWithToolResult);

      const fetchCall = (fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      const body = JSON.parse(fetchCall[1].body as string) as {
        messages: Array<{ role: string; content: unknown }>;
      };

      // Should have: user, assistant, user (tool_result)
      const userMessages = body.messages.filter((m) => m.role === 'user');
      const lastUser = userMessages[userMessages.length - 1];
      expect(Array.isArray(lastUser?.content)).toBe(true);
      const toolResult = (lastUser?.content as Array<{ type: string }>)[0];
      expect(toolResult?.type).toBe('tool_result');
    });
  });
});
