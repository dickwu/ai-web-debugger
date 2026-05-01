/**
 * Redactor — pure functions for masking sensitive data.
 *
 * Per spec §10.5. No Electron dependencies — fully unit-testable.
 * All methods are on the Redactor class so tests can swap rules.
 */

// ─── Sensitive header names (case-insensitive match) ──────────────────────────

const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'access-token',
  'refresh-token',
  'proxy-authorization',
]);

// ─── Sensitive JSON body key names (case-insensitive match) ───────────────────

const SENSITIVE_JSON_KEYS = new Set([
  'password',
  'token',
  'secret',
  'apikey',
  'apisecret',
  'authorization',
  'accesstoken',
  'refreshtoken',
  'clientsecret',
  'privatekey',
]);

// ─── Sensitive URL query parameter names ─────────────────────────────────────

const SENSITIVE_QUERY_PARAMS = new Set([
  'token',
  'key',
  'secret',
  'password',
  'code',
  'session',
  'auth',
  'access_token',
  'refresh_token',
  'id_token',
]);

// ─── Text mimetypes that should be processed as text ────────────────────────

const TEXT_MIME_PREFIXES = [
  'text/',
  'application/json',
  'application/javascript',
  'application/xml',
  'application/x-www-form-urlencoded',
  'image/svg+xml',
];

const BINARY_MIME_PREFIXES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/tiff',
  'image/ico',
  'audio/',
  'video/',
  'application/octet-stream',
  'application/zip',
  'application/pdf',
  'application/x-tar',
  'application/x-gzip',
  'application/wasm',
  'font/',
];

// JWT regex: three base64url segments separated by dots, first starts with eyJ
const JWT_REGEX = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
// Bearer token in Authorization header value
const BEARER_REGEX = /^Bearer\s+\S+/i;

export function isBinaryMime(mimeType: string | undefined): boolean {
  if (!mimeType) return false;
  const mime = mimeType.toLowerCase().split(';')[0]?.trim() ?? '';
  for (const prefix of BINARY_MIME_PREFIXES) {
    if (mime.startsWith(prefix)) return true;
  }
  // If not explicitly text, treat as binary if none of the text prefixes match
  return false;
}

export function isTextMime(mimeType: string | undefined): boolean {
  if (!mimeType) return false;
  const mime = mimeType.toLowerCase().split(';')[0]?.trim() ?? '';
  for (const prefix of TEXT_MIME_PREFIXES) {
    if (mime.startsWith(prefix)) return true;
  }
  return false;
}

export class Redactor {
  /**
   * Redact sensitive HTTP header values.
   * For Authorization Bearer, outputs "Bearer ***".
   * For others, outputs "***".
   */
  redactHeaders(headers: Record<string, string>): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers)) {
      if (SENSITIVE_HEADER_NAMES.has(key.toLowerCase())) {
        if (key.toLowerCase() === 'authorization' && BEARER_REGEX.test(value)) {
          result[key] = 'Bearer ***';
        } else {
          result[key] = '***';
        }
      } else {
        result[key] = value;
      }
    }
    return result;
  }

  /**
   * Mask JWT tokens in text (replaces middle segment with ***).
   */
  redactJwt(text: string): string {
    return text.replace(JWT_REGEX, (match) => {
      const parts = match.split('.');
      // parts[0] = header, parts[1] = payload, parts[2] = signature
      return `${parts[0] ?? ''}.***.${'***'}`;
    });
  }

  /**
   * Deep-walk a parsed JSON value and mask values for sensitive keys.
   */
  redactJsonBody(value: unknown): unknown {
    if (value === null || value === undefined) return value;
    if (Array.isArray(value)) {
      return value.map((item) => this.redactJsonBody(item));
    }
    if (typeof value === 'object') {
      const result: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
        if (SENSITIVE_JSON_KEYS.has(key.toLowerCase())) {
          result[key] = '***';
        } else {
          result[key] = this.redactJsonBody(val);
        }
      }
      return result;
    }
    return value;
  }

  /**
   * Mask sensitive query parameters in a URL.
   */
  redactUrl(url: string): string {
    try {
      const parsed = new URL(url);
      let changed = false;
      for (const [param] of parsed.searchParams) {
        if (SENSITIVE_QUERY_PARAMS.has(param.toLowerCase())) {
          parsed.searchParams.set(param, '***');
          changed = true;
        }
      }
      return changed ? parsed.toString() : url;
    } catch {
      // Not a valid URL — return as-is
      return url;
    }
  }

  /**
   * Mask cookie value: keep first 4 + last 4 chars, replace middle with ellipsis.
   */
  redactCookieValue(value: string): string {
    if (value.length <= 8) return '***';
    const head = value.slice(0, 4);
    const tail = value.slice(-4);
    return `${head}…${tail}`;
  }

  /**
   * Dispatch body text through appropriate redactors based on MIME type.
   * - JSON: parse + redactJsonBody + serialize
   * - Text: apply JWT + bearer regex
   * - Parse failure falls back to text mode
   */
  redactBodyText(text: string, mimeType?: string): string {
    const mime = (mimeType ?? '').toLowerCase().split(';')[0]?.trim() ?? '';

    if (mime === 'application/json' || mime.endsWith('+json')) {
      try {
        const parsed: unknown = JSON.parse(text);
        const redacted = this.redactJsonBody(parsed);
        return JSON.stringify(redacted);
      } catch {
        // Fall through to text mode on parse failure
      }
    }

    // Text mode: redact JWTs and bearer tokens
    let result = this.redactJwt(text);
    // Also replace raw "Bearer <token>" patterns in body text
    result = result.replace(/Bearer\s+[A-Za-z0-9._\-~+/]+=*/g, 'Bearer ***');
    return result;
  }
}

// Singleton for convenience — callers may also instantiate their own.
export const defaultRedactor = new Redactor();
