/**
 * PageTools — page inspection and interaction tools.
 * Spec §7.2, §18.2–18.6.
 *
 * Tools:
 *   page.snapshot, page.screenshot, page.get_interactive_elements,
 *   page.get_by_ref, page.find, page.query_selector, page.wait_for,
 *   page.scroll, page.click, page.type, page.press, page.evaluate_readonly
 */

import type { ToolRegistry, ToolContext } from './ToolRegistry.js';
import type { PageInspector } from '../capture/PageInspector.js';
import type { ScreenshotService } from '../capture/ScreenshotService.js';
import type { RefStore } from '../refs/RefStore.js';
import type { RefInvalidationTracker } from '../refs/RefInvalidationTracker.js';
import type { LocatorResolver } from '../refs/LocatorResolver.js';
import type { WaitService } from '../wait/WaitService.js';
import { formatJson, formatText } from '../refs/SnapshotFormatter.js';
import { annotateScreenshot } from '../refs/AnnotatedScreenshotService.js';
import { BANNED_RW_TOKENS } from '../capture/PageInspector.js';
import { logger } from '../logging/logger.js';
import type { ElementRef } from '@shared/types.js';
import {
  page_snapshotSchema,
  page_screenshotSchema,
  page_get_interactive_elementsSchema,
  page_get_by_refSchema,
  page_findSchema,
  page_query_selectorSchema,
  page_wait_forSchema,
  page_scrollSchema,
  page_clickSchema,
  page_typeSchema,
  page_pressSchema,
  page_evaluate_readonlySchema,
} from './toolSchemas.js';

// ─── Sensitive field pattern ──────────────────────────────────────────────────

const SENSITIVE_FIELD_PATTERN =
  /password|otp|cvv|cvc|ssn|card.?number|credit.?card|secret/i;

// ─── CDP minimal surface ──────────────────────────────────────────────────────

interface PageCdpSend {
  (method: string, params?: Record<string, unknown>): Promise<unknown>;
}

// ─── Context ─────────────────────────────────────────────────────────────────

interface PageCtx extends ToolContext {
  pageInspector: PageInspector;
  screenshotService: ScreenshotService;
  refStore: RefStore;
  refTracker: RefInvalidationTracker;
  locatorResolver: LocatorResolver;
  waitService: WaitService;
  cdpSend: PageCdpSend;
  tabId: string;
  currentUrl?: string;
  sessionDir?: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type CdpMouseButton = 'left' | 'middle' | 'right' | 'none' | 'back' | 'forward';

// ─── registerPageTools ────────────────────────────────────────────────────────

export function registerPageTools(registry: ToolRegistry): void {
  // ── page.snapshot ──────────────────────────────────────────────────────────

  registry.register({
    name: 'page.snapshot',
    description:
      'Capture the current page structure with element refs (@e1, @e2, ...). Returns enriched JSON and compact text.',
    category: 'snapshot',
    risk: 'read',
    requiresApproval: false,
    output: 'page-data',
    inputSchema: page_snapshotSchema,
    async handler(_input, ctx) {
      const { pageInspector, refStore, tabId } = ctx as PageCtx;

      // 1. Raw snapshot from CDP
      const snapshot = await pageInspector.snapshot();

      // 2. Create ref map
      const refMap = refStore.createSnapshot(
        tabId,
        undefined,
        snapshot.navigationId,
        snapshot.interactiveElements,
      );

      // 3. Enrich with refs
      const enrichedJson = formatJson(snapshot, refMap);
      const compactText = formatText(snapshot, refMap);

      return {
        snapshotId: refMap.snapshotId,
        version: refMap.version,
        json: enrichedJson,
        text: compactText,
      };
    },
  });

  // ── page.screenshot ────────────────────────────────────────────────────────

  registry.register({
    name: 'page.screenshot',
    description: 'Capture a screenshot of the current page, optionally annotated with element refs.',
    category: 'snapshot',
    risk: 'read',
    requiresApproval: false,
    output: 'plain',
    inputSchema: page_screenshotSchema,
    async handler(input, ctx) {
      const { pageInspector, refStore, tabId, sessionDir } = ctx as PageCtx;

      // 1. Raw screenshot
      const result = await pageInspector.screenshot({
        fullPage: input.fullPage,
        format: input.format,
        quality: input.quality,
      });

      // 2. If annotate requested and we have refs, overlay badges
      if (input.annotate && sessionDir) {
        const activeRefMap = refStore.getActive(tabId);
        if (activeRefMap) {
          const refs = Object.values(activeRefMap.refs).map((rec) => ({
            ref: rec.ref,
            role: rec.role,
            name: rec.name,
            bounds: rec.bounds,
          }));

          // Read back the file as base64 for annotation
          const { readFileSync } = await import('node:fs');
          const base64 = readFileSync(result.path).toString('base64');

          const annotated = annotateScreenshot(base64, refs, {
            outputDir: sessionDir,
          });

          return {
            screenshotId: annotated.screenshotId,
            path: annotated.path,
            capturedAt: result.capturedAt,
            refLegend: input.includeRefLegend ? annotated.refLegend : undefined,
          };
        }
      }

      return {
        screenshotId: result.screenshotId,
        path: result.path,
        capturedAt: result.capturedAt,
        width: result.width,
        height: result.height,
      };
    },
  });

  // ── page.get_interactive_elements ──────────────────────────────────────────

  registry.register({
    name: 'page.get_interactive_elements',
    description: 'List interactive elements from the last snapshot, with optional filters.',
    category: 'snapshot',
    risk: 'read',
    requiresApproval: false,
    output: 'page-data',
    inputSchema: page_get_interactive_elementsSchema,
    async handler(input, ctx) {
      const { pageInspector, refStore, tabId } = ctx as PageCtx;

      const snapshot = await pageInspector.snapshot();
      const refMap = refStore.getActive(tabId);

      const elements = pageInspector.getInteractiveElements(snapshot, {
        role: input.role,
        textIncludes: input.textIncludes,
        visibleOnly: input.visibleOnly,
        limit: input.limit,
      });

      // Enrich with refs if we have an active map
      if (refMap) {
        const refsBySelector = new Map<string, ElementRef>();
        for (const [ref, rec] of Object.entries(refMap.refs)) {
          if (rec.selector) {
            refsBySelector.set(rec.selector, ref as ElementRef);
          }
        }
        const enriched = elements.map((el) => ({
          ...el,
          ref: el.selector ? refsBySelector.get(el.selector) : undefined,
        }));
        return { elements: enriched, total: snapshot.interactiveElements.length };
      }

      return { elements, total: snapshot.interactiveElements.length };
    },
  });

  // ── page.get_by_ref ────────────────────────────────────────────────────────

  registry.register({
    name: 'page.get_by_ref',
    description: 'Look up an element ref (@e1, @e2, ...) from the current snapshot.',
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'page-data',
    inputSchema: page_get_by_refSchema,
    async handler(input, ctx) {
      const { refStore, tabId } = ctx as PageCtx;
      const ref = input.ref as ElementRef;
      const record = refStore.lookupRef(tabId, ref);
      if (!record) {
        throw new Error(`stale_ref:${ref}`);
      }
      return record;
    },
  });

  // ── page.find ──────────────────────────────────────────────────────────────

  registry.register({
    name: 'page.find',
    description:
      'Find elements by role, text, label, placeholder, etc. Optionally perform an action on the match.',
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'page-data',
    inputSchema: page_findSchema,
    async handler(input, ctx) {
      const { locatorResolver } = ctx as PageCtx;
      const result = await locatorResolver.findBy(input);
      return result;
    },
  });

  // ── page.query_selector ────────────────────────────────────────────────────

  registry.register({
    name: 'page.query_selector',
    description: 'Query the page for an element by CSS selector. Returns tag, text, bounds.',
    category: 'get',
    risk: 'read',
    requiresApproval: false,
    output: 'page-data',
    inputSchema: page_query_selectorSchema,
    async handler(input, ctx) {
      const { pageInspector } = ctx as PageCtx;
      const result = await pageInspector.querySelector(
        input.selector,
        input.includeOuterHTML,
        input.includeText !== false,
        input.includeComputedStyle,
      );
      return result;
    },
  });

  // ── page.wait_for ──────────────────────────────────────────────────────────

  registry.register({
    name: 'page.wait_for',
    description: 'Wait for an element, URL, load state, or function expression to be satisfied.',
    category: 'wait',
    risk: 'read',
    requiresApproval: false,
    output: 'plain',
    inputSchema: page_wait_forSchema,
    async handler(input, ctx) {
      const { waitService } = ctx as PageCtx;
      return waitService.waitFor(input as import('@shared/types.js').WaitForInput);
    },
  });

  // ── page.scroll ────────────────────────────────────────────────────────────

  registry.register({
    name: 'page.scroll',
    description: 'Scroll the page by the given pixel offsets.',
    category: 'interact',
    risk: 'page_action',
    requiresApproval: false,
    output: 'plain',
    inputSchema: page_scrollSchema,
    async handler(input, ctx) {
      const { cdpSend } = ctx as PageCtx;
      const left = input.left ?? 0;
      const top = input.top ?? 0;

      if (input.selector) {
        // Scroll a specific element into view
        const selector = JSON.stringify(input.selector);
        await cdpSend('Runtime.evaluate', {
          expression: `document.querySelector(${selector})?.scrollIntoView({ behavior: 'instant' })`,
          returnByValue: true,
          timeout: 2000,
        });
      } else {
        await cdpSend('Runtime.evaluate', {
          expression: `window.scrollBy({ left: ${left}, top: ${top}, behavior: 'instant' })`,
          returnByValue: true,
          timeout: 2000,
        });
      }

      return { ok: true, scrolled: { left, top } };
    },
  });

  // ── page.click ────────────────────────────────────────────────────────────

  registry.register({
    name: 'page.click',
    description:
      'Click an element identified by ref, selector, or x/y coordinates.',
    category: 'click',
    risk: 'page_action',
    requiresApproval: true,
    output: 'plain',
    inputSchema: page_clickSchema,
    async handler(input, ctx) {
      const { cdpSend, refStore, locatorResolver, refTracker, tabId } =
        ctx as PageCtx;
      const button = input.button ?? 'left';

      let x: number;
      let y: number;
      let targetDescription: string;

      if (input.ref) {
        const ref = input.ref as ElementRef;
        const rec = refStore.lookupRef(tabId, ref);
        if (!rec) {
          return { ok: false, error: `stale_ref:${ref}` };
        }
        const resolved = await locatorResolver.resolveByRef(rec);
        if (!resolved.ok) {
          return { ok: false, error: resolved.reason };
        }
        if (!rec.bounds) {
          return { ok: false, error: 'no_bounds_for_ref' };
        }
        x = Math.round(rec.bounds.x + rec.bounds.width / 2);
        y = Math.round(rec.bounds.y + rec.bounds.height / 2);
        targetDescription = ref;

        // Scroll into view (benign — does not mutate page state from agent perspective)
        if (rec.selector) {
          const sel = JSON.stringify(rec.selector);
          await cdpSend('Runtime.evaluate', {
            expression: `document.querySelector(${sel})?.scrollIntoView({ behavior: 'instant', block: 'nearest' })`,
            returnByValue: true,
            timeout: 2000,
          }).catch(() => undefined);
        }
      } else if (input.selector) {
        type QsResult = { result: { value?: { found?: boolean; bounds?: { x: number; y: number; width: number; height: number } } } };
        const sel = JSON.stringify(input.selector);
        const res = await cdpSend('Runtime.evaluate', {
          expression: `(function(){var el=document.querySelector(${sel});if(!el)return null;el.scrollIntoView({behavior:'instant',block:'nearest'});var r=el.getBoundingClientRect();return{found:true,bounds:{x:r.x,y:r.y,width:r.width,height:r.height}}})()`,
          returnByValue: true,
          timeout: 2000,
        }) as QsResult;

        const val = res?.result?.value;
        if (!val?.found || !val.bounds) {
          return { ok: false, error: `element_not_found:${input.selector}` };
        }
        x = Math.round(val.bounds.x + val.bounds.width / 2);
        y = Math.round(val.bounds.y + val.bounds.height / 2);
        targetDescription = input.selector;
      } else if (input.x !== undefined && input.y !== undefined) {
        x = input.x;
        y = input.y;
        targetDescription = `(${x},${y})`;
      } else {
        return { ok: false, error: 'missing_target' };
      }

      // Dispatch click via CDP
      const cdpButton = button as CdpMouseButton;
      await cdpSend('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button: cdpButton,
        clickCount: 1,
      });
      await cdpSend('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button: cdpButton,
        clickCount: 1,
      });

      // 200ms settle
      await sleep(200);

      // Notify invalidation tracker
      refTracker.notifyPageAction();

      // Capture delta info
      type UrlResult = { result: { value?: string } };
      const urlRes = await cdpSend('Runtime.evaluate', {
        expression: 'window.location.href',
        returnByValue: true,
        timeout: 1000,
      }).catch(() => null) as UrlResult | null;
      const newUrl = urlRes?.result?.value;

      logger.info('tool_page_click', { target: targetDescription, x, y });

      return {
        ok: true,
        action: 'click',
        target: targetDescription,
        newUrl,
      };
    },
  });

  // ── page.type ─────────────────────────────────────────────────────────────

  registry.register({
    name: 'page.type',
    description: 'Type text into an element identified by ref or selector.',
    category: 'fill',
    risk: 'page_action',
    requiresApproval: true,
    output: 'plain',
    inputSchema: page_typeSchema,
    async handler(input, ctx) {
      const { cdpSend, refStore, locatorResolver, refTracker, tabId } =
        ctx as PageCtx;

      // Resolve element
      let selector: string | undefined;
      let elementName = '';
      let elementType = '';

      if (input.ref) {
        const ref = input.ref as ElementRef;
        const rec = refStore.lookupRef(tabId, ref);
        if (!rec) {
          return { ok: false, error: `stale_ref:${ref}` };
        }
        const resolved = await locatorResolver.resolveByRef(rec);
        if (!resolved.ok) {
          return { ok: false, error: resolved.reason };
        }
        selector = rec.selector;
        elementName = rec.name ?? rec.placeholder ?? '';
        elementType = rec.type ?? '';
      } else if (input.selector) {
        selector = input.selector;
      }

      if (!selector) {
        return { ok: false, error: 'no_selector_resolved' };
      }

      // Sensitive field detection — extra caution logged but category 'fill' already requires confirm
      const isSensitive =
        SENSITIVE_FIELD_PATTERN.test(elementName) ||
        SENSITIVE_FIELD_PATTERN.test(elementType) ||
        SENSITIVE_FIELD_PATTERN.test(input.selector ?? '');
      if (isSensitive) {
        logger.warn('tool_page_type_sensitive_field', {
          element: elementName || selector,
          type: elementType,
        });
      }

      const selJson = JSON.stringify(selector);

      // Focus element
      await cdpSend('Runtime.evaluate', {
        expression: `document.querySelector(${selJson})?.focus()`,
        returnByValue: true,
        timeout: 2000,
      }).catch(() => undefined);

      // Clear before if requested
      if (input.clearBefore) {
        await cdpSend('Runtime.evaluate', {
          expression: `(function(){var el=document.querySelector(${selJson});if(el&&'value' in el)el.value='';})()`,
          returnByValue: true,
          timeout: 2000,
        }).catch(() => undefined);
        await cdpSend('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', modifiers: 8 }).catch(() => undefined);
        await cdpSend('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace' }).catch(() => undefined);
      }

      // Type via CDP insertText
      await cdpSend('Input.insertText', { text: input.text });

      // Submit if requested
      if (input.submit) {
        await cdpSend('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Return',
          code: 'Enter',
          nativeVirtualKeyCode: 13,
          windowsVirtualKeyCode: 13,
        });
        await cdpSend('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: 'Return',
          code: 'Enter',
          nativeVirtualKeyCode: 13,
          windowsVirtualKeyCode: 13,
        });
      }

      // Notify invalidation
      refTracker.notifyPageAction();

      // Log without the actual text value
      logger.info('tool_page_type', {
        selector,
        textLength: input.text.length,
        clearBefore: input.clearBefore,
        submit: input.submit,
      });

      return {
        ok: true,
        action: 'type',
        target: input.ref ?? selector,
        textLength: input.text.length,
        submitted: input.submit ?? false,
      };
    },
  });

  // ── page.press ────────────────────────────────────────────────────────────

  registry.register({
    name: 'page.press',
    description: 'Dispatch a named key event (e.g. "Enter", "Tab", "Escape").',
    category: 'interact',
    risk: 'page_action',
    requiresApproval: false,
    output: 'plain',
    inputSchema: page_pressSchema,
    async handler(input, ctx) {
      const { cdpSend } = ctx as PageCtx;

      // Focus element first if provided
      if (input.selector) {
        const sel = JSON.stringify(input.selector);
        await cdpSend('Runtime.evaluate', {
          expression: `document.querySelector(${sel})?.focus()`,
          returnByValue: true,
          timeout: 2000,
        }).catch(() => undefined);
      } else if (input.ref) {
        // ref-based: noop (element already focused from prior type/click)
      }

      await cdpSend('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: input.key,
      });
      await cdpSend('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: input.key,
      });

      return { ok: true, key: input.key };
    },
  });

  // ── page.evaluate_readonly ────────────────────────────────────────────────

  registry.register({
    name: 'page.evaluate_readonly',
    description:
      'Evaluate a read-only JavaScript expression in the page context. ' +
      'Banned tokens block write-capable expressions.',
    category: 'eval-readonly',
    risk: 'unsafe_js',
    requiresApproval: true,
    output: 'page-data',
    inputSchema: page_evaluate_readonlySchema,
    async handler(input, ctx) {
      const { pageInspector } = ctx as PageCtx;

      // Reuse PageInspector.evaluateReadonly which enforces BANNED_RW_TOKENS
      const result = await pageInspector.evaluateReadonly(
        input.expression,
        input.timeoutMs,
      );

      return result;
    },
  });
}

// Re-export BANNED_RW_TOKENS for tests
export { BANNED_RW_TOKENS };
