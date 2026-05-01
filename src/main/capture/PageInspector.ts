/**
 * PageInspector — read-only page snapshot, screenshot, element queries.
 *
 * Per spec §6.6. The PAGE_SNAPSHOT_SCRIPT is verbatim from spec lines 751–836.
 * All evaluation is read-only. Banned-token check guards evaluateReadonly.
 */

import type { CDPClient } from '../cdp/CDPClient.js';
import type { ScreenshotService } from './ScreenshotService.js';
import type { PageSnapshot, InteractiveElement } from '@shared/types.js';
import type {
  RuntimeEvaluateResult,
  PageCaptureScreenshotResult,
} from '../cdp/cdpTypes.js';
import { logger } from '../logging/logger.js';
import { randomUUID } from 'node:crypto';

// ─── Banned tokens for evaluateReadonly ──────────────────────────────────────

export const BANNED_RW_TOKENS: readonly string[] = [
  'fetch(',
  'XMLHttpRequest',
  'localStorage.set',
  'document.cookie=',
  '.click(',
  '.submit(',
  'location=',
  'location.href=',
  'history.pushState',
  'window.open',
  '.dispatchEvent',
  'document.write',
];

// Dynamic-code constructors checked separately (substring match)
const BANNED_DYNAMIC_CODE = ['eval(', 'Function('] as const;

// ─── PAGE_SNAPSHOT_SCRIPT — verbatim from spec §6.6 ─────────────────────────

// NOTE: This string is sent to the *target page* via CDP Runtime.evaluate.
// It is not executed in Node.js context. The eval/Function references are
// in the BANNED_RW_TOKENS list to prevent the *user* from sending them via
// evaluateReadonly — they are not used by this script itself.
export const PAGE_SNAPSHOT_SCRIPT = `(() => {
  const byText = (s) => (s || '').replace(/\\s+/g, ' ').trim().slice(0, 500);
  const cssEscape = globalThis.CSS?.escape ?? ((v) => String(v).replace(/[^a-zA-Z0-9_-]/g, '\\\\$&'));

  function selectorFor(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return undefined;
    if (el.id) return '#' + cssEscape(el.id);
    const parts = [];
    let cur = el;
    for (let depth = 0; cur && cur.nodeType === Node.ELEMENT_NODE && depth < 5; depth++, cur = cur.parentElement) {
      const tag = cur.tagName.toLowerCase();
      const name = cur.getAttribute('name');
      const testId = cur.getAttribute('data-testid') || cur.getAttribute('data-test');
      let part = tag;
      if (testId) part += '[data-testid="' + testId.replace(/"/g, '\\"') + '"]';
      else if (name) part += '[name="' + name.replace(/"/g, '\\"') + '"]';
      else {
        const siblings = cur.parentElement ? [...cur.parentElement.children].filter(x => x.tagName === cur.tagName) : [];
        if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(cur) + 1) + ')';
      }
      parts.unshift(part);
    }
    return parts.join(' > ');
  }

  function rectFor(el) {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }

  const headings = [...document.querySelectorAll('h1,h2,h3')].slice(0, 80).map(el => ({
    level: Number(el.tagName.slice(1)),
    text: byText(el.textContent),
    selector: selectorFor(el),
  }));

  const links = [...document.querySelectorAll('a[href]')].slice(0, 200).map(el => ({
    text: byText(el.textContent || el.getAttribute('aria-label')),
    href: el.href,
    selector: selectorFor(el),
  }));

  const interactive = [...document.querySelectorAll('a[href],button,input,textarea,select,[role],summary,[tabindex]')]
    .slice(0, 300)
    .map(el => ({
      tagName: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || undefined,
      name: byText(el.getAttribute('aria-label') || el.getAttribute('name') || el.textContent),
      text: byText(el.textContent),
      value: 'value' in el ? String(el.value).slice(0, 200) : undefined,
      placeholder: el.getAttribute('placeholder') || undefined,
      href: el.href || undefined,
      type: el.getAttribute('type') || undefined,
      selector: selectorFor(el),
      disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      checked: 'checked' in el ? Boolean(el.checked) : undefined,
      focused: el === document.activeElement,
      visible: !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length),
      bounds: rectFor(el),
    }));

  const meta = {};
  for (const m of [...document.querySelectorAll('meta[name],meta[property]')].slice(0, 100)) {
    meta[m.getAttribute('name') || m.getAttribute('property')] = m.getAttribute('content') || '';
  }

  return {
    url: location.href,
    title: document.title,
    readyState: document.readyState,
    language: document.documentElement.lang || undefined,
    viewport: { width: innerWidth, height: innerHeight, deviceScaleFactor: devicePixelRatio },
    headings,
    links,
    interactiveElements: interactive,
    forms: [...document.forms].slice(0, 50).map(form => ({
      selector: selectorFor(form),
      action: form.action,
      method: form.method,
      fields: [...form.elements].slice(0, 100).map(selectorFor),
    })),
    scripts: [...document.scripts].slice(0, 100).map(s => ({ src: s.src, type: s.type, async: s.async, defer: s.defer, integrity: s.integrity })),
    stylesheets: [...document.querySelectorAll('link[rel~="stylesheet"]')].slice(0, 100).map(l => ({ href: l.href, integrity: l.integrity })),
    meta,
  };
})()`;

// ─── Screenshot options ───────────────────────────────────────────────────────

export interface ScreenshotOptions {
  fullPage?: boolean;
  format?: 'png' | 'jpeg';
  quality?: number;
}

// ─── querySelector result ──────────────────────────────────────────────────────

export interface QuerySelectorResult {
  found: boolean;
  tagName?: string;
  text?: string;
  outerHTML?: string;
  bounds?: { x: number; y: number; width: number; height: number };
  computedStyle?: Record<string, string>;
}

// ─── evaluateReadonly result ──────────────────────────────────────────────────

export interface EvaluateReadonlyResult {
  ok: boolean;
  value?: unknown;
  exception?: unknown;
}

export class PageInspector {
  constructor(
    private readonly cdp: CDPClient,
    private readonly screenshotService: ScreenshotService,
    private readonly getNavigationId: () => string | undefined,
  ) {}

  // ─── Snapshot ────────────────────────────────────────────────────────────────

  async snapshot(): Promise<PageSnapshot> {
    const result = await this.cdp.send<RuntimeEvaluateResult>('Runtime.evaluate', {
      expression: PAGE_SNAPSHOT_SCRIPT,
      returnByValue: true,
      awaitPromise: true,
      timeout: 3000,
    });

    if (result.exceptionDetails) {
      logger.warn('page_snapshot_exception', {
        text: result.exceptionDetails.text,
      });
    }

    // Treat result as untrusted page output
    const raw = result.result?.value as Partial<PageSnapshot> | undefined;

    const snap: PageSnapshot = {
      id: randomUUID(),
      navigationId: this.getNavigationId(),
      capturedAt: new Date().toISOString(),
      url: String(raw?.url ?? ''),
      title: String(raw?.title ?? ''),
      readyState: (raw?.readyState ?? 'complete') as DocumentReadyState,
      language: raw?.language,
      viewport: raw?.viewport ?? { width: 0, height: 0 },
      headings: raw?.headings ?? [],
      links: raw?.links ?? [],
      forms: (raw?.forms ?? []) as PageSnapshot['forms'],
      interactiveElements: (raw?.interactiveElements ?? []).map((el, idx) => ({
        ...el,
        id: `@e${idx + 1}`,
      })),
      frames: raw?.frames ?? [],
      scripts: raw?.scripts ?? [],
      stylesheets: raw?.stylesheets ?? [],
      meta: (raw?.meta ?? {}) as Record<string, string>,
      warnings: raw?.warnings ?? [],
    };

    return snap;
  }

  // ─── Screenshot ───────────────────────────────────────────────────────────────

  async screenshot(opts: ScreenshotOptions = {}): Promise<{ screenshotId: string; path: string; capturedAt: string; width?: number; height?: number }> {
    const result = await this.cdp.send<PageCaptureScreenshotResult>('Page.captureScreenshot', {
      format: opts.format ?? 'png',
      captureBeyondViewport: opts.fullPage === true,
      ...(opts.quality !== undefined ? { quality: opts.quality } : {}),
    });

    return this.screenshotService.save(result.data, opts);
  }

  // ─── Interactive elements ─────────────────────────────────────────────────────

  getInteractiveElements(
    snapshot: PageSnapshot,
    filter: {
      role?: string;
      textIncludes?: string;
      visibleOnly?: boolean;
      limit?: number;
    } = {},
  ): InteractiveElement[] {
    let elements = snapshot.interactiveElements;

    if (filter.role !== undefined) {
      elements = elements.filter((el) => el.role === filter.role);
    }
    if (filter.textIncludes !== undefined) {
      const needle = filter.textIncludes.toLowerCase();
      elements = elements.filter(
        (el) =>
          el.text?.toLowerCase().includes(needle) ||
          el.name?.toLowerCase().includes(needle),
      );
    }
    if (filter.visibleOnly === true) {
      elements = elements.filter((el) => el.visible !== false);
    }

    const limit = filter.limit ?? 300;
    return elements.slice(0, limit);
  }

  // ─── querySelector ────────────────────────────────────────────────────────────

  async querySelector(
    selector: string,
    includeOuterHTML = false,
    includeText = true,
    includeComputedStyle = false,
  ): Promise<QuerySelectorResult> {
    const outerHTMLCap = 20 * 1024; // 20 KB
    const computedStyleFields = [
      'display', 'visibility', 'opacity', 'position', 'zIndex',
      'color', 'backgroundColor', 'fontSize', 'pointerEvents',
    ];

    const expression = `
      (() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return { found: false };
        const r = el.getBoundingClientRect();
        const result = {
          found: true,
          tagName: el.tagName.toLowerCase(),
          ${includeText ? 'text: (el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 500),' : ''}
          ${includeOuterHTML ? `outerHTML: el.outerHTML.slice(0, ${outerHTMLCap}),` : ''}
          bounds: { x: r.x, y: r.y, width: r.width, height: r.height },
          ${
            includeComputedStyle
              ? `computedStyle: (() => {
                  const cs = getComputedStyle(el);
                  return ${JSON.stringify(computedStyleFields)}.reduce((acc, k) => {
                    acc[k] = cs[k] || '';
                    return acc;
                  }, {});
                })(),`
              : ''
          }
        };
        return result;
      })()
    `;

    const result = await this.cdp.send<RuntimeEvaluateResult>('Runtime.evaluate', {
      expression,
      returnByValue: true,
      timeout: 2000,
    });

    if (result.exceptionDetails) {
      return { found: false };
    }

    return (result.result?.value as QuerySelectorResult | undefined) ?? { found: false };
  }

  // ─── evaluateReadonly ─────────────────────────────────────────────────────────

  async evaluateReadonly(expression: string, timeoutMs?: number): Promise<EvaluateReadonlyResult> {
    // Banned token check — substring-based per spec §6.6
    for (const token of BANNED_RW_TOKENS) {
      if (expression.includes(token)) {
        return {
          ok: false,
          exception: `banned_token:${token}`,
        };
      }
    }
    for (const token of BANNED_DYNAMIC_CODE) {
      if (expression.includes(token)) {
        return {
          ok: false,
          exception: `banned_token:${token}`,
        };
      }
    }

    try {
      const result = await this.cdp.send<RuntimeEvaluateResult>('Runtime.evaluate', {
        expression,
        returnByValue: true,
        throwOnSideEffect: true,
        timeout: timeoutMs ?? 1000,
      });

      if (result.exceptionDetails) {
        return {
          ok: false,
          exception: result.exceptionDetails.exception?.description ?? result.exceptionDetails.text,
        };
      }

      return {
        ok: true,
        value: result.result?.value,
      };
    } catch (err) {
      // throwOnSideEffect may cause CDP to reject the call
      const msg = String(err);
      if (msg.includes('side effect') || msg.includes('EvalError')) {
        return { ok: false, exception: 'side_effect_likely' };
      }
      return { ok: false, exception: msg };
    }
  }
}
