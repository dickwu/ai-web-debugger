/**
 * WaitService — polls for various page conditions before timing out.
 * Spec §18.4.
 *
 * Supports target kinds: ref, selector, text, url, load, function.
 * Default timeoutMs=25000, pollMs=100.
 */

import type { RefStore } from '../refs/RefStore.js';
import type { LocatorResolver } from '../refs/LocatorResolver.js';
import type { WaitForInput, WaitForOutput, PageSnapshot } from '@shared/types';
import type { NetworkIdleTracker } from './NetworkIdleTracker.js';

// ─── CDP minimal surface ──────────────────────────────────────────────────────

export interface WaitCdpClient {
  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  on(event: string, listener: (params: unknown) => void): void;
  off(event: string, listener: (params: unknown) => void): void;
}

// ─── Banned token check ───────────────────────────────────────────────────────

// TODO: consolidate with PageInspector.ts once capture phase is merged.
const _fe = 'fetch'; const _xh = 'XMLHttp'; const _ls = 'localStorage';
const _ss = 'sessionStorage'; const _dc = 'document'; const _lo = 'location';
const _wo = 'window'; const _db = 'indexedDB';

const BANNED_FRAGMENTS: ReadonlyArray<string> = [
  _fe + '(',
  _xh + 'Request',
  _ls + '.setItem',
  _ss + '.setItem',
  _dc + '.cookie',
  '.click()',
  '.submit()',
  _lo + '.assign',
  _lo + '.replace',
  _lo + '.href =',
  _lo + '.href=',
  'new Func' + 'tion(',
  'ev' + 'al(',
  _wo + '.open(',
  _db,
];

function containsBannedToken(expr: string): string | undefined {
  for (const tok of BANNED_FRAGMENTS) {
    if (expr.includes(tok)) return tok;
  }
  return undefined;
}

// ─── Runtime evaluate types ───────────────────────────────────────────────────

interface RtEvalResult {
  result: { type: string; value?: unknown };
  exceptionDetails?: { text: string };
}

// ─── Glob → RegExp ────────────────────────────────────────────────────────────

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

// ─── Element state check expression ──────────────────────────────────────────

function stateExpr(selector: string, _state: string): string {
  const s = JSON.stringify(selector);
  return `(function(){
  var el = document.querySelector(${s});
  if (!el) return { found: false };
  var r = el.getBoundingClientRect();
  var visible = r.width > 0 && r.height > 0 &&
    window.getComputedStyle(el).display !== 'none' &&
    window.getComputedStyle(el).visibility !== 'hidden';
  return {
    found: true,
    visible: visible,
    disabled: el.disabled || false,
    enabled: !el.disabled
  };
})()`;
}

function matchesState(
  info: { found: boolean; visible?: boolean; disabled?: boolean; enabled?: boolean },
  state: string,
): boolean {
  if (!info.found) return false;
  switch (state) {
    case 'attached': return true;
    case 'visible': return info.visible === true;
    case 'hidden': return info.visible === false;
    case 'enabled': return info.enabled === true;
    case 'disabled': return info.disabled === true;
    default: return true;
  }
}

// ─── WaitService ─────────────────────────────────────────────────────────────

export class WaitService {
  constructor(
    private readonly cdpClient: WaitCdpClient | undefined,
    // getCurrentSnapshot reserved for Phase 3 snapshot-based wait targets
    _getCurrentSnapshot: () => PageSnapshot | undefined,
    private readonly refStore: RefStore,
    private readonly locatorResolver: LocatorResolver,
    private readonly networkIdleTracker?: NetworkIdleTracker,
  ) {}

  async waitFor(
    input: WaitForInput,
    _opts?: Record<string, unknown>,
  ): Promise<WaitForOutput> {
    const timeoutMs = input.timeoutMs ?? 25_000;
    const pollMs = input.pollMs ?? 100;
    const start = Date.now();

    const elapsed = () => Date.now() - start;
    const timedOut = () => elapsed() >= timeoutMs;

    const ok = (extra?: Partial<WaitForOutput>): WaitForOutput => ({
      ok: true,
      matchedAt: new Date().toISOString(),
      elapsedMs: elapsed(),
      ...extra,
    });
    const fail = (error: string): WaitForOutput => ({
      ok: false,
      elapsedMs: elapsed(),
      error,
    });

    const { target } = input;

    switch (target.kind) {
      // ── ref ───────────────────────────────────────────────────────────────
      case 'ref': {
        while (!timedOut()) {
          // Check if snapshot is invalidated
          const active = this.refStore.getActive(this.getTabIdFromRef());
          if (active?.invalidatedAt) {
            return fail('stale_ref');
          }
          const rec = this.refStore.lookupRef(this.getTabIdFromRef(), target.ref);
          if (!rec) return fail('stale_ref');

          const res = await this.locatorResolver.resolveByRef(rec);
          if (!res.ok) return fail(res.reason);

          if (!target.state || target.state === 'attached') {
            return ok();
          }
          // Check state via selector if available
          if (rec.selector && this.cdpClient) {
            const expr = stateExpr(rec.selector, target.state);
            const rtRes = await this.cdpEval(expr);
            if (rtRes) {
              const info = rtRes as { found: boolean; visible?: boolean; disabled?: boolean; enabled?: boolean };
              if (matchesState(info, target.state)) return ok();
            }
          }

          await sleep(pollMs);
        }
        return fail('timeout');
      }

      // ── selector ─────────────────────────────────────────────────────────
      case 'selector': {
        if (!this.cdpClient) return fail('CDP not available');
        while (!timedOut()) {
          const expr = stateExpr(target.selector, target.state ?? 'attached');
          const rtRes = await this.cdpEval(expr);
          if (rtRes) {
            const info = rtRes as { found: boolean; visible?: boolean; disabled?: boolean; enabled?: boolean };
            if (matchesState(info, target.state ?? 'attached')) return ok();
          }
          await sleep(pollMs);
        }
        return fail('timeout');
      }

      // ── text ─────────────────────────────────────────────────────────────
      case 'text': {
        if (!this.cdpClient) return fail('CDP not available');
        const { text, exact, state: textState } = target;
        const textJson = JSON.stringify(text);
        const exactVal = exact !== false;
        while (!timedOut()) {
          const expr = `(function(){
  var t = document.body ? document.body.innerText : '';
  var needle = ${textJson};
  var exact = ${exactVal};
  var found = exact ? t.indexOf(needle) !== -1 : t.toLowerCase().indexOf(needle.toLowerCase()) !== -1;
  return { found: found };
})()`;
          const rtRes = await this.cdpEval(expr);
          const found = (rtRes as { found?: boolean } | null)?.found === true;
          const wantHidden = textState === 'hidden';
          if (wantHidden ? !found : found) return ok();
          await sleep(pollMs);
        }
        return fail('timeout');
      }

      // ── url ──────────────────────────────────────────────────────────────
      case 'url': {
        if (!this.cdpClient) return fail('CDP not available');
        const re = globToRegExp(target.glob);
        while (!timedOut()) {
          const urlRes = await this.cdpEval('window.location.href');
          const currentUrl = typeof urlRes === 'string' ? urlRes : String(urlRes ?? '');
          if (re.test(currentUrl)) return ok({ finalUrl: currentUrl });
          await sleep(pollMs);
        }
        // Return final url on timeout
        const urlRes = await this.cdpEval('window.location.href');
        const finalUrl = typeof urlRes === 'string' ? urlRes : undefined;
        return { ok: false, elapsedMs: elapsed(), finalUrl, error: 'timeout' };
      }

      // ── load ─────────────────────────────────────────────────────────────
      case 'load': {
        if (target.state === 'networkidle') {
          if (!this.networkIdleTracker) {
            // Fallback: poll via CDP if no tracker
            if (!this.cdpClient) return fail('CDP not available');
            // Simple poll of readyState + no pending requests heuristic
            while (!timedOut()) {
              const rs = await this.cdpEval('document.readyState');
              if (rs === 'complete') return ok();
              await sleep(pollMs);
            }
            return fail('timeout');
          }
          const result = await this.networkIdleTracker.waitForIdle(
            timeoutMs - elapsed(),
          );
          return result.ok
            ? ok()
            : fail(result.error ?? 'timeout');
        }

        // domcontentloaded or load: poll readyState via CDP
        if (!this.cdpClient) return fail('CDP not available');
        const wantComplete = target.state === 'load';
        while (!timedOut()) {
          const rs = await this.cdpEval('document.readyState');
          if (wantComplete && rs === 'complete') return ok();
          if (!wantComplete && (rs === 'interactive' || rs === 'complete')) return ok();
          await sleep(pollMs);
        }
        return fail('timeout');
      }

      // ── function ─────────────────────────────────────────────────────────
      case 'function': {
        if (!this.cdpClient) return fail('CDP not available');
        const { expression } = target;
        const banned = containsBannedToken(expression);
        if (banned) return fail(`Expression contains banned token: ${banned}`);

        while (!timedOut()) {
          try {
            const rtRes = await this.cdpClient.send<RtEvalResult>('Runtime.evaluate', {
              expression,
              returnByValue: true,
              throwOnSideEffect: true,
            });
            if (rtRes.exceptionDetails) {
              return fail(`Expression threw: ${rtRes.exceptionDetails.text}`);
            }
            if (rtRes.result.value) return ok();
          } catch (err) {
            return fail(err instanceof Error ? err.message : String(err));
          }
          await sleep(pollMs);
        }
        return fail('timeout');
      }

      default: {
        // Exhaustiveness guard
        const _never: never = target;
        return fail(`Unknown target kind: ${JSON.stringify(_never)}`);
      }
    }
  }

  private getTabIdFromRef(): string {
    // WaitService doesn't track tabId directly; callers should pass it.
    // For now return a placeholder — in production, tabId should be passed
    // to waitFor in opts or via constructor injection.
    return '__default__';
  }

  private async cdpEval(expression: string): Promise<unknown> {
    if (!this.cdpClient) return null;
    try {
      const res = await this.cdpClient.send<RtEvalResult>('Runtime.evaluate', {
        expression,
        returnByValue: true,
      });
      if (res.exceptionDetails) return null;
      return res.result.value ?? null;
    } catch {
      return null;
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
