/**
 * Project-wide constants.
 * Keep defaults here so both main and renderer can import them.
 */

// ─── Window geometry ──────────────────────────────────────────────────────────

export const DEFAULT_WINDOW_WIDTH = 1400;
export const DEFAULT_WINDOW_HEIGHT = 900;

/** Minimum width of the target web-page view (left side). */
export const TARGET_VIEW_MIN_WIDTH = 600;

/** Width of the right-hand debug panel. */
export const PANEL_WIDTH = 540;

/** Height of the toolbar / address-bar row (pixels).
 *  The toolbar is rendered by React inside the UI view; the target view
 *  begins BELOW this offset on the left side. */
export const TOOLBAR_HEIGHT = 48;

/** Height of the status bar at the bottom of the window (pixels).
 *  The target WebContentsView is shrunk by this amount so the status bar
 *  (rendered in the UI view) does not overlap the target page. */
export const STATUS_BAR_HEIGHT = 28;

// ─── App metadata ─────────────────────────────────────────────────────────────

export const APP_NAME = 'AI Web Debugger';

/** JSON schema version for persisted config / event files. */
export const SCHEMA_VERSION = '0.1.0';

// ─── Capture defaults (mirrors CaptureSettings) ───────────────────────────────

export const DEFAULT_MAX_TEXT_BODY_BYTES = 2_000_000;
export const DEFAULT_PRESERVE_LOG_ACROSS_NAVIGATIONS = true;
export const DEFAULT_CAPTURE_RESPONSE_BODIES = true;
export const DEFAULT_CAPTURE_REQUEST_POST_DATA = true;
export const DEFAULT_REDACT_SECRETS = true;
export const DEFAULT_ALLOW_PRIVATE_NETWORK_TARGETS = false;

// ─── Store caps ───────────────────────────────────────────────────────────────

export const MAX_NETWORK_RECORDS = 5_000;
export const MAX_CONSOLE_RECORDS = 5_000;
export const MAX_BODY_BYTES_SESSION = 100 * 1024 * 1024; // 100 MB
export const MAX_SCREENSHOTS_PER_SESSION = 50;
export const MAX_INTERACTIVE_ELEMENTS = 300;

// ─── Agent defaults ───────────────────────────────────────────────────────────

export const AGENT_MAX_STEPS = 8;

// ─── Tool timeouts (ms) ───────────────────────────────────────────────────────

export const TIMEOUT_READ_TOOL_MS = 3_000;
export const TIMEOUT_PAGE_ACTION_MS = 10_000;
export const TIMEOUT_NAVIGATION_MS = 30_000;

// ─── Logging ─────────────────────────────────────────────────────────────────

export const LOG_FILE_NAME = 'main.jsonl';
export const LOG_ROTATE_BYTES = 10 * 1024 * 1024; // 10 MB

// ─── Network idle definition ─────────────────────────────────────────────────

/** In-flight request threshold for "network idle" determination. */
export const NETWORK_IDLE_THRESHOLD = 2;
/** Milliseconds the in-flight count must stay at/below threshold. */
export const NETWORK_IDLE_WINDOW_MS = 500;
