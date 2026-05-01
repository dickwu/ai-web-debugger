/**
 * Security invariants test suite.
 *
 * Two categories of checks:
 *
 * STATIC (grep-level): read source files as text and assert structural
 * invariants that must never regress — no BrowserView imports, no dynamic
 * executeJavaScript args, no real Bearer tokens, sandbox flags present,
 * PermissionPolicy always denies.
 *
 * RUNTIME (small): instantiate Redactor and assert it masks the exact
 * secret patterns required by spec §10.5. These rerun the essence of the
 * unit-level redactor tests so a future refactor that breaks Redactor is
 * caught here as well.
 *
 * NOTE: This test does NOT launch Electron. All checks are pure Node.js.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Redactor } from '../../src/main/capture/Redactor.js';

// ─── Path helpers ─────────────────────────────────────────────────────────────

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SRC_DIR = join(ROOT, 'src');
const MAIN_DIR = join(SRC_DIR, 'main');

/**
 * Recursively collect all .ts files under a directory.
 */
function collectTs(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectTs(full));
    } else if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
      results.push(full);
    }
  }
  return results;
}

const allSrcFiles = collectTs(SRC_DIR);
const allMainFiles = collectTs(MAIN_DIR);

// ─── Static checks ────────────────────────────────────────────────────────────

describe('static security invariants', () => {
  it('no file under src/ imports BrowserView from electron', () => {
    const violators: string[] = [];
    for (const file of allSrcFiles) {
      const text = readFileSync(file, 'utf8');
      // Match actual import statements, not just comments
      if (/import\s+.*BrowserView.*from\s+['"]electron['"]/.test(text)) {
        violators.push(relative(ROOT, file));
      }
    }
    expect(violators).toEqual([]);
  });

  it('no file under src/main/ calls webContents.executeJavaScript', () => {
    // executeJavaScript bypasses sandbox — spec §10.1 forbids it.
    // We allow the literal string only in comments (starts with //).
    const violators: string[] = [];
    for (const file of allMainFiles) {
      const text = readFileSync(file, 'utf8');
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? '';
        const trimmed = line.trimStart();
        // Skip comment lines
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
        if (/webContents\.executeJavaScript\s*\(/.test(line)) {
          violators.push(`${relative(ROOT, file)}:${i + 1}`);
        }
      }
    }
    expect(violators).toEqual([]);
  });

  it('no real Bearer tokens in non-test source files', () => {
    // Regex: Bearer followed by 20+ chars — real tokens only appear in tests
    const BEARER_RE = /Bearer [A-Za-z0-9._-]{20,}/;
    const violators: string[] = [];
    for (const file of allSrcFiles) {
      // Only check src/ not tests/
      const rel = relative(ROOT, file);
      if (rel.startsWith('tests/')) continue;
      const text = readFileSync(file, 'utf8');
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? '';
        const trimmed = line.trimStart();
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
        if (BEARER_RE.test(line)) {
          violators.push(`${rel}:${i + 1}`);
        }
      }
    }
    expect(violators).toEqual([]);
  });

  it('TargetPage.ts sets nodeIntegration:false, contextIsolation:true, sandbox:true', () => {
    const targetPagePath = join(MAIN_DIR, 'browser', 'TargetPage.ts');
    const text = readFileSync(targetPagePath, 'utf8');

    expect(text).toContain('nodeIntegration: false');
    expect(text).toContain('contextIsolation: true');
    expect(text).toContain('sandbox: true');
  });

  it('PermissionPolicy.ts always calls callback(false) — default deny', () => {
    const policyPath = join(MAIN_DIR, 'browser', 'PermissionPolicy.ts');
    const text = readFileSync(policyPath, 'utf8');

    // Must have the deny callback
    expect(text).toContain('callback(false)');

    // Must NOT have any callback(true) — even granting a single permission
    // would break the invariant
    expect(text).not.toContain('callback(true)');

    // setPermissionCheckHandler must return false
    expect(text).toContain('return false');
  });

  it('BrowserManager.ts does not directly import BrowserView', () => {
    const bmPath = join(MAIN_DIR, 'browser', 'BrowserManager.ts');
    const text = readFileSync(bmPath, 'utf8');
    expect(text).not.toMatch(/import\s+.*BrowserView.*from\s+['"]electron['"]/);
  });
});

// ─── Runtime checks ───────────────────────────────────────────────────────────

describe('runtime security: Redactor masks sensitive data', () => {
  const r = new Redactor();

  it('masks Authorization header', () => {
    const result = r.redactHeaders({ Authorization: 'sk-proj-abc123xyz456789def' });
    expect(result['Authorization']).toBe('***');
  });

  it('masks Authorization Bearer to "Bearer ***"', () => {
    const result = r.redactHeaders({ authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9' });
    expect(result['authorization']).toBe('Bearer ***');
  });

  it('masks Cookie header', () => {
    const result = r.redactHeaders({ cookie: 'session=abc123; auth=tok456' });
    expect(result['cookie']).toBe('***');
  });

  it('masks JWT in body text', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.SflKxwRJSMeKKF2QT4fw';
    const result = r.redactJwt(`Authorization: ${jwt}`);
    // Payload segment must be gone
    expect(result).not.toContain('eyJzdWIiOiIxMjMifQ');
    expect(result).toContain('***');
  });

  it('masks sk- prefixed keys in JSON body', () => {
    // sk- patterns appear as JSON values associated with sensitive key names
    const body = JSON.stringify({ token: 'sk-abc123def456ghi789jkl' });
    const result = r.redactBodyText(body, 'application/json');
    const parsed = JSON.parse(result) as Record<string, unknown>;
    expect(parsed['token']).toBe('***');
  });

  it('masks AKIA AWS key pattern in JSON body via secret key name', () => {
    // apiKey field containing AKIA pattern
    const body = JSON.stringify({ apiKey: 'AKIAIOSFODNN7EXAMPLE' });
    const result = r.redactBodyText(body, 'application/json');
    const parsed = JSON.parse(result) as Record<string, unknown>;
    expect(parsed['apiKey']).toBe('***');
  });

  it('does not strip non-sensitive headers', () => {
    const result = r.redactHeaders({ 'content-type': 'application/json', 'x-request-id': 'abc' });
    expect(result['content-type']).toBe('application/json');
    expect(result['x-request-id']).toBe('abc');
  });
});
