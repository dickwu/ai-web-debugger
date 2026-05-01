/**
 * ProviderFactory — creates LLMProvider instances by name.
 * Spec Phase 4, §AC4.5.
 *
 * Security: reads API key from environment; never logs it.
 */

import type { LLMProvider, LLMToolCallOutput } from './LLMProvider.js';
import { MockLLMProvider } from './providers/MockLLMProvider.js';
import { AnthropicProvider } from './providers/AnthropicProvider.js';

export interface ProviderConfig {
  /** Environment variable name containing the API key. Default: 'LLM_API_KEY' */
  apiKeyEnvName?: string;
  /** Override model name. Default: 'claude-haiku-4-5-20251001' */
  model?: string;
  /** Override base URL for the Anthropic API. */
  baseUrl?: string;
  /** Max tokens per request. */
  maxTokens?: number;
  /** Explicit script for mock provider (AC4.1 default if omitted). */
  mockScript?: LLMToolCallOutput[];
}

const STUB_PROVIDER_NAME = 'anthropic-stub';

/** Stub provider returned when the API key is missing. */
class MissingKeyProvider implements LLMProvider {
  readonly name = STUB_PROVIDER_NAME;
  async completeWithTools(): Promise<LLMToolCallOutput> {
    return {
      stopReason: 'error',
      error: 'LLM_API_KEY missing',
    };
  }
}

/**
 * Create an LLMProvider by name.
 *
 * @param name  'mock' | 'anthropic'
 * @param config  Provider configuration options
 */
export function createProvider(
  name: 'mock' | 'anthropic' | string,
  config: ProviderConfig = {},
): LLMProvider {
  if (name === 'mock') {
    if (config.mockScript) {
      return new MockLLMProvider(config.mockScript);
    }
    return MockLLMProvider.fromAcceptanceScript();
  }

  if (name === 'anthropic') {
    const envName = config.apiKeyEnvName ?? 'LLM_API_KEY';
    const apiKey = process.env[envName];

    if (!apiKey) {
      return new MissingKeyProvider();
    }

    return new AnthropicProvider({
      apiKey,
      model: config.model ?? 'claude-haiku-4-5-20251001',
      baseUrl: config.baseUrl,
      maxTokens: config.maxTokens,
    });
  }

  throw new Error(`Unknown provider: ${name}`);
}
