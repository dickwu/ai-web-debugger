/**
 * StorageInspector — reads cookies, localStorage, sessionStorage via CDP.
 *
 * Per spec §6.7.
 *   - Cookies: Network.getCookies (CDP) with session.cookies fallback
 *   - localStorage/sessionStorage: Runtime.evaluate read-only
 *   - Cookie values masked by default unless revealValues=true
 */

import type { Session } from 'electron';
import type { CDPClient } from '../cdp/CDPClient.js';
import type { Redactor } from './Redactor.js';
import type { NetworkGetCookiesResult, CdpCookie } from '../cdp/cdpTypes.js';
import { logger } from '../logging/logger.js';

// Keys whose storage values should be masked (auth/token/secret pattern)
const SENSITIVE_STORAGE_KEYS = /^(auth|token|secret|api.?key|access.?token|refresh.?token|session|id.?token|password|credential)/i;

export interface CookieEntry {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: string;
}

export interface GetCookiesOptions {
  revealValues?: boolean;
}

export class StorageInspector {
  constructor(
    private readonly cdp: CDPClient,
    private readonly redactor: Redactor,
    private readonly session: Session,
  ) {}

  // ─── Cookies ─────────────────────────────────────────────────────────────────

  async getCookies(url: string, opts: GetCookiesOptions = {}): Promise<CookieEntry[]> {
    let cookies: CdpCookie[] = [];

    try {
      const result = await this.cdp.send<NetworkGetCookiesResult>('Network.getCookies', {
        urls: [url],
      });
      cookies = result.cookies;
    } catch (err) {
      // Fall back to Electron session cookies
      logger.warn('storage_cdp_cookies_failed', { error: String(err) });
      try {
        const electronCookies = await this.session.cookies.get({ url });
        cookies = electronCookies.map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain ?? '',
          path: c.path ?? '/',
          expires: c.expirationDate ?? -1,
          size: 0,
          httpOnly: c.httpOnly ?? false,
          secure: c.secure ?? false,
          session: c.session ?? false,
          sameSite: c.sameSite as CdpCookie['sameSite'],
        }));
      } catch (fallbackErr) {
        logger.error('storage_electron_cookies_failed', { error: String(fallbackErr) });
        return [];
      }
    }

    return cookies.map((c) => ({
      name: c.name,
      value: opts.revealValues ? c.value : this.redactor.redactCookieValue(c.value),
      domain: c.domain,
      path: c.path,
      expires: c.expires,
      httpOnly: c.httpOnly,
      secure: c.secure,
      sameSite: c.sameSite,
    }));
  }

  // ─── localStorage ─────────────────────────────────────────────────────────────

  async getLocalStorage(_origin: string): Promise<Record<string, string>> {
    return this.getWebStorage('localStorage');
  }

  // ─── sessionStorage ───────────────────────────────────────────────────────────

  async getSessionStorage(_origin: string): Promise<Record<string, string>> {
    return this.getWebStorage('sessionStorage');
  }

  // ─── Internal ─────────────────────────────────────────────────────────────────

  private async getWebStorage(storageType: 'localStorage' | 'sessionStorage'): Promise<Record<string, string>> {
    const expression = `(()=>{const o={};for(let i=0;i<${storageType}.length;i++){const k=${storageType}.key(i);o[k]=${storageType}.getItem(k)}return o})()`;

    try {
      const result = await this.cdp.send<{ result: { value?: unknown } }>('Runtime.evaluate', {
        expression,
        returnByValue: true,
        timeout: 2000,
      });

      const raw = (result.result?.value ?? {}) as Record<string, string>;
      return this.maskStorageValues(raw);
    } catch (err) {
      logger.warn('storage_web_storage_failed', {
        storageType,
        error: String(err),
      });
      return {};
    }
  }

  private maskStorageValues(storage: Record<string, string>): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(storage)) {
      if (SENSITIVE_STORAGE_KEYS.test(key)) {
        result[key] = '***';
      } else {
        result[key] = value;
      }
    }
    return result;
  }
}
