/**
 * CDPSessionRouter — Phase 2 minimal child-session tracking.
 *
 * Enables Target.setAutoAttach so iframe sessions are recorded.
 * Phase 2 does NOT run separate recorders per child session — that is v0.2.
 *
 * Emits:
 *   'sessionAttached'  { sessionId, targetInfo }
 *   'sessionDetached'  { sessionId }
 */

import { EventEmitter } from 'node:events';
import type { CDPClient } from './CDPClient.js';
import type {
  TargetAttachedToTargetParams,
  TargetDetachedFromTargetParams,
} from './cdpTypes.js';
import { logger } from '../logging/logger.js';

export interface SessionAttachedEvent {
  sessionId: string;
  targetInfo: TargetAttachedToTargetParams['targetInfo'];
}

export interface SessionDetachedEvent {
  sessionId: string;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface CDPSessionRouter {
  on(event: 'sessionAttached', listener: (evt: SessionAttachedEvent) => void): this;
  on(event: 'sessionDetached', listener: (evt: SessionDetachedEvent) => void): this;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class CDPSessionRouter extends EventEmitter {
  private readonly childSessions = new Map<string, TargetAttachedToTargetParams['targetInfo']>();

  constructor(private readonly cdp: CDPClient) {
    super();

    this.cdp.on('Target.attachedToTarget', (params: unknown) => {
      const p = params as TargetAttachedToTargetParams;
      if (!p?.sessionId) return;
      this.childSessions.set(p.sessionId, p.targetInfo);
      logger.info('cdp_session_attached', {
        sessionId: p.sessionId,
        targetType: p.targetInfo.type,
        url: p.targetInfo.url,
      });
      this.emit('sessionAttached', { sessionId: p.sessionId, targetInfo: p.targetInfo });
    });

    this.cdp.on('Target.detachedFromTarget', (params: unknown) => {
      const p = params as TargetDetachedFromTargetParams;
      if (!p?.sessionId) return;
      this.childSessions.delete(p.sessionId);
      logger.info('cdp_session_detached', { sessionId: p.sessionId });
      this.emit('sessionDetached', { sessionId: p.sessionId });
    });
  }

  async enable(): Promise<void> {
    await this.cdp.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
    logger.info('cdp_session_router_enabled', {});
  }

  getChildSessions(): ReadonlyMap<string, TargetAttachedToTargetParams['targetInfo']> {
    return this.childSessions;
  }
}
