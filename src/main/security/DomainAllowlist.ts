/**
 * DomainAllowlist — Phase 1 stub.
 *
 * Phase 1: Only checks main-frame navigation against the configured allowlist.
 * Subresource enforcement is wired in Phase 2 via CDP Fetch domain and/or
 * Electron webRequest.  See spec §18.9 (DomainAllowlist).
 *
 * NOTE: Subresource gate wired in Phase 2.
 */

export interface DomainPolicyConfig {
  /** Patterns like "example.com" or "*.example.com". */
  allowedDomains?: string[];
  blockSubresourcesOutsideAllowlist: boolean;
  blockWebSocketOutsideAllowlist?: boolean;
  blockEventSourceOutsideAllowlist?: boolean;
  blockSendBeaconOutsideAllowlist?: boolean;
}

export class DomainAllowlist {
  private readonly config: DomainPolicyConfig;

  constructor(config: DomainPolicyConfig = { blockSubresourcesOutsideAllowlist: false }) {
    this.config = config;
  }

  /**
   * Returns true if the URL is allowed for main-frame navigation.
   * When no allowedDomains are configured, all domains are permitted.
   */
  checkMainNav(url: string): boolean {
    if (!this.config.allowedDomains || this.config.allowedDomains.length === 0) {
      return true;
    }
    let hostname: string;
    try {
      hostname = new URL(url).hostname;
    } catch {
      return false;
    }
    return this.config.allowedDomains.some((pattern) => this.matchesDomain(hostname, pattern));
  }

  /**
   * Returns true if the sub-resource URL is allowed.
   *
   * Phase 1: always returns true when no allowlist is set.
   * Full subresource gating is implemented in Phase 2.
   */
  checkSubresource(_url: string, _frameUrl: string): boolean {
    // Phase 2 wires CDP Fetch / webRequest to enforce this.
    if (!this.config.blockSubresourcesOutsideAllowlist) {
      return true;
    }
    if (!this.config.allowedDomains || this.config.allowedDomains.length === 0) {
      return true;
    }
    // Phase 1 stub: permissive even when blockSubresourcesOutsideAllowlist is true.
    // TODO(Phase 2): implement real subresource gate.
    return true;
  }

  // ─── Internal helpers ────────────────────────────────────────────────────────

  private matchesDomain(hostname: string, pattern: string): boolean {
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(2); // strip "*."
      return hostname === suffix || hostname.endsWith('.' + suffix);
    }
    return hostname === pattern;
  }
}
