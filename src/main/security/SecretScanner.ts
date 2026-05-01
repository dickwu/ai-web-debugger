/**
 * SecretScanner — defensive double-check for secrets in tool outputs.
 * Spec §18.9.
 *
 * Runs AFTER Redactor. Does NOT strip — only logs warnings.
 * Detects: AWS access keys, Bearer tokens, JWTs, OpenAI sk-, Anthropic sk-ant-.
 */

// ─── Patterns ────────────────────────────────────────────────────────────────

const SECRET_PATTERNS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  {
    name: 'aws_access_key',
    // AWS access key IDs: AKIA followed by 16 uppercase alphanumeric chars
    pattern: /AKIA[0-9A-Z]{16}/,
  },
  {
    name: 'bearer_token',
    // Bearer tokens in authorization headers
    pattern: /Bearer\s+[A-Za-z0-9\-._~+/]+=*/i,
  },
  {
    name: 'jwt',
    // JSON Web Tokens: three base64url parts separated by dots
    pattern: /eyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/,
  },
  {
    name: 'openai_key',
    // OpenAI API keys
    pattern: /sk-[A-Za-z0-9]{20,}/,
  },
  {
    name: 'anthropic_key',
    // Anthropic API keys
    pattern: /sk-ant-[A-Za-z0-9\-_]{20,}/,
  },
];

// ─── Result types ────────────────────────────────────────────────────────────

export interface SecretMatch {
  path: string;
  hit: string;
}

export interface ScanResult {
  found: boolean;
  matches: SecretMatch[];
}

// ─── Scanner ────────────────────────────────────────────────────────────────

/**
 * Recursively walk a value and scan string leaves for secret patterns.
 * Pure function — no side effects.
 */
export function scan(value: unknown): ScanResult {
  const matches: SecretMatch[] = [];
  walkValue(value, '$', matches);
  return { found: matches.length > 0, matches };
}

function walkValue(value: unknown, path: string, matches: SecretMatch[]): void {
  if (typeof value === 'string') {
    scanString(value, path, matches);
  } else if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      walkValue(value[i], `${path}[${i}]`, matches);
    }
  } else if (value !== null && typeof value === 'object') {
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      walkValue(val, `${path}.${key}`, matches);
    }
  }
  // primitives other than string: skip
}

function scanString(text: string, path: string, matches: SecretMatch[]): void {
  for (const { name, pattern } of SECRET_PATTERNS) {
    const match = pattern.exec(text);
    if (match) {
      matches.push({ path, hit: `${name}:${match[0].slice(0, 12)}...` });
    }
  }
}

/**
 * Class wrapper for DI / testing — delegates to the pure scan() function.
 */
export class SecretScanner {
  scan(value: unknown): ScanResult {
    return scan(value);
  }
}
