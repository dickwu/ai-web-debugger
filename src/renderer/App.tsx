/**
 * App — root layout component.
 *
 * Layout (spec §9.1):
 *   ┌─────────────────────────────────────────────────────┐
 *   │ Toolbar (AddressBar + BrowserStatus)                │  48px
 *   ├──────────────────────────┬──────────────────────────┤
 *   │ target-view-slot         │ Debug Panel (right)      │
 *   │ (transparent — target    │ Tabs: Network / Console  │
 *   │  WebContentsView shows   │  / Snapshot / Agent      │
 *   │  through via Electron)   │  / Settings              │
 *   └──────────────────────────┴──────────────────────────┘
 *
 * Top-level subscriptions feed the store so panels accumulate events even
 * when their tab is hidden.
 */

import { useState, useEffect, useCallback } from 'react';
import type { BrowserState } from '@shared/types.js';
import type { ApprovalRequest } from '@shared/events.js';
import { AddressBar } from './components/AddressBar.js';
import { BrowserStatus } from './components/BrowserStatus.js';
import { NetworkPanel } from './components/NetworkPanel.js';
import { ConsolePanel } from './components/ConsolePanel.js';
import { SnapshotPanel } from './components/SnapshotPanel.js';
import { AgentPanel } from './components/AgentPanel.js';
import { SettingsPanel } from './components/SettingsPanel.js';
import { StatusBar } from './components/StatusBar.js';
import { subscribeEvidenceNavigate, type EvidenceNavigatePayload } from './hooks/useEventBus.js';

const DEFAULT_STATE: BrowserState = {
  url: '',
  title: '',
  canGoBack: false,
  canGoForward: false,
  isLoading: false,
};

type PanelId = 'network' | 'console' | 'snapshot' | 'agent' | 'settings';

const PANELS: Array<{ id: PanelId; label: string; icon: string }> = [
  { id: 'network',  label: 'Network',  icon: '⇄' },
  { id: 'console',  label: 'Console',  icon: '>' },
  { id: 'snapshot', label: 'Snapshot', icon: '⊡' },
  { id: 'agent',    label: 'Agent',    icon: '✦' },
  { id: 'settings', label: 'Settings', icon: '⚙' },
];

interface CrossPanelSelection {
  networkRequestId?: string;
  consoleMessageId?: string;
  snapshotElementRef?: string;
}

export function App(): React.JSX.Element {
  const [browserState, setBrowserState] = useState<BrowserState>(DEFAULT_STATE);
  const [activePanel, setActivePanel] = useState<PanelId>('network');
  const [selection, setSelection] = useState<CrossPanelSelection>({});
  // Keep pendingApproval at app level so it persists across tab switches
  const [_pendingApproval, setPendingApproval] = useState<ApprovalRequest | null>(null);

  // Subscribe to browser state push events from the main process.
  useEffect(() => {
    const unsubscribe = window.debuggerApp.browser.onState((state) => {
      setBrowserState(state);
    });
    return unsubscribe;
  }, []);

  // Subscribe to approval requests at app level for persistence across tab switches
  useEffect(() => {
    const unsub = window.debuggerApp.tools.onApprovalRequest((req) => {
      setPendingApproval(req);
      // Switch to agent tab so user sees the modal
      setActivePanel('agent');
    });
    return unsub;
  }, []);

  // Listen for cross-panel evidence navigation
  useEffect(() => {
    const unsub = subscribeEvidenceNavigate((payload: EvidenceNavigatePayload) => {
      if (payload.type === 'network') {
        setSelection((s) => ({ ...s, networkRequestId: payload.id }));
        setActivePanel('network');
      } else if (payload.type === 'console') {
        setSelection((s) => ({ ...s, consoleMessageId: payload.id }));
        setActivePanel('console');
      } else if (payload.type === 'snapshot') {
        setSelection((s) => ({ ...s, snapshotElementRef: payload.id }));
        setActivePanel('snapshot');
      }
    });
    return unsub;
  }, []);

  const handleTabClick = useCallback((id: PanelId): void => {
    setActivePanel(id);
  }, []);

  return (
    <div className="app-layout">
      {/* ── Toolbar ─────────────────────────────────────────────────────────── */}
      <header className="app-toolbar">
        <AddressBar state={browserState} />
      </header>

      {/* ── Content area ─────────────────────────────────────────────────────── */}
      <div className="app-content">
        {/* Left: transparent slot — target WebContentsView renders here via Electron */}
        <div
          className="target-view-slot"
          aria-hidden="true"
          data-testid="target-view-slot"
        />

        {/* Right: debug panel */}
        <aside className="debug-panel" aria-label="Debug panel">
          {/* Status strip */}
          <BrowserStatus state={browserState} />

          {/* Panel tabs */}
          <nav className="panel-tabs" role="tablist" aria-label="Debug tabs">
            {PANELS.map((panel) => (
              <button
                key={panel.id}
                role="tab"
                aria-selected={activePanel === panel.id}
                aria-controls={`panel-${panel.id}`}
                className={`panel-tab${activePanel === panel.id ? ' active' : ''}`}
                onClick={() => { handleTabClick(panel.id); }}
              >
                <span className="panel-tab__icon" aria-hidden="true">{panel.icon}</span>
                <span className="panel-tab__label">{panel.label}</span>
              </button>
            ))}
          </nav>

          {/* Panel content — all panels mounted, only active one visible.
              Subscriptions in each panel run while mounted regardless of
              visibility so events accumulate even when tab is hidden. */}
          <div className="panel-content" style={{ padding: 0 }}>
            <div role="tabpanel" id="panel-network" aria-label="Network panel" hidden={activePanel !== 'network'} className="panel-viewport">
              <NetworkPanel selectedId={selection.networkRequestId} />
            </div>
            <div role="tabpanel" id="panel-console" aria-label="Console panel" hidden={activePanel !== 'console'} className="panel-viewport">
              <ConsolePanel selectedId={selection.consoleMessageId} />
            </div>
            <div role="tabpanel" id="panel-snapshot" aria-label="Snapshot panel" hidden={activePanel !== 'snapshot'} className="panel-viewport">
              <SnapshotPanel selectedRef={selection.snapshotElementRef} />
            </div>
            <div role="tabpanel" id="panel-agent" aria-label="Agent panel" hidden={activePanel !== 'agent'} className="panel-viewport">
              <AgentPanel />
            </div>
            <div role="tabpanel" id="panel-settings" aria-label="Settings panel" hidden={activePanel !== 'settings'} className="panel-viewport">
              <SettingsPanel />
            </div>
          </div>
        </aside>
      </div>

      {/* ── Status bar (fixed bottom) ─────────────────────────────────────── */}
      <StatusBar />
    </div>
  );
}
