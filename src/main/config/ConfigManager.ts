/**
 * ConfigManager — layered configuration loader.
 * Spec §18.12.
 *
 * Layer order (later wins):
 *   1. Built-in defaults
 *   2. User config: userData/config.json
 *   3. Project config: cwd/ai-web-debugger.json
 *   4. Environment: AI_WEB_DEBUGGER_* env vars
 *
 * AI_WEB_DEBUGGER_LLM_API_KEY is read ONLY into a separate secretEnv map
 * that is never serialized in get() output.
 */

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { logger } from '../logging/logger.js';

// ─── AppConfig shape ─────────────────────────────────────────────────────────

export interface AppConfig {
  capture: {
    maxTextBodyBytes: number;
    preserveLogAcrossNavigations: boolean;
    captureResponseBodies: boolean;
    captureRequestPostData: boolean;
    redactSecrets: boolean;
    allowPrivateNetworkTargets: boolean;
    allowedDomains?: string[];
    blockedDomains?: string[];
  };
  security: {
    blockPrivateNetwork: boolean;
    allowedDomains?: string[];
    actionPolicy?: {
      allow?: string[];
      confirm?: string[];
      deny?: string[];
    };
  };
  browser: {
    defaultViewport: { width: number; height: number };
    userAgent?: string;
    locale?: string;
    timezone?: string;
  };
  sessions: {
    maxScreenshots: number;
    sessionDir?: string;
    retentionDays: number;
  };
  llm: {
    model: string;
    maxTokens: number;
    temperature: number;
  };
}

// ─── Built-in defaults ───────────────────────────────────────────────────────

const BUILT_IN_DEFAULTS: AppConfig = {
  capture: {
    maxTextBodyBytes: 2_000_000,
    preserveLogAcrossNavigations: true,
    captureResponseBodies: true,
    captureRequestPostData: true,
    redactSecrets: true,
    allowPrivateNetworkTargets: false,
  },
  security: {
    blockPrivateNetwork: true,
    actionPolicy: {
      allow: ['navigate', 'snapshot', 'get', 'wait', 'dialog'],
      confirm: ['click', 'fill', 'interact', 'eval-readonly'],
      deny: ['eval', 'network', 'state', 'download', 'upload'],
    },
  },
  browser: {
    defaultViewport: { width: 1280, height: 800 },
  },
  sessions: {
    maxScreenshots: 50,
    retentionDays: 7,
  },
  llm: {
    model: 'claude-3-5-sonnet-20241022',
    maxTokens: 8192,
    temperature: 0,
  },
};

// ─── Simple validator ────────────────────────────────────────────────────────
// (inline in ConfigManager.validate below)

// ─── Env var mapping ─────────────────────────────────────────────────────────

const ENV_MAPPING: ReadonlyArray<{ env: string; path: string; type: 'boolean' | 'number' | 'string' }> = [
  { env: 'AI_WEB_DEBUGGER_BLOCK_PRIVATE_NETWORK', path: 'security.blockPrivateNetwork', type: 'boolean' },
  { env: 'AI_WEB_DEBUGGER_CAPTURE_RESPONSE_BODIES', path: 'capture.captureResponseBodies', type: 'boolean' },
  { env: 'AI_WEB_DEBUGGER_REDACT_SECRETS', path: 'capture.redactSecrets', type: 'boolean' },
  { env: 'AI_WEB_DEBUGGER_ALLOW_PRIVATE_NETWORK', path: 'capture.allowPrivateNetworkTargets', type: 'boolean' },
  { env: 'AI_WEB_DEBUGGER_MAX_SCREENSHOTS', path: 'sessions.maxScreenshots', type: 'number' },
  { env: 'AI_WEB_DEBUGGER_LLM_MODEL', path: 'llm.model', type: 'string' },
  { env: 'AI_WEB_DEBUGGER_LLM_MAX_TOKENS', path: 'llm.maxTokens', type: 'number' },
];

// Keys read from env but NEVER placed in the public config
const SECRET_ENV_KEYS = new Set(['AI_WEB_DEBUGGER_LLM_API_KEY']);

function setDotPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]!;
    if (typeof cur[key] !== 'object' || cur[key] === null) {
      cur[key] = {};
    }
    cur = cur[key] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]!] = value;
}

function getDotPath(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split('.');
  let cur: unknown = obj;
  for (const key of parts) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

// ─── Deep merge ───────────────────────────────────────────────────────────────

function deepMerge(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, val] of Object.entries(override)) {
    if (val !== null && typeof val === 'object' && !Array.isArray(val) &&
        result[key] !== null && typeof result[key] === 'object' && !Array.isArray(result[key])) {
      result[key] = deepMerge(
        result[key] as Record<string, unknown>,
        val as Record<string, unknown>,
      );
    } else if (val !== undefined) {
      result[key] = val;
    }
  }
  return result;
}

// ─── ConfigManager ───────────────────────────────────────────────────────────

export class ConfigManager {
  private config: AppConfig;
  /** API keys and other secrets — never serialized in get() output. */
  private readonly secretEnv: Map<string, string> = new Map();

  constructor(userDataPath?: string) {
    this.config = this.load(userDataPath);
  }

  /** Return the current merged config (never contains secrets). */
  get(): AppConfig {
    return this.config;
  }

  /** Get a value at a dot-separated path. */
  getPath(dotPath: string): unknown {
    return getDotPath(this.config as unknown as Record<string, unknown>, dotPath);
  }

  /** Merge a partial config patch (does not persist). */
  set(patch: Partial<AppConfig>): void {
    this.config = deepMerge(
      this.config as unknown as Record<string, unknown>,
      patch as unknown as Record<string, unknown>,
    ) as unknown as AppConfig;
  }

  /** Get a secret env value (e.g. LLM API key). Returns undefined if not set. */
  getSecret(key: string): string | undefined {
    return this.secretEnv.get(key);
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private load(userDataPath?: string): AppConfig {
    let config: Record<string, unknown> = JSON.parse(JSON.stringify(BUILT_IN_DEFAULTS)) as Record<string, unknown>;

    // Layer 2: user config
    if (userDataPath) {
      const userConfigPath = join(userDataPath, 'config.json');
      const userConfig = this.tryReadJson(userConfigPath);
      if (userConfig) {
        config = deepMerge(config, userConfig);
        logger.info('config_loaded_user', { path: userConfigPath });
      }
    }

    // Layer 3: project config
    const projectConfigPath = join(process.cwd(), 'ai-web-debugger.json');
    const projectConfig = this.tryReadJson(projectConfigPath);
    if (projectConfig) {
      config = deepMerge(config, projectConfig);
      logger.info('config_loaded_project', { path: projectConfigPath });
    }

    // Layer 4: env vars
    return this.applyEnvVars(config as unknown as AppConfig);
  }

  private tryReadJson(filePath: string): Record<string, unknown> | null {
    if (!existsSync(filePath)) return null;
    try {
      const text = readFileSync(filePath, 'utf-8');
      return JSON.parse(text) as Record<string, unknown>;
    } catch (err) {
      logger.warn('config_read_failed', { path: filePath, error: String(err) });
      return null;
    }
  }

  private applyEnvVars(config: AppConfig): AppConfig {
    const mutable = JSON.parse(JSON.stringify(config)) as Record<string, unknown>;

    // Handle secret keys first — read but never put in public config
    for (const key of SECRET_ENV_KEYS) {
      const val = process.env[key];
      if (val !== undefined) {
        this.secretEnv.set(key, val);
      }
    }

    for (const mapping of ENV_MAPPING) {
      const val = process.env[mapping.env];
      if (val === undefined) continue;

      let parsed: boolean | number | string;
      if (mapping.type === 'boolean') {
        parsed = val.toLowerCase() === 'true' || val === '1';
      } else if (mapping.type === 'number') {
        parsed = Number(val);
        if (isNaN(parsed)) continue;
      } else {
        parsed = val;
      }

      setDotPath(mutable, mapping.path, parsed);
    }

    return mutable as unknown as AppConfig;
  }

  validate(config: AppConfig): string[] {
    const errors: string[] = [];
    const obj = config as unknown as Record<string, unknown>;

    if (typeof obj.capture === 'object' && obj.capture !== null) {
      const c = obj.capture as Record<string, unknown>;
      if (typeof c.maxTextBodyBytes !== 'number') {
        errors.push('capture.maxTextBodyBytes must be a number');
      }
    }

    return errors;
  }

  getDotPath(obj: Record<string, unknown>, path: string): unknown {
    return getDotPath(obj, path);
  }
}
