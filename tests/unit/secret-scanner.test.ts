/**
 * Unit tests for SecretScanner.
 * Spec §18.9 — detects AWS, JWT, Bearer, OpenAI sk-, Anthropic sk-ant-.
 */

import { describe, it, expect } from 'vitest';
import { SecretScanner, scan } from '@main/security/SecretScanner';

describe('SecretScanner', () => {
  const scanner = new SecretScanner();

  describe('AWS access key detection', () => {
    it('detects AKIA-prefixed key in string', () => {
      const result = scanner.scan('AKIAIOSFODNN7EXAMPLE');
      expect(result.found).toBe(true);
      expect(result.matches[0]?.hit).toContain('aws_access_key');
    });

    it('detects key embedded in larger string', () => {
      const result = scanner.scan('Authorization: AKIAIOSFODNN7EXAMPLE secret');
      expect(result.found).toBe(true);
    });

    it('does not match AKIA with fewer than 16 chars', () => {
      const result = scanner.scan('AKIASHORT123');
      expect(result.found).toBe(false);
    });
  });

  describe('JWT detection', () => {
    it('detects a standard JWT', () => {
      const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
      const result = scanner.scan(jwt);
      expect(result.found).toBe(true);
      expect(result.matches[0]?.hit).toContain('jwt');
    });

    it('does not match non-JWT base64 strings', () => {
      const result = scanner.scan('aGVsbG8gd29ybGQ=');
      expect(result.found).toBe(false);
    });
  });

  describe('Bearer token detection', () => {
    it('detects Bearer token in header-like string', () => {
      const result = scanner.scan('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.token.sig');
      expect(result.found).toBe(true);
    });

    it('is case-insensitive for Bearer prefix', () => {
      const result = scanner.scan('authorization: bearer sometoken123');
      expect(result.found).toBe(true);
    });
  });

  describe('OpenAI key detection (sk-)', () => {
    it('detects OpenAI-style sk- key', () => {
      const result = scanner.scan('sk-abcdefghijklmnopqrst12345');
      expect(result.found).toBe(true);
      expect(result.matches[0]?.hit).toContain('openai_key');
    });

    it('does not match short sk- tokens', () => {
      const result = scanner.scan('sk-short');
      expect(result.found).toBe(false);
    });
  });

  describe('Anthropic key detection (sk-ant-)', () => {
    it('detects Anthropic-style sk-ant- key', () => {
      const result = scanner.scan('sk-ant-api03-abcdefghijklmnopqrstuvwxyz');
      expect(result.found).toBe(true);
      expect(result.matches[0]?.hit).toContain('anthropic_key');
    });
  });

  describe('recursive JSON walking', () => {
    it('finds secrets nested deep in objects', () => {
      const obj = {
        data: {
          headers: {
            authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
          },
        },
      };
      const result = scanner.scan(obj);
      expect(result.found).toBe(true);
      expect(result.matches[0]?.path).toBe('$.data.headers.authorization');
    });

    it('finds secrets in arrays', () => {
      const arr = ['normal string', 'AKIAIOSFODNN7EXAMPLE', 'another string'];
      const result = scanner.scan(arr);
      expect(result.found).toBe(true);
      expect(result.matches[0]?.path).toBe('$[1]');
    });

    it('finds secrets in nested arrays of objects', () => {
      const data = {
        tokens: [
          { value: 'safe' },
          { value: 'sk-secretkeyabcdefghijklmnop12345' },
        ],
      };
      const result = scanner.scan(data);
      expect(result.found).toBe(true);
      expect(result.matches[0]?.path).toBe('$.tokens[1].value');
    });

    it('handles null and undefined gracefully', () => {
      expect(scanner.scan(null)).toEqual({ found: false, matches: [] });
      expect(scanner.scan(undefined)).toEqual({ found: false, matches: [] });
    });

    it('handles numbers and booleans gracefully', () => {
      expect(scanner.scan(42)).toEqual({ found: false, matches: [] });
      expect(scanner.scan(true)).toEqual({ found: false, matches: [] });
    });

    it('returns no matches for clean data', () => {
      const clean = { name: 'Alice', email: 'alice@example.com', count: 3 };
      const result = scanner.scan(clean);
      expect(result.found).toBe(false);
      expect(result.matches).toHaveLength(0);
    });
  });

  describe('pure scan() function', () => {
    it('works as a standalone function', () => {
      const result = scan('AKIAIOSFODNN7EXAMPLE');
      expect(result.found).toBe(true);
    });
  });

  describe('multiple matches', () => {
    it('can return multiple matches from the same value', () => {
      const text = 'AKIAIOSFODNN7EXAMPLE and sk-abcdefghijklmnopqrst12345';
      const result = scanner.scan(text);
      expect(result.found).toBe(true);
      expect(result.matches.length).toBeGreaterThanOrEqual(2);
    });
  });
});
