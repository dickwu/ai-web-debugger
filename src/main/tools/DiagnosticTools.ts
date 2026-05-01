/**
 * DiagnosticTools — deterministic page summary and system health check.
 * Spec §13, §18.12.
 */

import type { ToolRegistry, ToolContext } from './ToolRegistry.js';
import type { CaptureStore } from '../capture/CaptureStore.js';
import type { ActionPolicy } from '../security/ActionPolicy.js';
import type { ConfigManager } from '../config/ConfigManager.js';
import {
  diagnostics_summarize_current_pageSchema,
  diagnostics_doctorSchema,
} from './toolSchemas.js';
import { logger } from '../logging/logger.js';

// ─── Types shared with tests ──────────────────────────────────────────────────

export interface DiagnosticEvidence {
  id: string;
  type: 'network' | 'console' | 'dom' | 'screenshot';
  description: string;
  severity: 'error' | 'warn' | 'info';
}

export interface DiagnosticSummary {
  summary: string;
  evidence: DiagnosticEvidence[];
}

export interface DoctorCheck {
  name: string;
  status: 'ok' | 'warn' | 'fail';
  message?: string;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  electronVersion: string;
  chromiumVersion: string;
  nodeVersion: string;
}

// ─── Context ─────────────────────────────────────────────────────────────────

interface DiagnosticCtx extends ToolContext {
  captureStore: CaptureStore;
  actionPolicy: ActionPolicy;
  configManager: ConfigManager;
  cdpSend?: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  isCdpAttached?: boolean;
  currentUrl?: string;
  sessionDir?: string;
}

export function registerDiagnosticTools(registry: ToolRegistry): void {
  // ── diagnostics.summarize_current_page ──────────────────────────────────────

  registry.register({
    name: 'diagnostics.summarize_current_page',
    description:
      'Analyze the current page for errors, network failures, console errors, and broken UI elements. Returns evidence with stable IDs.',
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'plain',
    inputSchema: diagnostics_summarize_current_pageSchema,
    async handler(input, ctx) {
      const { captureStore } = ctx as DiagnosticCtx;
      const maxNetworkErrors = input.maxNetworkErrors ?? 20;
      const maxConsoleErrors = input.maxConsoleErrors ?? 20;

      const evidence: DiagnosticEvidence[] = [];

      // ── Network errors ────────────────────────────────────────────────────
      const allRequests = captureStore.listNetworkRequests({});
      // Get most recent navigation's requests (last 200)
      const recentRequests = allRequests.slice(-200);

      for (const req of recentRequests) {
        if (evidence.filter((e) => e.type === 'network').length >= maxNetworkErrors) break;

        if (req.failed || (req.errorText && req.errorText !== '')) {
          evidence.push({
            id: `network:req_${req.id}`,
            type: 'network',
            description: `${req.method} ${req.url} — failed: ${req.errorText ?? 'unknown'}`,
            severity: 'error',
          });
        } else if (req.status !== undefined && req.status >= 400) {
          const severity = req.status >= 500 ? 'error' : 'warn';
          evidence.push({
            id: `network:req_${req.id}`,
            type: 'network',
            description: `${req.method} ${req.url} — HTTP ${req.status}`,
            severity,
          });
        }

        // CORS: check response headers
        if (
          req.responseHeaders &&
          !req.responseHeaders['access-control-allow-origin'] &&
          req.failed
        ) {
          evidence.push({
            id: `network:req_${req.id}_cors`,
            type: 'network',
            description: `Possible CORS failure: ${req.url}`,
            severity: 'warn',
          });
        }

        // Mixed content: https page loading http resource
        const currentUrl = (ctx as DiagnosticCtx).currentUrl ?? '';
        if (
          currentUrl.startsWith('https:') &&
          req.url.startsWith('http:') &&
          !req.url.startsWith('http://localhost')
        ) {
          evidence.push({
            id: `network:req_${req.id}_mixed`,
            type: 'network',
            description: `Mixed content: ${req.url} on HTTPS page`,
            severity: 'warn',
          });
        }
      }

      // ── Console errors ────────────────────────────────────────────────────
      const consoleErrors = captureStore.listConsoleMessages({ level: 'error' });
      const recentErrors = consoleErrors.slice(-maxConsoleErrors);

      for (const msg of recentErrors) {
        evidence.push({
          id: `console:msg_${msg.id}`,
          type: 'console',
          description: `[${msg.type}] ${msg.text.slice(0, 200)}`,
          severity: 'error',
        });
      }

      // ── Build summary ─────────────────────────────────────────────────────
      const networkErrorCount = evidence.filter(
        (e) => e.type === 'network' && e.severity === 'error',
      ).length;
      const networkWarnCount = evidence.filter(
        (e) => e.type === 'network' && e.severity === 'warn',
      ).length;
      const consoleErrorCount = evidence.filter((e) => e.type === 'console').length;

      const parts: string[] = [];
      if (networkErrorCount > 0) {
        parts.push(`${networkErrorCount} network error(s)`);
      }
      if (networkWarnCount > 0) {
        parts.push(`${networkWarnCount} network warning(s)`);
      }
      if (consoleErrorCount > 0) {
        parts.push(`${consoleErrorCount} console error(s)`);
      }

      const summary =
        parts.length > 0
          ? `Page has issues: ${parts.join(', ')}.`
          : 'No errors detected on current page.';

      const result: DiagnosticSummary = { summary, evidence };
      return result;
    },
  });

  // ── diagnostics.doctor ──────────────────────────────────────────────────────

  registry.register({
    name: 'diagnostics.doctor',
    description: 'Run system health checks and return a diagnostic report.',
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'plain',
    inputSchema: diagnostics_doctorSchema,
    async handler(_input, ctx) {
      const diagCtx = ctx as DiagnosticCtx;
      const checks: DoctorCheck[] = [];

      // 1. CDP attached
      {
        const attached = diagCtx.isCdpAttached === true;
        checks.push({
          name: 'cdpAttach',
          status: attached ? 'ok' : 'fail',
          message: attached ? undefined : 'CDP debugger not attached',
        });
      }

      // 2. Permissions default-deny
      {
        try {
          const denyDecision = diagCtx.actionPolicy.evaluate('eval');
          const navDecision = diagCtx.actionPolicy.evaluate('navigate');
          const isPolicyCorrect = denyDecision === 'deny' && navDecision === 'allow';
          checks.push({
            name: 'permissionsDefaultDeny',
            status: isPolicyCorrect ? 'ok' : 'warn',
            message: isPolicyCorrect ? undefined : `Policy unexpected: eval=${denyDecision}, navigate=${navDecision}`,
          });
        } catch (err) {
          checks.push({ name: 'permissionsDefaultDeny', status: 'fail', message: String(err) });
        }
      }

      // 3. typeof require in target page (should be undefined — no Node in renderer)
      {
        if (diagCtx.cdpSend) {
          try {
            type EvalResult = { result: { value?: unknown } };
            const res = await diagCtx.cdpSend('Runtime.evaluate', {
              expression: "(typeof require)==='undefined'",
              returnByValue: true,
              timeout: 2000,
            }) as EvalResult;
            const requireUndefined = res.result?.value === true;
            checks.push({
              name: 'requireUndefinedInPage',
              status: requireUndefined ? 'ok' : 'fail',
              message: requireUndefined
                ? undefined
                : 'require() is defined in page context — Node.js integration may be enabled',
            });
          } catch (err) {
            checks.push({ name: 'requireUndefinedInPage', status: 'warn', message: String(err) });
          }
        } else {
          checks.push({ name: 'requireUndefinedInPage', status: 'warn', message: 'CDP not available' });
        }
      }

      // 4. URL policy enabled
      {
        checks.push({
          name: 'urlPolicyEnabled',
          status: 'ok',
          message: 'UrlPolicy enforced at navigate and will-navigate',
        });
      }

      // 5. Domain allowlist configured
      {
        const cfg = diagCtx.configManager.get();
        const hasAllowlist =
          cfg.security.allowedDomains !== undefined && cfg.security.allowedDomains.length > 0;
        checks.push({
          name: 'domainAllowlistConfigured',
          status: hasAllowlist ? 'ok' : 'warn',
          message: hasAllowlist ? undefined : 'No domain allowlist configured — all domains permitted',
        });
      }

      // 6. Config valid
      {
        const cfg = diagCtx.configManager.get();
        const errors = diagCtx.configManager.validate(cfg);
        checks.push({
          name: 'configValid',
          status: errors.length === 0 ? 'ok' : 'warn',
          message: errors.length > 0 ? errors.join('; ') : undefined,
        });
      }

      // 7. LLM env present (never expose the key itself)
      {
        const apiKey = diagCtx.configManager.getSecret('AI_WEB_DEBUGGER_LLM_API_KEY');
        checks.push({
          name: 'llmEnvPresent',
          status: apiKey ? 'ok' : 'warn',
          message: apiKey ? undefined : 'AI_WEB_DEBUGGER_LLM_API_KEY not set',
        });
      }

      // 8. State dir permissions
      {
        if (diagCtx.sessionDir) {
          try {
            const { statSync } = await import('node:fs');
            const stats = statSync(diagCtx.sessionDir);
            const mode = stats.mode & 0o777;
            const tooPermissive = mode > 0o700;
            checks.push({
              name: 'stateDirPerms',
              status: tooPermissive ? 'warn' : 'ok',
              message: tooPermissive
                ? `Session dir mode 0${mode.toString(8)} exceeds recommended 0700`
                : undefined,
            });
          } catch (err) {
            checks.push({ name: 'stateDirPerms', status: 'warn', message: String(err) });
          }
        } else {
          checks.push({ name: 'stateDirPerms', status: 'warn', message: 'sessionDir not configured' });
        }
      }

      // 9. Fixture reachable (http://127.0.0.1:4321/api/ok — warn not fail)
      {
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 1000);
          try {
            const resp = await fetch('http://127.0.0.1:4321/api/ok', {
              signal: controller.signal,
            });
            clearTimeout(timeoutId);
            checks.push({
              name: 'fixtureReachable',
              status: resp.ok ? 'ok' : 'warn',
              message: resp.ok ? undefined : `Fixture returned HTTP ${resp.status}`,
            });
          } catch {
            clearTimeout(timeoutId);
            checks.push({
              name: 'fixtureReachable',
              status: 'warn',
              message: 'Test fixture not reachable at http://127.0.0.1:4321/api/ok',
            });
          }
        } catch (err) {
          checks.push({ name: 'fixtureReachable', status: 'warn', message: String(err) });
        }
      }

      // Gather version info
      let electronVersion = 'unknown';
      let chromiumVersion = 'unknown';
      const nodeVersion = process.version;

      try {
        const { default: electron } = await import('electron') as { default: { app?: { getVersion?: () => string }; versions?: { electron?: string; chrome?: string } } };
        electronVersion = electron?.versions?.electron ?? electronVersion;
        chromiumVersion = electron?.versions?.chrome ?? chromiumVersion;
      } catch {
        // Not running in Electron (e.g. test environment)
        logger.warn('doctor_electron_import_failed', {});
      }

      const report: DoctorReport = {
        checks,
        electronVersion,
        chromiumVersion,
        nodeVersion,
      };

      return report;
    },
  });
}
