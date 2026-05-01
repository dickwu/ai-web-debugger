/**
 * AnthropicProvider — calls Anthropic Messages API via fetch (no SDK dep).
 * Implements LLMProvider with tool_use loop, prompt caching, and abort support.
 * Spec Phase 4, §AC4.5.
 *
 * Security: API key is NEVER logged or included in any error message.
 */

import type {
  LLMProvider,
  LLMToolCallInput,
  LLMToolCallOutput,
  LLMMessage,
  LLMToolDescriptor,
} from '../LLMProvider.js';

export interface AnthropicProviderConfig {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  maxTokens?: number;
}

const DEFAULT_MODEL = 'claude-haiku-4-5-20251001';
const DEFAULT_BASE_URL = 'https://api.anthropic.com';
const DEFAULT_MAX_TOKENS = 4096;
const ANTHROPIC_VERSION = '2023-06-01';

// ─── Anthropic API shapes ─────────────────────────────────────────────────────

interface AnthropicTextBlock {
  type: 'text';
  text: string;
}

interface AnthropicToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: unknown;
}

type AnthropicContentBlock = AnthropicTextBlock | AnthropicToolUseBlock;

interface AnthropicToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
}

interface AnthropicUserMessage {
  role: 'user';
  content: string | AnthropicToolResultBlock[];
}

interface AnthropicAssistantMessage {
  role: 'assistant';
  content: AnthropicContentBlock[];
}

type AnthropicMessage = AnthropicUserMessage | AnthropicAssistantMessage;

interface AnthropicTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  cache_control?: { type: 'ephemeral' };
}

interface AnthropicSystemBlock {
  type: 'text';
  text: string;
  cache_control?: { type: 'ephemeral' };
}

interface AnthropicResponse {
  content: AnthropicContentBlock[];
  stop_reason: 'end_turn' | 'tool_use' | 'max_tokens' | 'stop_sequence' | string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
}

// ─── AnthropicProvider ────────────────────────────────────────────────────────

export class AnthropicProvider implements LLMProvider {
  readonly name = 'anthropic';
  private readonly apiKey: string;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly defaultMaxTokens: number;

  constructor(config: AnthropicProviderConfig) {
    this.apiKey = config.apiKey;
    this.model = config.model ?? DEFAULT_MODEL;
    this.baseUrl = config.baseUrl ?? DEFAULT_BASE_URL;
    this.defaultMaxTokens = config.maxTokens ?? DEFAULT_MAX_TOKENS;
  }

  async completeWithTools(
    input: LLMToolCallInput,
    signal?: AbortSignal,
  ): Promise<LLMToolCallOutput> {
    const anthropicMessages = translateMessages(input.messages);
    const anthropicTools = translateTools(input.tools);
    const systemBlocks = buildSystemBlocks(input.systemPrompt);

    const body = {
      model: this.model,
      max_tokens: input.maxTokens ?? this.defaultMaxTokens,
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      system: systemBlocks,
      tools: anthropicTools,
      messages: anthropicMessages,
    };

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'x-api-key': this.apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (signal?.aborted) {
        return { stopReason: 'error', error: 'aborted' };
      }
      const message = err instanceof Error ? err.message : String(err);
      return { stopReason: 'error', error: `fetch_failed: ${message}` };
    }

    if (!response.ok) {
      // Never include the API key in error messages.
      // Redact body to avoid leaking sensitive info.
      return {
        stopReason: 'error',
        error: `${response.status}: response_body_redacted`,
      };
    }

    let data: AnthropicResponse;
    try {
      data = (await response.json()) as AnthropicResponse;
    } catch {
      return { stopReason: 'error', error: 'invalid_json_response' };
    }

    return translateResponse(data);
  }
}

// ─── Translation helpers ──────────────────────────────────────────────────────

function buildSystemBlocks(systemPrompt: string): AnthropicSystemBlock[] {
  return [
    {
      type: 'text',
      text: systemPrompt,
      // Apply prompt caching — system prompt rarely changes across turns.
      cache_control: { type: 'ephemeral' },
    },
  ];
}

function translateTools(tools: LLMToolDescriptor[]): AnthropicTool[] {
  return tools.map((t, index) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema,
    // Cache all tools on the last entry (the tools list rarely changes).
    ...(index === tools.length - 1 ? { cache_control: { type: 'ephemeral' as const } } : {}),
  }));
}

function translateMessages(messages: LLMMessage[]): AnthropicMessage[] {
  const result: AnthropicMessage[] = [];

  // We need to reconstruct the Anthropic message history from the flat LLMMessage array.
  // Rules:
  //   - role=user  → { role: 'user', content: string }
  //   - role=tool  → grouped into a user message as tool_result blocks
  //   - role=assistant (no toolCalls) → { role: 'assistant', content: [{ type: 'text', text }] }
  //   - assistant messages that precede tool results need their tool_use blocks reconstructed

  let i = 0;
  while (i < messages.length) {
    const msg = messages[i];

    if (msg.role === 'user') {
      result.push({ role: 'user', content: msg.content });
      i++;
    } else if (msg.role === 'assistant') {
      // Peek ahead to collect any tool messages that follow
      const assistantContent: AnthropicContentBlock[] = [];
      if (msg.content) {
        assistantContent.push({ type: 'text', text: msg.content });
      }

      // Look at subsequent messages to find tool calls encoded as assistant messages
      // (AgentRunner serialises tool calls as assistant messages with toolCallId)
      // If toolCallId is set, this assistant message represents a tool_use block
      if (msg.toolCallId && msg.toolName) {
        assistantContent.push({
          type: 'tool_use',
          id: msg.toolCallId,
          name: msg.toolName,
          input: msg.content ? tryParseJson(msg.content) : {},
        });
      }

      // Collect consecutive tool result messages that follow
      let j = i + 1;
      const toolResults: AnthropicToolResultBlock[] = [];
      while (j < messages.length && messages[j].role === 'tool') {
        const toolMsg = messages[j];
        toolResults.push({
          type: 'tool_result',
          tool_use_id: toolMsg.toolCallId ?? '',
          content: toolMsg.content,
        });
        j++;
      }

      result.push({ role: 'assistant', content: assistantContent });

      if (toolResults.length > 0) {
        result.push({ role: 'user', content: toolResults });
        i = j;
      } else {
        i++;
      }
    } else if (msg.role === 'tool') {
      // Tool messages without a preceding assistant message: group as user message
      const toolResults: AnthropicToolResultBlock[] = [];
      while (i < messages.length && messages[i].role === 'tool') {
        const toolMsg = messages[i];
        toolResults.push({
          type: 'tool_result',
          tool_use_id: toolMsg.toolCallId ?? '',
          content: toolMsg.content,
        });
        i++;
      }
      result.push({ role: 'user', content: toolResults });
    } else {
      i++;
    }
  }

  return result;
}

function translateResponse(data: AnthropicResponse): LLMToolCallOutput {
  let textContent = '';
  const toolCalls: Array<{ id: string; name: string; arguments: unknown }> = [];

  for (const block of data.content) {
    if (block.type === 'text') {
      textContent += block.text;
    } else if (block.type === 'tool_use') {
      toolCalls.push({
        id: block.id,
        name: block.name,
        arguments: block.input,
      });
    }
  }

  const stopReason = mapStopReason(data.stop_reason);

  return {
    ...(textContent ? { content: textContent } : {}),
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    stopReason,
    usage: {
      inputTokens: data.usage?.input_tokens,
      outputTokens: data.usage?.output_tokens,
    },
  };
}

function mapStopReason(
  raw: string,
): 'tool_calls' | 'final' | 'length' | 'error' {
  if (raw === 'tool_use') return 'tool_calls';
  if (raw === 'end_turn' || raw === 'stop_sequence') return 'final';
  if (raw === 'max_tokens') return 'length';
  return 'final';
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}
