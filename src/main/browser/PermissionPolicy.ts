/**
 * PermissionPolicy — default-deny for all browser permission requests.
 *
 * Spec §10.4:
 *   session.setPermissionRequestHandler → callback(false) for all.
 *   session.setPermissionCheckHandler  → return false for all.
 *
 * Every denial is logged so developers can audit which permissions pages request.
 */

import type { Session, WebContents } from 'electron';
import { logger } from '../logging/logger.js';

export class PermissionPolicy {
  /**
   * Attach both handlers to the given Electron session.
   * Called once from BrowserManager after the WebContentsView session is resolved.
   */
  static attach(session: Session): void {
    session.setPermissionRequestHandler(
      (webContents: WebContents, permission: string, callback: (granted: boolean) => void) => {
        logger.warn('permission_request_denied', {
          permission,
          url: webContents.getURL(),
        });
        callback(false);
      },
    );

    session.setPermissionCheckHandler(
      (_webContents: WebContents | null, permission: string, requestingOrigin: string) => {
        logger.warn('permission_check_denied', {
          permission,
          requestingOrigin,
        });
        return false;
      },
    );
  }
}
