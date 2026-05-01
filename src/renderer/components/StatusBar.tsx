/**
 * StatusBar — slim 28px bar pinned to the bottom of the window.
 *
 * Left side: app name + current version.
 * Right side: update status pill + manual check button.
 *
 * The bar is rendered inside the full-window UI view; its `position: fixed`
 * keeps it at the bottom edge. WindowLayout shrinks the target WebContentsView
 * by STATUS_BAR_HEIGHT so this bar never overlaps it.
 */

import { useState, useEffect } from 'react';
import type { UpdateState } from '@shared/types.js';
import { useUpdateState } from '../hooks/useDebuggerApi.js';

// ─── Version helper ───────────────────────────────────────────────────────────

function useAppVersion(): string {
  const [version, setVersion] = useState<string>('...');
  useEffect(() => {
    window.debuggerApp.app
      .getVersion()
      .then((res) => {
        if (res.ok) setVersion(res.value);
      })
      .catch(() => { /* ignore */ });
  }, []);
  return version;
}

// ─── Update pill ──────────────────────────────────────────────────────────────

interface UpdatePillProps {
  state: UpdateState;
  onCheck: () => void;
  onInstall: () => void;
  checking: boolean;
}

function UpdatePill({ state, onCheck, onInstall, checking }: UpdatePillProps): React.JSX.Element {
  switch (state.status) {
    case 'dev-mode':
      return (
        <span className="status-bar__pill status-bar__pill--muted">
          Dev mode · updater disabled
        </span>
      );

    case 'idle':
      return (
        <>
          <button
            className="status-bar__btn"
            onClick={onCheck}
            disabled={checking}
            title="Check for updates"
          >
            {checking ? 'Checking…' : 'Check for updates'}
          </button>
        </>
      );

    case 'checking':
      return (
        <span className="status-bar__pill status-bar__pill--muted">
          <span className="status-bar__spinner" aria-hidden="true" /> Checking…
        </span>
      );

    case 'not-available':
      return (
        <span className="status-bar__pill status-bar__pill--success" title={`Current: v${state.version}`}>
          Up to date
        </span>
      );

    case 'available':
      return (
        <span className="status-bar__pill status-bar__pill--warning">
          Update available: v{state.version}
        </span>
      );

    case 'downloading':
      return (
        <span className="status-bar__pill status-bar__pill--muted">
          Downloading… {state.percent}%
        </span>
      );

    case 'downloaded':
      return (
        <>
          <span className="status-bar__pill status-bar__pill--success">
            Update v{state.version} ready
          </span>
          <button
            className="status-bar__btn status-bar__btn--accent"
            onClick={onInstall}
            title="Restart and install update"
          >
            Restart now
          </button>
        </>
      );

    case 'error':
      return (
        <>
          <span
            className="status-bar__pill status-bar__pill--error"
            title={state.message}
          >
            Update error
          </span>
          <button
            className="status-bar__btn"
            onClick={onCheck}
            disabled={checking}
            title={state.message}
          >
            Retry
          </button>
        </>
      );

    default:
      return <></>;
  }
}

// ─── StatusBar ────────────────────────────────────────────────────────────────

export function StatusBar(): React.JSX.Element {
  const updateState = useUpdateState();
  const version = useAppVersion();
  const [checking, setChecking] = useState(false);

  const handleCheck = (): void => {
    setChecking(true);
    window.debuggerApp.updates
      .check()
      .catch(() => { /* ignore — state push will reflect error */ })
      .finally(() => { setChecking(false); });
  };

  const handleInstall = (): void => {
    void window.debuggerApp.updates.install();
  };

  return (
    <footer className="status-bar" role="status" aria-label="Application status">
      <span className="status-bar__left">
        AI Web Debugger
        <span className="status-bar__version">v{version}</span>
      </span>
      <span className="status-bar__right">
        <UpdatePill
          state={updateState}
          onCheck={handleCheck}
          onInstall={handleInstall}
          checking={checking}
        />
        {/* Manual check button always visible when not in dev-mode or already checking */}
        {updateState.status !== 'dev-mode' &&
          updateState.status !== 'idle' &&
          updateState.status !== 'checking' && (
          <button
            className="status-bar__btn status-bar__btn--subtle"
            onClick={handleCheck}
            disabled={checking}
            title="Check for updates now"
            aria-label="Check for updates"
          >
            ↻
          </button>
        )}
      </span>
    </footer>
  );
}
