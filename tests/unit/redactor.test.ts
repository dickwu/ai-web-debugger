/**
 * Unit tests for Redactor — per spec §10.5 and AC2.6/2.7.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { Redactor } from '../../src/main/capture/Redactor.js';

describe('Redactor', () => {
  let r: Redactor;

  beforeEach(() => {
    r = new Redactor();
  });

  // ─── redactHeaders ────────────────────────────────────────────────────────

  describe('redactHeaders', () => {
    it('masks Authorization header value', () => {
      const result = r.redactHeaders({ Authorization: 'secret-token-abc' });
      expect(result['Authorization']).toBe('***');
    });

    it('masks Authorization Bearer to "Bearer ***"', () => {
      const result = r.redactHeaders({ authorization: 'Bearer eyJabc.xyz.def' });
      expect(result['authorization']).toBe('Bearer ***');
    });

    it('masks cookie header', () => {
      const result = r.redactHeaders({ cookie: 'session=abc123' });
      expect(result['cookie']).toBe('***');
    });

    it('masks set-cookie header', () => {
      const result = r.redactHeaders({ 'set-cookie': 'id=xyz; HttpOnly' });
      expect(result['set-cookie']).toBe('***');
    });

    it('masks x-api-key header', () => {
      const result = r.redactHeaders({ 'x-api-key': 'my-secret-key' });
      expect(result['x-api-key']).toBe('***');
    });

    it('masks x-auth-token header', () => {
      const result = r.redactHeaders({ 'x-auth-token': 'tok_abc' });
      expect(result['x-auth-token']).toBe('***');
    });

    it('masks access-token header', () => {
      const result = r.redactHeaders({ 'access-token': 'at_xyz' });
      expect(result['access-token']).toBe('***');
    });

    it('masks refresh-token header', () => {
      const result = r.redactHeaders({ 'refresh-token': 'rt_abc' });
      expect(result['refresh-token']).toBe('***');
    });

    it('masks proxy-authorization header', () => {
      const result = r.redactHeaders({ 'proxy-authorization': 'Basic abc' });
      expect(result['proxy-authorization']).toBe('***');
    });

    it('does not mask non-sensitive headers', () => {
      const result = r.redactHeaders({ 'content-type': 'application/json', accept: '*/*' });
      expect(result['content-type']).toBe('application/json');
      expect(result['accept']).toBe('*/*');
    });

    it('is case-insensitive for header names', () => {
      const result = r.redactHeaders({ AUTHORIZATION: 'Bearer token123' });
      expect(result['AUTHORIZATION']).toBe('Bearer ***');
    });

    it('handles empty headers object', () => {
      expect(r.redactHeaders({})).toEqual({});
    });
  });

  // ─── redactJwt ────────────────────────────────────────────────────────────

  describe('redactJwt', () => {
    it('masks JWT in text', () => {
      const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
      const result = r.redactJwt(`Token: ${jwt}`);
      expect(result).not.toContain('eyJzdWIiOiIxMjM0NTY3ODkwIn0');
      expect(result).toContain('eyJhbGciOiJIUzI1NiJ9');
      expect(result).toContain('***');
    });

    it('leaves non-JWT text unchanged', () => {
      const text = 'hello world no tokens here';
      expect(r.redactJwt(text)).toBe(text);
    });

    it('masks multiple JWTs', () => {
      const jwt = 'eyJa.eyJb.SflK';
      const text = `${jwt} and ${jwt}`;
      const result = r.redactJwt(text);
      expect(result.split('***').length - 1).toBeGreaterThanOrEqual(2);
    });
  });

  // ─── redactJsonBody ───────────────────────────────────────────────────────

  describe('redactJsonBody', () => {
    it('masks password key', () => {
      const result = r.redactJsonBody({ username: 'alice', password: 'secret123' }) as Record<string, unknown>;
      expect(result['password']).toBe('***');
      expect(result['username']).toBe('alice');
    });

    it('masks token key', () => {
      const result = r.redactJsonBody({ token: 'tok_abc' }) as Record<string, unknown>;
      expect(result['token']).toBe('***');
    });

    it('masks secret key', () => {
      const result = r.redactJsonBody({ secret: 'shh' }) as Record<string, unknown>;
      expect(result['secret']).toBe('***');
    });

    it('masks apiKey key (case-insensitive)', () => {
      const result = r.redactJsonBody({ apiKey: 'key123', APIKEY: 'key456' }) as Record<string, unknown>;
      expect(result['apiKey']).toBe('***');
      expect(result['APIKEY']).toBe('***');
    });

    it('masks accessToken and refreshToken', () => {
      const result = r.redactJsonBody({ accessToken: 'at', refreshToken: 'rt' }) as Record<string, unknown>;
      expect(result['accessToken']).toBe('***');
      expect(result['refreshToken']).toBe('***');
    });

    it('masks clientSecret and privateKey', () => {
      const result = r.redactJsonBody({ clientSecret: 'cs', privateKey: 'pk' }) as Record<string, unknown>;
      expect(result['clientSecret']).toBe('***');
      expect(result['privateKey']).toBe('***');
    });

    it('deep-walks nested objects', () => {
      const result = r.redactJsonBody({ user: { password: 'nested' } }) as Record<string, Record<string, unknown>>;
      expect(result['user']?.['password']).toBe('***');
    });

    it('deep-walks arrays', () => {
      const result = r.redactJsonBody([{ token: 'tok' }, { name: 'alice' }]) as Array<Record<string, unknown>>;
      expect(result[0]?.['token']).toBe('***');
      expect(result[1]?.['name']).toBe('alice');
    });

    it('preserves non-sensitive keys', () => {
      const result = r.redactJsonBody({ id: 1, name: 'test' }) as Record<string, unknown>;
      expect(result['id']).toBe(1);
      expect(result['name']).toBe('test');
    });

    it('handles null values', () => {
      expect(r.redactJsonBody(null)).toBeNull();
    });
  });

  // ─── redactUrl ────────────────────────────────────────────────────────────

  describe('redactUrl', () => {
    it('masks token query param', () => {
      const result = r.redactUrl('https://example.com/callback?token=abc123&state=xyz');
      expect(result).not.toContain('abc123');
      expect(result).toContain('token=***');
      expect(result).toContain('state=xyz');
    });

    it('masks key, secret, password params', () => {
      const result = r.redactUrl('https://api.example.com/?key=k1&secret=s1&password=p1');
      expect(result).toContain('key=***');
      expect(result).toContain('secret=***');
      expect(result).toContain('password=***');
    });

    it('masks access_token, refresh_token, id_token', () => {
      const result = r.redactUrl('https://auth.example.com/?access_token=at&refresh_token=rt&id_token=it');
      expect(result).toContain('access_token=***');
      expect(result).toContain('refresh_token=***');
      expect(result).toContain('id_token=***');
    });

    it('leaves URLs without sensitive params unchanged', () => {
      const url = 'https://example.com/page?q=hello&page=2';
      expect(r.redactUrl(url)).toBe(url);
    });

    it('handles invalid URLs gracefully', () => {
      expect(r.redactUrl('not-a-url')).toBe('not-a-url');
    });
  });

  // ─── redactCookieValue ────────────────────────────────────────────────────

  describe('redactCookieValue', () => {
    it('keeps first 4 and last 4 chars with ellipsis in middle', () => {
      const result = r.redactCookieValue('abcdefghijklmnop');
      expect(result).toBe('abcd…mnop');
    });

    it('returns *** for short values', () => {
      expect(r.redactCookieValue('abc')).toBe('***');
      expect(r.redactCookieValue('12345678')).toBe('***');
    });

    it('handles exactly 9 chars (1 char middle)', () => {
      const result = r.redactCookieValue('123456789');
      expect(result).toBe('1234…6789');
    });
  });

  // ─── redactBodyText ───────────────────────────────────────────────────────

  describe('redactBodyText', () => {
    it('parses JSON and redacts sensitive keys', () => {
      const body = JSON.stringify({ username: 'alice', password: 'secret' });
      const result = r.redactBodyText(body, 'application/json');
      const parsed = JSON.parse(result) as Record<string, unknown>;
      expect(parsed['password']).toBe('***');
      expect(parsed['username']).toBe('alice');
    });

    it('falls back to text mode on JSON parse failure', () => {
      const body = 'not json Bearer eyJa.eyJb.SflK rest of text';
      const result = r.redactBodyText(body, 'application/json');
      // The full JWT should not appear intact — both JWT and Bearer regex applied
      expect(result).not.toContain('eyJa.eyJb.SflK');
      // Redaction marker present
      expect(result).toContain('***');
      // Non-sensitive text preserved
      expect(result).toContain('not json');
      expect(result).toContain('rest of text');
    });

    it('redacts JWTs in plain text bodies', () => {
      const body = 'Authorization: eyJhbGc.eyJzdWI.SflK rest';
      const result = r.redactBodyText(body, 'text/plain');
      expect(result).not.toContain('eyJzdWI');
    });

    it('redacts Bearer tokens in text bodies', () => {
      const body = 'Bearer eyJhbGc.eyJzdWI.SflK';
      const result = r.redactBodyText(body, 'text/plain');
      expect(result).toContain('Bearer ***');
    });

    it('handles application/x-www-form-urlencoded as text', () => {
      const body = 'username=alice&password=secret123';
      const result = r.redactBodyText(body, 'application/x-www-form-urlencoded');
      // No JSON parsing; text mode
      expect(typeof result).toBe('string');
    });
  });
});
