/**
 * Zod schemas for every tool input.
 * Spec §7.2, §18.3 (find), §18.4 (wait_for), §18.5 (batch), §18.6 (screenshot).
 *
 * Each schema is named <tool>Schema with dots replaced by underscores.
 * E.g. browser.open_url → browser_open_urlSchema.
 */

import { z } from 'zod';

// ─── Browser tools ───────────────────────────────────────────────────────────

export const browser_open_urlSchema = z.object({
  url: z.string().min(1),
  waitUntil: z.enum(['domcontentloaded', 'load', 'networkidle']).optional(),
  timeoutMs: z.number().int().positive().optional(),
});

export const browser_open_blankSchema = z.object({});

export const browser_reloadSchema = z.object({
  ignoreCache: z.boolean().optional(),
});

export const browser_backSchema = z.object({});

export const browser_forwardSchema = z.object({});

export const browser_stopSchema = z.object({});

export const browser_wait_for_load_stateSchema = z.object({
  state: z.enum(['domcontentloaded', 'load', 'networkidle']),
  timeoutMs: z.number().int().positive().optional(),
});

export const browser_batchSchema = z.object({
  commands: z
    .array(
      z.object({
        tool: z.string().min(1),
        args: z.unknown(),
        label: z.string().optional(),
      }),
    )
    .min(1)
    .max(20),
  bail: z.boolean().optional().default(true),
  maxCommands: z.number().int().positive().max(20).optional().default(20),
});

// ─── Page tools ──────────────────────────────────────────────────────────────

export const page_snapshotSchema = z.object({
  includeAccessibility: z.boolean().optional(),
  includeDomSummary: z.boolean().optional(),
  maxElements: z.number().int().positive().optional(),
});

export const page_screenshotSchema = z.object({
  fullPage: z.boolean().optional(),
  selector: z.string().optional(),
  annotate: z.boolean().optional(),
  includeRefLegend: z.boolean().optional(),
  format: z.enum(['png', 'jpeg']).optional(),
  quality: z.number().int().min(0).max(100).optional(),
});

export const page_get_interactive_elementsSchema = z.object({
  role: z.string().optional(),
  textIncludes: z.string().optional(),
  visibleOnly: z.boolean().optional(),
  limit: z.number().int().positive().optional(),
});

export const page_get_by_refSchema = z.object({
  ref: z.string().regex(/^@e\d+$/),
});

export const page_findSchema = z.object({
  by: z.enum(['role', 'text', 'label', 'placeholder', 'alt', 'title', 'testid', 'selector']),
  value: z.string().min(1),
  action: z
    .enum(['return', 'click', 'type', 'fill', 'focus', 'hover', 'check', 'uncheck', 'get_text'])
    .optional(),
  actionValue: z.string().optional(),
  name: z.string().optional(),
  exact: z.boolean().optional(),
  nth: z.number().int().min(0).optional(),
  visibleOnly: z.boolean().optional(),
  timeoutMs: z.number().int().positive().optional(),
});

export const page_query_selectorSchema = z.object({
  selector: z.string().min(1),
  includeOuterHTML: z.boolean().optional(),
  includeText: z.boolean().optional(),
  includeComputedStyle: z.boolean().optional(),
});

export const page_wait_forSchema = z.object({
  target: z.union([
    z.object({
      kind: z.literal('ref'),
      ref: z.string().regex(/^@e\d+$/),
      state: z.enum(['attached', 'visible', 'hidden', 'enabled', 'disabled']).optional(),
    }),
    z.object({
      kind: z.literal('selector'),
      selector: z.string().min(1),
      state: z.enum(['attached', 'visible', 'hidden', 'enabled', 'disabled']).optional(),
    }),
    z.object({
      kind: z.literal('text'),
      text: z.string().min(1),
      exact: z.boolean().optional(),
      state: z.enum(['visible', 'hidden']).optional(),
    }),
    z.object({
      kind: z.literal('url'),
      glob: z.string().min(1),
    }),
    z.object({
      kind: z.literal('load'),
      state: z.enum(['domcontentloaded', 'load', 'networkidle']),
    }),
    z.object({
      kind: z.literal('function'),
      expression: z.string().min(1),
      readonly: z.literal(true).optional(),
    }),
  ]),
  timeoutMs: z.number().int().positive().optional(),
  pollMs: z.number().int().positive().optional(),
});

export const page_scrollSchema = z.object({
  left: z.number().optional().default(0),
  top: z.number().optional().default(0),
  selector: z.string().optional(),
});

export const page_clickSchema = z.object({
  ref: z.string().regex(/^@e\d+$/).optional(),
  selector: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  button: z.enum(['left', 'right', 'middle']).optional().default('left'),
}).refine(
  (d) =>
    d.ref !== undefined ||
    d.selector !== undefined ||
    (d.x !== undefined && d.y !== undefined),
  { message: 'One of ref, selector, or x+y coordinates is required' },
);

export const page_typeSchema = z.object({
  selector: z.string().optional(),
  ref: z.string().regex(/^@e\d+$/).optional(),
  text: z.string(),
  clearBefore: z.boolean().optional(),
  submit: z.boolean().optional(),
}).refine(
  (d) => d.selector !== undefined || d.ref !== undefined,
  { message: 'One of selector or ref is required' },
);

export const page_pressSchema = z.object({
  key: z.string().min(1),
  selector: z.string().optional(),
  ref: z.string().regex(/^@e\d+$/).optional(),
});

export const page_evaluate_readonlySchema = z.object({
  expression: z.string().min(1),
  timeoutMs: z.number().int().positive().optional(),
});

// ─── Network tools ───────────────────────────────────────────────────────────

export const network_list_requestsSchema = z.object({
  navigationId: z.string().optional(),
  urlIncludes: z.string().optional(),
  method: z.string().optional(),
  statusMin: z.number().int().optional(),
  statusMax: z.number().int().optional(),
  resourceType: z.string().optional(),
  failedOnly: z.boolean().optional(),
  limit: z.number().int().positive().optional(),
});

export const network_get_requestSchema = z.object({
  requestId: z.string().min(1),
});

export const network_get_response_bodySchema = z.object({
  requestId: z.string().min(1),
  maxBytes: z.number().int().positive().optional(),
});

// ─── Console tools ───────────────────────────────────────────────────────────

export const console_list_messagesSchema = z.object({
  navigationId: z.string().optional(),
  level: z.enum(['verbose', 'info', 'warning', 'error']).optional(),
  textIncludes: z.string().optional(),
  limit: z.number().int().positive().optional(),
});

// ─── Storage tools ───────────────────────────────────────────────────────────

export const storage_get_cookiesSchema = z.object({
  url: z.string().optional(),
  revealValues: z.boolean().optional(),
});

export const storage_get_local_storageSchema = z.object({
  url: z.string().optional(),
});

export const storage_get_session_storageSchema = z.object({
  url: z.string().optional(),
});

// ─── Dialog tools ────────────────────────────────────────────────────────────

export const dialog_statusSchema = z.object({});

export const dialog_acceptSchema = z.object({
  id: z.string().min(1),
  value: z.string().optional(),
});

export const dialog_dismissSchema = z.object({
  id: z.string().min(1),
});

// ─── Diagnostic tools ────────────────────────────────────────────────────────

export const diagnostics_summarize_current_pageSchema = z.object({
  includeScreenshot: z.boolean().optional(),
  maxNetworkErrors: z.number().int().positive().optional(),
  maxConsoleErrors: z.number().int().positive().optional(),
});

export const diagnostics_doctorSchema = z.object({});
