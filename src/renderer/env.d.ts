/**
 * Augment the global Window type so TypeScript knows about the
 * contextBridge-exposed API from uiPreload.ts.
 */

import type { DebuggerAppApi } from '../preload/uiPreload.js';

declare global {
  interface Window {
    debuggerApp: DebuggerAppApi;
  }
}
