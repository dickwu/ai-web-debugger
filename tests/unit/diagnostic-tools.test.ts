/**
 * Unit tests for DiagnosticTools.
 * Tests: summarize_current_page evidence ID format, doctor output shape.
 */

import { describe, it, expect, vi } from 'vitest';
import { ToolRegistry } from '@main/tools/ToolRegistry';
import { ActionPolicy } from '@main/security/ActionPolicy';
import { ApprovalPolicy } from '@main/security/ApprovalPolicy';
import { ContentBoundaryWrapper } from '@main/security/ContentBoundaryWrapper';
import { SecretScanner } from '@main/security/SecretScanner';
import { registerDiagnosticTools } from '@main/tools/DiagnosticTools';
import { CaptureStore } from '@main/capture/CaptureStore';
import type { ConfigManager } from '@main/config/ConfigManager';
import type { NetworkRequestRecord, ConsoleMessageRecord } from '@shared/types';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeRegistry() {
  const registry = new ToolRegistry();
  registry.configure({
    actionPolicy: new ActionPolicy(),
    approvalPolicy: new ApprovalPolicy(),
    contentBoundary: new ContentBoundaryWrapper(),
    secretScanner: new SecretScanner(),
    sessionId: 'test',
  });
  registerDiagnosticTools(registry);
  return registry;
}

function makeNetworkRecord(overrides: Partial<NetworkRequestRecord> = {}): NetworkRequestRecord {
  return {
    id: `req_${Math.random().toString(36).slice(2, 10)}`,
    url: 'https://example.com/api',
    method: 'GET',
    startedAt: Date.now(),
    rawEvents: [],
    ...overrides,
  };
}

function makeConsoleRecord(overrides: Partial<ConsoleMessageRecord> = {}): ConsoleMessageRecord {
  return {
    id: `msg_${Math.random().toString(36).slice(2, 10)}`,
    type: 'error',
    level: 'error',
    text: 'TypeError: Cannot read properties of undefined',
    timestamp: Date.now(),
    source: 'cdp-runtime',
    ...overrides,
  };
}

function makeMockConfigManager(): ConfigManager {
  return {
    get: vi.fn().mockReturnValue({
      capture: { maxTextBodyBytes: 2000000, redactSecrets: true, allowPrivateNetworkTargets: false,
                  preserveLogAcrossNavigations: true, captureResponseBodies: true, captureRequestPostData: true },
      security: { blockPrivateNetwork: true },
      browser: { defaultViewport: { width: 1280, height: 800 } },
      sessions: { maxScreenshots: 50, retentionDays: 7 },
      llm: { model: 'claude-3-5-sonnet-20241022', maxTokens: 8192, temperature: 0 },
    }),
    validate: vi.fn().mockReturnValue([]),
    getSecret: vi.fn().mockReturnValue(undefined),
    getPath: vi.fn(),
    set: vi.fn(),
  } as unknown as ConfigManager;
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('diagnostics.summarize_current_page', () => {
  it('returns no errors for clean store', async () => {
    const registry = makeRegistry();
    const captureStore = new CaptureStore();

    const result = await registry.run(
      'diagnostics.summarize_current_page',
      {},
      {
        captureStore,
        actionPolicy: new ActionPolicy(),
        configManager: makeMockConfigManager(),
        currentUrl: 'https://example.com',
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const summary = result.value as { summary: string; evidence: unknown[] };
      expect(summary.summary).toContain('No errors');
      expect(summary.evidence).toHaveLength(0);
    }
  });

  it('includes network errors with stable IDs in format network:req_<id>', async () => {
    const registry = makeRegistry();
    const captureStore = new CaptureStore();

    const record = makeNetworkRecord({ failed: true, errorText: 'net::ERR_CONNECTION_REFUSED' });
    captureStore.upsertNetworkRequest(record);

    const result = await registry.run(
      'diagnostics.summarize_current_page',
      {},
      {
        captureStore,
        actionPolicy: new ActionPolicy(),
        configManager: makeMockConfigManager(),
        currentUrl: 'https://example.com',
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const summary = result.value as {
        summary: string;
        evidence: Array<{ id: string; type: string; severity: string }>;
      };
      const netEvidence = summary.evidence.filter((e) => e.type === 'network');
      expect(netEvidence.length).toBeGreaterThan(0);
      // ID must match format network:req_<id>
      expect(netEvidence[0]?.id).toMatch(/^network:req_/);
      expect(netEvidence[0]?.severity).toBe('error');
    }
  });

  it('includes HTTP 4xx as warn and 5xx as error', async () => {
    const registry = makeRegistry();
    const captureStore = new CaptureStore();

    captureStore.upsertNetworkRequest(makeNetworkRecord({ status: 404 }));
    captureStore.upsertNetworkRequest(makeNetworkRecord({ status: 500 }));

    const result = await registry.run(
      'diagnostics.summarize_current_page',
      {},
      {
        captureStore,
        actionPolicy: new ActionPolicy(),
        configManager: makeMockConfigManager(),
        currentUrl: 'https://example.com',
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const summary = result.value as {
        evidence: Array<{ id: string; type: string; severity: string; description: string }>;
      };
      const warn = summary.evidence.find((e) => e.description.includes('404'));
      const error = summary.evidence.find((e) => e.description.includes('500'));
      expect(warn?.severity).toBe('warn');
      expect(error?.severity).toBe('error');
    }
  });

  it('includes console errors with stable IDs in format console:msg_<id>', async () => {
    const registry = makeRegistry();
    const captureStore = new CaptureStore();

    const msg = makeConsoleRecord({ level: 'error' });
    captureStore.addConsoleMessage(msg);

    const result = await registry.run(
      'diagnostics.summarize_current_page',
      {},
      {
        captureStore,
        actionPolicy: new ActionPolicy(),
        configManager: makeMockConfigManager(),
        currentUrl: 'https://example.com',
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const summary = result.value as {
        evidence: Array<{ id: string; type: string }>;
      };
      const consoleEvidence = summary.evidence.filter((e) => e.type === 'console');
      expect(consoleEvidence.length).toBeGreaterThan(0);
      expect(consoleEvidence[0]?.id).toMatch(/^console:msg_/);
    }
  });
});

describe('diagnostics.doctor', () => {
  it('returns a DoctorReport with required shape', async () => {
    const registry = makeRegistry();

    const result = await registry.run(
      'diagnostics.doctor',
      {},
      {
        captureStore: new CaptureStore(),
        actionPolicy: new ActionPolicy(),
        configManager: makeMockConfigManager(),
        isCdpAttached: false,
        sessionDir: undefined,
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const report = result.value as {
        checks: Array<{ name: string; status: string }>;
        electronVersion: string;
        chromiumVersion: string;
        nodeVersion: string;
      };

      expect(report.checks).toBeInstanceOf(Array);
      expect(report.checks.length).toBeGreaterThan(0);
      expect(report.nodeVersion).toBeTruthy();
      expect(report.electronVersion).toBeTruthy();

      // Every check must have name and valid status
      for (const check of report.checks) {
        expect(check.name).toBeTruthy();
        expect(['ok', 'warn', 'fail']).toContain(check.status);
      }
    }
  });

  it('reports cdpAttach fail when CDP not attached', async () => {
    const registry = makeRegistry();

    const result = await registry.run(
      'diagnostics.doctor',
      {},
      {
        captureStore: new CaptureStore(),
        actionPolicy: new ActionPolicy(),
        configManager: makeMockConfigManager(),
        isCdpAttached: false,
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const report = result.value as {
        checks: Array<{ name: string; status: string }>;
      };
      const cdpCheck = report.checks.find((c) => c.name === 'cdpAttach');
      expect(cdpCheck?.status).toBe('fail');
    }
  });

  it('reports cdpAttach ok when CDP is attached', async () => {
    const registry = makeRegistry();

    const result = await registry.run(
      'diagnostics.doctor',
      {},
      {
        captureStore: new CaptureStore(),
        actionPolicy: new ActionPolicy(),
        configManager: makeMockConfigManager(),
        isCdpAttached: true,
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const report = result.value as {
        checks: Array<{ name: string; status: string }>;
      };
      const cdpCheck = report.checks.find((c) => c.name === 'cdpAttach');
      expect(cdpCheck?.status).toBe('ok');
    }
  });

  it('does not expose LLM API key in report', async () => {
    const registry = makeRegistry();
    const configManager = makeMockConfigManager();
    vi.mocked(configManager.getSecret).mockReturnValue('sk-ant-real-secret-key-abcdefghij');

    const result = await registry.run(
      'diagnostics.doctor',
      {},
      {
        captureStore: new CaptureStore(),
        actionPolicy: new ActionPolicy(),
        configManager,
        isCdpAttached: true,
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      // The full report serialized to JSON must not contain the key value
      const serialized = JSON.stringify(result.value);
      expect(serialized).not.toContain('sk-ant-real-secret-key-abcdefghij');
    }
  });
});
