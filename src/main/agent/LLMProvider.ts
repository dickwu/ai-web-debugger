/**
 * LLMProvider — interface for LLM backends used by AgentRunner.
 * Spec §8 (AgentRunner), Phase 4.
 */

export interface LLMProvider {
  name: string;
  completeWithTools(input: LLMToolCallInput, signal?: AbortSignal): Promise<LLMToolCallOutput>;
}

export interface LLMToolCallInput {
  systemPrompt: string;
  messages: Array<LLMMessage>;
  tools: Array<LLMToolDescriptor>;
  maxTokens?: number;
  temperature?: number;
}

export interface LLMMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  toolName?: string;
  toolCallId?: string;
}

export interface LLMToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>; // JSON Schema for the tool input
}

export interface LLMToolCallOutput {
  content?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: unknown }>;
  stopReason: 'tool_calls' | 'final' | 'length' | 'error';
  usage?: { inputTokens?: number; outputTokens?: number };
  error?: string;
}
