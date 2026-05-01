/**
 * UpdateChecker — wraps `electron-updater` autoUpdater so the renderer can
 * surface check/download progress in the bottom status bar.
 *
 * Behavior:
 *  - In dev (`app.isPackaged === false`), reports `dev-mode` and skips wiring
 *    autoUpdater entirely. electron-updater requires a packaged build with a
 *    valid `latest*.yml` artifact on the configured publish provider.
 *  - In production, hooks every autoUpdater event and emits the unified
 *    `UpdateState` discriminated union via the `state` event.
 *  - Auto-check on start, then poll every `intervalMs` (default 6h).
 *  - Auto-downloads enabled by default. The renderer prompts the user
 *    before calling `installNow()` (which restarts the app).
 */

import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import { EventEmitter } from 'node:events';

import type { UpdateState } from '@shared/types.js';
import { logger as defaultLogger } from '@main/logging/logger.js';

type AppLogger = typeof defaultLogger;

const DEFAULT_AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

export class UpdateChecker extends EventEmitter {
  private state: UpdateState = { status: 'idle' };
  private autoCheckHandle: NodeJS.Timeout | null = null;
  private wired = false;

  constructor(private readonly logger: AppLogger) {
    super();
    if (!app.isPackaged) {
      this.state = { status: 'dev-mode' };
      return;
    }
    this.wireAutoUpdater();
  }

  /** Current state — consumed by IPC `updates:get`. */
  getState(): UpdateState {
    return this.state;
  }

  /**
   * Trigger an explicit check. In dev, returns the `dev-mode` state without
   * touching the network. In prod, awaits the autoUpdater promise so the
   * caller can show a deterministic "checking → available/not-available"
   * transition. Errors do not throw — they flow through `state: 'error'`.
   */
  async check(): Promise<UpdateState> {
    if (!app.isPackaged) return this.state;
    try {
      await autoUpdater.checkForUpdates();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.setState({ status: 'error', message });
    }
    return this.state;
  }

  /** Restart and install. Only valid when state is `downloaded`. */
  installNow(): void {
    if (!app.isPackaged) return;
    autoUpdater.quitAndInstall();
  }

  /**
   * Start a background check loop. Performs an immediate check, then repeats
   * every `intervalMs`. Safe to call multiple times — replaces any prior loop.
   */
  startAutoCheck(intervalMs: number = DEFAULT_AUTO_CHECK_INTERVAL_MS): void {
    this.stopAutoCheck();
    if (!app.isPackaged) return;
    void this.check();
    this.autoCheckHandle = setInterval(() => void this.check(), intervalMs);
  }

  stopAutoCheck(): void {
    if (this.autoCheckHandle) {
      clearInterval(this.autoCheckHandle);
      this.autoCheckHandle = null;
    }
  }

  private wireAutoUpdater(): void {
    if (this.wired) return;
    this.wired = true;

    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;

    // Bridge electron-updater logs into the app logger (with secret scrub).
    autoUpdater.logger = {
      info: (m: unknown) => this.logger.info('updater_info', { msg: String(m) }),
      warn: (m: unknown) => this.logger.warn('updater_warn', { msg: String(m) }),
      error: (m: unknown) => this.logger.error('updater_error', { msg: String(m) }),
      debug: () => undefined,
    } as unknown as typeof autoUpdater.logger;

    autoUpdater.on('checking-for-update', () => this.setState({ status: 'checking' }));
    autoUpdater.on('update-available', (info) =>
      this.setState({
        status: 'available',
        version: info.version,
        releaseName: typeof info.releaseName === 'string' ? info.releaseName : undefined,
        releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : undefined,
      })
    );
    autoUpdater.on('update-not-available', (info) =>
      this.setState({ status: 'not-available', version: info.version })
    );
    autoUpdater.on('download-progress', (p) =>
      this.setState({
        status: 'downloading',
        percent: Math.round(p.percent ?? 0),
        bytesPerSecond: Math.round(p.bytesPerSecond ?? 0),
        transferred: p.transferred ?? 0,
        total: p.total ?? 0,
      })
    );
    autoUpdater.on('update-downloaded', (info) =>
      this.setState({ status: 'downloaded', version: info.version })
    );
    autoUpdater.on('error', (err: Error) =>
      this.setState({ status: 'error', message: err.message ?? String(err) })
    );
  }

  private setState(state: UpdateState): void {
    this.state = state;
    this.emit('state', state);
  }
}
