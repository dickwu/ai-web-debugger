# AI Web Debugger — MVP Implementation Plan

**Source spec:** `/Users/gwddeveloper/Downloads/ai_web_debugger_dev_doc (1).md` (v0.2 MVP, 2527 lines)
**Workspace:** `/Users/gwddeveloper/opensource/WebDebugger/`
**Plan version:** 1.0  •  **Mode:** direct  •  **Created:** 2026-04-30

---

## 1. Requirements Summary

Build a desktop "observable browser" — an Electron + TypeScript app that loads arbitrary web pages and continuously captures debug context (navigation, DOM/AX tree, screenshots, console, exceptions, network, cookies/storage, perf/security signals) so a user or LLM can inspect them through a structured tool layer.

Core constraints (non-negotiable per spec §1, §10, §17):

- **Electron `WebContentsView`** (not deprecated `BrowserView`) hosts the target page.
- **Target page sandbox:** `nodeIntegration:false`, `contextIsolation:true`, `sandbox:true`, `webSecurity:true`, `allowRunningInsecureContent:false`, no preload.
- **All CDP / network / fs / LLM provider calls live in main process.** Renderer talks via whitelisted IPC.
- **LLM only via `ToolRegistry`** with Zod schemas, risk tags, ApprovalPolicy, ContentBoundaryWrapper, Redactor.
- **TypeScript strict mode.** Read-only by default; mutating actions (click/type/code-execution) gated by ActionPolicy.
- **Phase 1–3 first**, Phase 4 only after MockLLMProvider works, Phase 5 last.
- **Doc §18 enhancements** (refs, snapshot text format, semantic find, wait_for, batch, annotated screenshot, ActionPolicy categories, ContentBoundary, DialogManager, ConfigManager, doctor) are MVP, not v0.2.

Toolchain note: spec recommends pnpm; system has `npm 11.12.1`, `bun 1.3.13`, no pnpm/yarn. Plan defaults to **npm** to avoid an extra install step; switch only if performance becomes an issue (electron-vite is npm-tested).

---

## 2. Acceptance Criteria

All criteria are testable. Sources cite spec line ranges.

### Phase 1 — Skeleton & Secure Window  (spec §11.Phase1, §10.1, §10.2)

- AC1.1 `npm run dev` starts the app without errors.
- AC1.2 Address bar input `https://example.com` loads in target view.
- AC1.3 In target page DevTools console, `typeof require === 'undefined'` and `process` is undefined.
- AC1.4 `session.setPermissionRequestHandler` and `setPermissionCheckHandler` return `false` for camera/mic/geolocation/clipboard/notifications/midi/serial/usb/hid (verified via fixture page that requests them).
- AC1.5 Window resize keeps target view + UI panels correctly bounded (no overlap, no white gaps).
- AC1.6 App quit detaches debugger and flushes JSONL store (no orphan handles in `lsof`).

### Phase 2 — CDP & Capture  (spec §6, §11.Phase2)

- AC2.1 Loading the test fixture (§12) yields ≥ 1 HTML, ≥ 1 CSS, ≥ 1 JS, ≥ 1 API request in the Network panel.
- AC2.2 `/api/fail` shows status `500` and its JSON body preview is captured (text MIME, < 2 MB).
- AC2.3 `console.log/info/warn/error` from fixture are visible in Console panel with level filter working.
- AC2.4 Uncaught exception from `error.js` is captured with stack trace.
- AC2.5 `Network.requestWillBeSentExtraInfo` and `responseReceivedExtraInfo` arriving out-of-order still merge into the same record (verified by mock test).
- AC2.6 Body capture truncates at `maxTextBodyBytes` and emits `truncated:true` + `head`/`tail` + `sha256`.
- AC2.7 Binary mime types (`image/png`, `application/octet-stream`) get `omittedReason:'binary'` (no body stored).
- AC2.8 Multiple navigations preserve logs and tag each record with the correct `navigationId`.

### Phase 3 — Tool Layer  (spec §7, §11.Phase3, §18)

- AC3.1 Every MVP tool (list in §18.14) is registered with name, Zod schema, risk, requiresApproval, category.
- AC3.2 `page.snapshot` returns both JSON and compact text format with `@e1`…`@eN` refs (≤ 4000 chars covers fixture main interactives, spec §18.15).
- AC3.3 `page.find` resolves by `role`, `text`, `label`, `placeholder`, `alt`, `title`, `testid`, `selector` — verified with fixture's submit button by all paths.
- AC3.4 `page.click` accepts `ref`, `selector`, or `(x,y)`; ref-based click on fixture works; reusing a stale `@eN` after navigation returns `stale_ref` error with rebuild hint.
- AC3.5 `page.wait_for` succeeds for `text`, `url` glob, `load: networkidle`, `function` (read-only); fixed-sleep is never required by any other tool.
- AC3.6 `page.screenshot { annotate:true }` returns `refLegend` whose entries match the latest snapshot's `@eN` set (visual numbering correct on inspection).
- AC3.7 `browser.batch` runs `[open_url, wait_for, snapshot]` on fixture; same batch with `network.route` is rejected by ActionPolicy (`deny` or `confirm` per default policy).
- AC3.8 `page.evaluate_readonly` rejects expressions containing the banned-keyword set defined in spec §7.2 (fetch, XMLHttpRequest, localStorage write, document.cookie write, click/submit invocations, location assign, dynamic-code constructors).
- AC3.9 `network.list_requests` filter combos (`navigationId + statusMin/Max + failedOnly`) return correct subsets on fixture.
- AC3.10 `diagnostics.summarize_current_page` produces deterministic JSON with `evidence[]` referencing real `network:req_*`, `console:msg_*`, `dom:*`, `screenshot:*` IDs.
- AC3.11 `diagnostics.doctor` returns JSON with all checks listed in §18.12 (Electron version, CDP attach, permissions default-deny, `typeof require`, body capture, UrlPolicy, DomainAllowlist, config validity, LLM env presence without leaking key, state-dir perms, fixture reachable).
- AC3.12 ContentBoundaryWrapper wraps every tool output that contains page-derived text with `_boundary.{nonce, origin, sourceType, capturedAt, trust:'untrusted_page_content'}`; nonce changes per agent run.

### Phase 4 — Agent Runner  (spec §8, §11.Phase4)

- AC4.1 `MockLLMProvider` runs a fixed script: `page.snapshot → console.list_messages → network.list_requests → diagnostics.summarize_current_page` and the Agent panel renders all 4 steps with timing + result preview.
- AC4.2 PromptInjectionGuard wraps all page-derived strings entering the LLM in the boundary block.
- AC4.3 Agent loop honors `maxSteps` (default 8) and reports a graceful "max steps reached" final message.
- AC4.4 Per-tool ApprovalPolicy is enforced: `confirm` category (`click`, `fill`, `interact`) blocks until UI approval; `deny` category (code-execution, network mutation, state mutation) is rejected with reason.
- AC4.5 At least one real provider adapter (Anthropic Messages API or OpenAI Responses API; pick one) is wired behind the same `LLMProvider` interface and gated by env (no API call when env missing).

### Phase 5 — Quality & Packaging  (spec §11.Phase5)

- AC5.1 `npm test` (vitest) passes; coverage on `Redactor`, `UrlPolicy`, `DomainAllowlist`, `ToolRegistry` schemas, `RefStore` invalidation, `Boundary nonce` ≥ 80%.
- AC5.2 `npm run typecheck` (`tsc --noEmit`) clean across main/preload/renderer/shared.
- AC5.3 `npm run lint` (eslint, project rules) clean.
- AC5.4 `npm run build` (electron-vite build) produces a runnable bundle (`electron .` on the build artifact loads the app).
- AC5.5 README documents: install, dev, fixture, security model, configured tools, env vars, where artifacts/logs land.

---

## 3. Implementation Steps

Steps are ordered for dependency correctness. Each step lists the files it creates or touches and the doc section that drives it.

### Step 0 — Toolchain bootstrap

- 0.1 Decide pkg manager: **npm** (already installed; lockfile-friendly with electron-vite).
- 0.2 `package.json`: scripts per spec §15 (`dev`, `build`, `test`, `lint`, `typecheck`).
- 0.3 Dependencies:
  - prod: `electron`, `react`, `react-dom`, `zod`
  - dev: `electron-vite`, `vite`, `@vitejs/plugin-react`, `typescript`, `vitest`, `@types/node`, `@types/react`, `@types/react-dom`, `eslint`, `@typescript-eslint/parser`, `@typescript-eslint/eslint-plugin`, `electron-builder` (Phase 5 only).
- 0.4 `tsconfig.json` strict, `target: ES2022`, paths for `@main/*`, `@renderer/*`, `@shared/*`.
- 0.5 `electron.vite.config.ts` (main, preload, renderer entries).
- 0.6 `.editorconfig`, `.gitignore` (`out/`, `dist/`, `node_modules/`, `.session-artifacts/`).

### Step 1 — Phase 1: Skeleton & Secure Window  (spec §11.Phase1, §3.1, §10.1–10.4)

Files (all under `src/`):

- `main/main.ts` — Electron app entry, lifecycle.
- `main/app/AppController.ts` — orchestrates window, IPC, capture, agent.
- `main/app/WindowLayout.ts` — `BaseWindow` + `WebContentsView` bounds math (UI view + target view side-by-side; recompute on resize).
- `main/app/IpcRouter.ts` — typed IPC channels (`browser:*`, `network:*`, `console:*`, `agent:*`, `tools:*`, `config:*`).
- `main/browser/BrowserManager.ts`, `main/browser/TargetPage.ts`, `main/browser/NavigationTracker.ts`, `main/browser/PermissionPolicy.ts`.
- `main/security/UrlPolicy.ts` — block `file:`, `javascript:`, `data:` (as main nav), `chrome:`, `devtools:`, `ftp:`, localhost/127.0.0.1/::1, RFC1918, link-local 169.254/16, cloud metadata 169.254.169.254 — unless setting overrides.
- `main/security/DomainAllowlist.ts` — main nav + subresource gate (subresource gate stubbed in Phase 1, fully wired in Phase 2).
- `preload/uiPreload.ts` — `contextBridge.exposeInMainWorld('debuggerApp', {...})`. Never expose raw `ipcRenderer`.
- `renderer/index.html`, `renderer/main.tsx`, `renderer/App.tsx`, `renderer/components/AddressBar.tsx`, `renderer/components/BrowserStatus.tsx`.
- `shared/types.ts`, `shared/events.ts`, `shared/constants.ts`.

Verify: AC1.1–1.6.

### Step 2 — Phase 2a: CDP client and event plumbing  (spec §6.3)

- `main/cdp/CDPClient.ts` (per spec §6.3 sample) + sessionId-aware multiplex.
- `main/cdp/CDPSessionRouter.ts` — `Target.setAutoAttach({autoAttach:true, waitForDebuggerOnStart:false, flatten:true})` (Phase 2 records iframe sessions; full multi-frame is v0.2, per §3.2).
- `main/cdp/cdpTypes.ts` — minimal typings used (avoid pulling full devtools-protocol types upfront).
- Hook into `BrowserManager`: on each new `WebContents`, attach + `enableMvpDomains()`. Re-attach on `did-navigate`, `crashed`, `render-process-gone`.

### Step 3 — Phase 2b: Recorders and store  (spec §6.4–6.8, §5)

- `shared/types.ts` add `NetworkRequestRecord`, `ConsoleMessageRecord`, `PageSnapshot`, `BodyPreview`, `NavigationRecord`, etc. (copy types from §5 verbatim where given).
- `main/capture/Redactor.ts` — header rules + JWT detector + JSON-key walker + URL-query masker + Cookie value mask. Pure function, fully unit-tested.
- `main/capture/NetworkRecorder.ts` — implements §6.4. Out-of-order ExtraInfo merge. Body capture only after `loadingFinished`. Body rules from spec §3.3.
- `main/capture/ConsoleRecorder.ts` — Runtime.consoleAPICalled + exceptionThrown, RemoteObject preview only.
- `main/capture/PageInspector.ts` — runs `PAGE_SNAPSHOT_SCRIPT` (§6.6) via `Runtime.evaluate { returnByValue:true, awaitPromise:true, timeout:3000 }`; `Page.captureScreenshot`. Read-only.
- `main/capture/StorageInspector.ts` — Cookies via Electron `session.cookies` + CDP fallback; localStorage/sessionStorage via Runtime.evaluate. Mask values per Redactor.
- `main/capture/ScreenshotService.ts` — saves PNG to `userData/sessions/<sessionId>/screenshots/`; returns id + path.
- `main/capture/CaptureStore.ts` — in-memory Map + JSONL append (per spec §6.8, SQLite is v0.2). Caps: 5000 net / 5000 console / 100 MB body / 50 screenshots (§14).
- `main/persistence/JsonlEventStore.ts`, `main/persistence/SessionStore.ts`.
- `renderer/components/NetworkPanel.tsx`, `ConsolePanel.tsx`, `SnapshotPanel.tsx` (read-only views).

Verify: AC2.1–2.8.

### Step 4 — Phase 3a: Refs, snapshot text format, locator resolver  (spec §18.2, §18.3)

- `main/refs/RefStore.ts` — `SnapshotRefMap` per `tabId`; assigns `@e1…@eN`; tracks `version`, `invalidatedAt`, `invalidationReason`.
- `main/refs/RefInvalidationTracker.ts` — listens for `did-navigate`, `did-navigate-in-page`, dialog open, large DOM mutation (CDP `DOM.documentUpdated`), explicit calls; flips active map → invalidated.
- `main/refs/SnapshotFormatter.ts` — produces compact text format (§18.2 sample). Defaults `interactiveOnly:true`, `maxDepth:5`, `maxRefs:300`, `maxTextCharsPerNode:120`.
- `main/refs/LocatorResolver.ts` — resolution priority: backendNodeId → frameId+selector → semantic re-find. Returns `stale_ref` if all fail.
- `main/refs/AnnotatedScreenshotService.ts` — overlay numbers `[1]`, `[2]`, …  on PNG. Recommend `pngjs` (pure JS, no native build) over `sharp` to avoid electron-builder rebuild surprises.
- `main/wait/WaitService.ts` + `NetworkIdleTracker.ts` — networkidle = ≤ 2 in-flight loaders for ≥ 500 ms (configurable §18.4).

### Step 5 — Phase 3b: ToolRegistry, schemas, security gates  (spec §7, §18.9)

- `main/tools/ToolRegistry.ts` — register/get/list. Validates input via Zod, runs ApprovalPolicy, runs handler, wraps page-derived output via ContentBoundaryWrapper.
- `main/tools/toolSchemas.ts` — all Zod schemas per §7.2 + §18.3/18.4/18.5/18.6.
- `main/security/ContentBoundaryWrapper.ts` — generates per-run nonce; wraps both JSON (`_boundary`) and text (`--- AI_WEB_DEBUGGER_PAGE_CONTENT … ---`) variants.
- `main/security/ActionPolicy.ts` — categories from §18.9 table; default policy: `allow [navigate, snapshot, get, wait, scroll]`, `confirm [click, fill, interact]`, `deny [code-exec, network, state, download, upload]`. `page.evaluate_readonly` is its own carve-out under `code-exec-readonly`.
- `main/security/ApprovalPolicy.ts` — UI-bridged confirm flow (resolves promise on user click).
- `main/security/SecretScanner.ts` — runs over Redactor output for double-check before LLM emission.
- `main/dialog/DialogManager.ts` — auto-accept `alert`, dismiss `beforeunload`, queue `confirm`/`prompt` and expose `dialog.{status,accept,dismiss}` tools (§18.10).
- Tool handlers (one file per group):
  - `BrowserTools.ts` — `open_blank`, `open_url`, `reload`, `back`, `forward`, `stop`, `wait_for_load_state`, `batch`.
  - `PageTools.ts` — `snapshot`, `screenshot`, `get_interactive_elements`, `get_by_ref`, `find`, `query_selector`, `wait_for`, `scroll`, `click`, `type`, `press`, `evaluate_readonly`.
  - `NetworkTools.ts` — `list_requests`, `get_request`, `get_response_body`.
  - `ConsoleTools.ts` — `list_messages`.
  - `StorageTools.ts` — `get_cookies`, `get_local_storage`, `get_session_storage`.
  - `DialogTools.ts` — three thin wrappers around `DialogManager`.
  - `DiagnosticTools.ts` — `summarize_current_page` (deterministic, per §13 rules) and `doctor` (per §18.12).
- `renderer/components/AgentPanel.tsx` — manual tool runner UI (Phase 3 acceptance), Activity feed, approval dialog.
- `renderer/components/SettingsPanel.tsx` — Capture settings, allowed domains, action policy, redact toggle.

Verify: AC3.1–3.12.

### Step 6 — Phase 4: AgentRunner + LLMProvider  (spec §8)

- `main/agent/LLMProvider.ts` — interface only.
- `main/agent/providers/MockLLMProvider.ts` — deterministic script for AC4.1.
- `main/agent/providers/AnthropicProvider.ts` — Anthropic Messages API (clean tool_use). Uses env `LLM_API_KEY`, `LLM_MODEL`. Reads key only in main; never logs it.
- `main/agent/PromptBuilder.ts` — system prompt per §8.4; injects tool catalog from `ToolRegistry.list()`.
- `main/agent/PromptInjectionGuard.ts` — final boundary wrap before send; verifies nonce uniqueness per run.
- `main/agent/AgentRunner.ts` — loop per §8.3, max 8 steps, surfaces `ActivityEvent`s (§18.11) over IPC.
- `shared/events.ts` add `ActivityEvent` type.

Verify: AC4.1–4.5.

### Step 7 — Config, logging, doctor  (spec §15, §18.12)

- `main/config/ConfigManager.ts` — layered loader (defaults < user < project < env < UI/CLI/tool args).
- `main/config/ai-web-debugger.schema.json` — JSON Schema for `AppConfig` (§18.12).
- `main/logging/logger.ts` — pino-light or roll-your-own JSONL; never writes secrets.

### Step 8 — Test fixture  (spec §12)

- `tests/fixtures/debug-site/server.ts` — node http server: `/`, `/api/ok`, `/api/fail` (500), `/api/slow` (2 s), `/api/cors` (CORS-fail), `/error.js` (throws).
- `tests/fixtures/debug-site/index.html`, `error.js`, `api.json`.
- `tests/integration/snapshot.test.ts` — drives an Electron instance against the fixture (spawn electron, attach via IPC).

### Step 9 — Phase 5: Tests, lint, build, docs

- Unit tests: `Redactor`, `UrlPolicy`, `DomainAllowlist`, `ToolRegistry`, `RefStore` invalidation, `ContentBoundaryWrapper`.
- Integration test: full fixture run script (boots fixture server, opens window, runs `MockLLMProvider`, asserts evidence IDs).
- ESLint config (`@typescript-eslint/recommended-type-checked`, no-floating-promises, no-misused-promises).
- `electron-builder` config: macOS `dmg` + `zip`, Windows `nsis`, Linux `AppImage`.
- `README.md` covering AC5.5.

---

## 4. Risks and Mitigations

| # | Risk | Trigger | Mitigation |
|---|------|---------|------------|
| R1 | `BrowserView` deprecation surprise | A copy-pasted snippet uses `BrowserView` | Add an ESLint rule banning `BrowserView` import; CI grep step. |
| R2 | Debugger detached when DevTools opened | User opens target-page DevTools | `CDPClient.on('detach')` re-attaches; UI shows yellow banner; tests cover detach→reattach round-trip. |
| R3 | `webRequest` listener stomp | Two modules call `webRequest.onBeforeRequest` | Single multiplexer wrapper in `BrowserManager`; no other module touches `session.webRequest`. |
| R4 | Response body unavailable for some requests | Cached, redirected, binary, large | `BodyPreview.omittedReason` enum forced; UI shows reason; tests cover each case. |
| R5 | ExtraInfo events arriving out-of-order | Race in CDP delivery | Recorder merges by `requestId` regardless of order; idempotent merge function with unit test. |
| R6 | Large-object console expansion blowing memory | `console.log(largeObject)` | RemoteObject preview only; no `getProperties` recursion in MVP; cap on serialized arg size (8 KB). |
| R7 | Stale ref usage | Click after navigation | RefInvalidationTracker on nav/dialog/SPA route + `LocatorResolver` returns `stale_ref` instead of guessing. |
| R8 | Prompt injection from page content | Malicious page | ContentBoundaryWrapper + system prompt rule + ActionPolicy denies code-exec/state by default. |
| R9 | Private network access | Agent opens `http://192.168.x` | UrlPolicy + DomainAllowlist subresource gate; `allowPrivateNetworkTargets` opt-in only. |
| R10 | Native module rebuild failures | `sharp`-style native dep on user machines | Use pure-JS `pngjs` for annotation; pin versions; add electron-rebuild fallback only if needed. |
| R11 | LLM API key leaks via logs | Provider error message logged with headers | Provider wraps fetch; redacts headers in error path; unit test asserts `Authorization` never appears in any log file. |
| R12 | OOPIF / cross-origin iframe under-coverage | Page uses cross-site embed | Phase 2 records frame skipped reasons; `Target.setAutoAttach` enabled but full multi-session is v0.2; documented warning in UI. |
| R13 | `Runtime.evaluate` snapshot script polluted by page monkey-patches | Page overrides `Element.prototype.getBoundingClientRect` | Snapshot script self-contained (cached references at top of IIFE), `globalThis.CSS?.escape` fallback. v0.2 considers isolated world. |
| R14 | macOS code signing for dist | `electron-builder` packaging step | Phase 5: ship unsigned `.app` for dev; document signing as v0.2 task. |
| R15 | npm vs pnpm mismatch | spec recommends pnpm | Use npm; document deviation in README; lockfile is npm's. |

---

## 5. Verification Steps

Run after each phase. All commands from repo root.

### After Step 1 (Phase 1)

```bash
npm install
npm run dev          # window opens, address bar works, target page sandboxed
# In target page DevTools console:
#   typeof require   → "undefined"
#   typeof process   → "undefined"
npm run typecheck
```

### After Step 3 (Phase 2)

```bash
node tests/fixtures/debug-site/server.ts &  # dev fixture
npm run dev
# Manually: open http://localhost:<fixturePort>/, observe Network/Console panels.
npm run test -- network-recorder console-recorder redactor
```

### After Step 5 (Phase 3)

```bash
npm run test -- tools refs snapshot-formatter locator-resolver wait-service action-policy boundary-wrapper
# Manual smoke: in Agent panel, run page.snapshot, page.find { by:'role', value:'button', name:'Submit' }, page.click { ref:'@e5' }
# Re-run page.click after navigation → expect stale_ref
npm run test -- diagnostics-doctor
# Confirm doctor output JSON includes all §18.12 fields and no API key.
```

### After Step 6 (Phase 4)

```bash
LLM_PROVIDER=mock npm run dev          # MockLLMProvider runs
LLM_PROVIDER=anthropic LLM_API_KEY=… LLM_MODEL=claude-haiku-4-5-20251001 npm run dev  # real run
# Agent panel must show evidence IDs (network:req_*, console:msg_*, dom:*)
```

### After Step 9 (Phase 5)

```bash
npm run lint
npm run typecheck
npm test
npm run build
# Launch packaged app:
open out/mac-arm64/AI\ Web\ Debugger.app   # or platform equivalent
```

---

## 6. File Inventory (target state)

Targets the directory tree from spec §4 plus §18 additions. ~70 files at MVP. Counts approximate:

- `src/main/` ~ 35 files (app/2, browser/4, cdp/3, capture/8, refs/5, wait/2, dialog/1, tools/8, agent/5, persistence/2, config/2, security/6, logging/1)
- `src/preload/` 1 file
- `src/renderer/` ~ 12 files (entry + 7 panels + util)
- `src/shared/` 3 files
- `tests/` ~ 15 files (fixture + unit + integration)
- root: `package.json`, `tsconfig.json`, `electron.vite.config.ts`, `eslint.config.js`, `vitest.config.ts`, `electron-builder.yml`, `README.md`

---

## 7. Out of Scope (deferred)

Per spec §2.2 and §18.14, these are not in MVP but module dirs are pre-created so v0.2 lands as additions:

- JS breakpoints, source-mapped step debugging.
- Performance trace flame graph, Lighthouse, Web Vitals.
- IndexedDB / Cache Storage.
- Multi-tab UI (tabId model is in place; UI affordance deferred).
- `storage.state_save/load`, `storage.set_cookies_from_curl`.
- `network.route` / `unroute` / HAR.
- Auth Vault.
- React DevTools hook, `vitals.collect`, `browser.push_state`.
- Auto-patch / lighthouse / profiler.
- Remote-CDP attach.
- Code signing & notarization.

---

## 8. Execution Sequencing Recommendation

This plan is executable two ways:

**A. Single-track via `/oh-my-claudecode:ralph`**
   – linear: Phase 1 → 2 → 3 → 4 → 5, with verification gates between phases.
   – best when you want one stream of changes you can review per-phase.

**B. Parallel via `/oh-my-claudecode:team`**
   – split the lanes after Step 1 lands:
     - Lane 1: Capture stack (Steps 2–3)
     - Lane 2: Refs + Snapshot + Wait + LocatorResolver (Step 4)
     - Lane 3: ToolRegistry + Security + Tools (Step 5; depends on Lane 1 + 2)
     - Lane 4: Agent (Step 6; depends on Lane 3)
     - Lane 5: Fixture + Tests (Step 8 in parallel with all)
   – best when wall-clock matters and you can review more diff per round.

Recommended: **A** for first pass — many shared types in `shared/types.ts` and IPC surfaces in `IpcRouter.ts` are easier to keep coherent linearly. Switch to B from Phase 3 onward if pace is too slow.

---

## 9. Notes for the Executor

- **Strictness over cleverness.** The doc is unusually specific (file paths, code samples, JSON Schemas). Copy them literally where given (§5 types, §6.3 CDPClient, §6.6 snapshot script, §18.2 ref data model, §18.4 wait input, §18.5 batch, §18.9 ActionPolicy).
- **No premature abstraction.** Tool handlers can be plain functions inside the per-group files; do not extract a `BaseTool` class until at least 4 handlers share clear behavior.
- **Boundary first.** Every tool that returns page data must call `ContentBoundaryWrapper.wrap()` exactly once at the registry layer — handlers stay boundary-unaware.
- **Tests follow code in the same commit.** `Redactor`, `UrlPolicy`, `RefStore`, `LocatorResolver`, `ToolRegistry` get their tests added together, not at the end of Phase 5.
- **No silent fallbacks for security.** If `Accessibility.enable` fails, log warning and continue — but never substitute DOM data into accessibility-tagged fields without flagging `source:'dom'`.
