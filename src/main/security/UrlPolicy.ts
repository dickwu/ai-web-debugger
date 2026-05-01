/**
 * UrlPolicy — pure function class, no Electron dependencies.
 * Spec §10.3, §3 (private network targets).
 *
 * Blocking rules:
 *   - Dangerous protocols: javascript:, data: (as main nav), chrome:, devtools:,
 *     ftp:, view-source:, about: (except about:blank)
 *   - file: unless allowFileUrls is true
 *   - Private network targets unless allowPrivateNetworkTargets is true:
 *     localhost, 127.0.0.1, ::1, RFC1918 (10/8, 172.16/12, 192.168/16),
 *     link-local 169.254/16, cloud metadata 169.254.169.254
 *   - Anything that isn't http/https after the above
 */

export interface UrlPolicySettings {
  allowFileUrls?: boolean;
  allowPrivateNetworkTargets?: boolean;
}

export interface UrlCheckResult {
  allowed: boolean;
  reason?: string;
}

// RFC1918 / special host patterns — compiled once.
const PRIVATE_HOST_PATTERNS: ReadonlyArray<RegExp> = [
  /^localhost$/i,
  /^127\.\d+\.\d+\.\d+$/,
  /^\[?::1\]?$/,
  // 10.0.0.0/8
  /^10\.\d+\.\d+\.\d+$/,
  // 172.16.0.0/12 (172.16 – 172.31)
  /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/,
  // 192.168.0.0/16
  /^192\.168\.\d+\.\d+$/,
  // link-local 169.254.0.0/16 (also covers metadata endpoint 169.254.169.254)
  /^169\.254\.\d+\.\d+$/,
  // IPv6 link-local fe80::/10
  /^\[?fe80:/i,
];

const BLOCKED_PROTOCOLS = new Set([
  'javascript:',
  'chrome:',
  'devtools:',
  'ftp:',
  'view-source:',
  'blob:',     // not safe as a main nav target
]);

export class UrlPolicy {
  /**
   * Check whether a URL is permitted for main-frame navigation.
   *
   * @param rawUrl  - The URL string to validate.
   * @param settings - Policy overrides; defaults are the most restrictive values.
   */
  static check(
    rawUrl: string,
    settings: UrlPolicySettings = {},
  ): UrlCheckResult {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { allowed: false, reason: 'invalid_url' };
    }

    const protocol = parsed.protocol; // includes trailing colon

    // ── Absolute blocks regardless of settings ────────────────────────────────
    if (BLOCKED_PROTOCOLS.has(protocol)) {
      return { allowed: false, reason: 'blocked_protocol' };
    }

    // data: only blocks as main navigation
    if (protocol === 'data:') {
      return { allowed: false, reason: 'data_url_blocked' };
    }

    // about: — only allow about:blank
    if (protocol === 'about:') {
      if (rawUrl === 'about:blank') {
        return { allowed: true };
      }
      return { allowed: false, reason: 'blocked_protocol' };
    }

    // ── file: — conditional ───────────────────────────────────────────────────
    if (protocol === 'file:') {
      if (settings.allowFileUrls === true) {
        return { allowed: true };
      }
      return { allowed: false, reason: 'file_url_blocked' };
    }

    // ── http / https only from here ───────────────────────────────────────────
    if (protocol !== 'http:' && protocol !== 'https:') {
      return { allowed: false, reason: 'blocked_protocol' };
    }

    // ── Private network check ─────────────────────────────────────────────────
    if (settings.allowPrivateNetworkTargets !== true) {
      const hostname = parsed.hostname;
      for (const pattern of PRIVATE_HOST_PATTERNS) {
        if (pattern.test(hostname)) {
          return { allowed: false, reason: 'private_network_blocked' };
        }
      }
    }

    return { allowed: true };
  }

  /**
   * Convenience: returns true if the URL is allowed, false otherwise.
   */
  static isAllowed(rawUrl: string, settings?: UrlPolicySettings): boolean {
    return UrlPolicy.check(rawUrl, settings).allowed;
  }
}
