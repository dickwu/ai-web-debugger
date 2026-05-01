/**
 * useDebuggerApi — typed React hooks over window.debuggerApp.
 * Each hook manages its own subscription lifecycle.
 */

import { useState, useEffect, useCallback } from 'react';
import type { NetworkRequestRecord, ConsoleMessageRecord, PageSnapshot, ActivityEvent, BrowserState, UpdateState } from '@shared/types.js';
import type { ToolSummary, NetworkListRequest, ConsoleListRequest, AgentEventPush } from '@shared/events.js';

// ─── Browser state ────────────────────────────────────────────────────────────

const DEFAULT_BROWSER: BrowserState = {
  url: '',
  title: '',
  canGoBack: false,
  canGoForward: false,
  isLoading: false,
};

export function useBrowserState(): BrowserState {
  const [state, setState] = useState<BrowserState>(DEFAULT_BROWSER);
  useEffect(() => {
    const unsub = window.debuggerApp.browser.onState((s) => {
      setState(s);
    });
    return unsub;
  }, []);
  return state;
}

// ─── Network requests ─────────────────────────────────────────────────────────

export function useNetworkRequests(filter: NetworkListRequest = {}): {
  requests: NetworkRequestRecord[];
  refresh: () => void;
} {
  const [requests, setRequests] = useState<NetworkRequestRecord[]>([]);

  const refresh = useCallback((): void => {
    window.debuggerApp.network
      .list(filter)
      .then((res) => {
        if (res.ok) setRequests(res.value.requests);
      })
      .catch(() => { /* ignore */ });
  }, []); // eslint-disable-line -- filter is stable at mount

  useEffect(() => {
    refresh();
    const unsub = window.debuggerApp.network.onEvent((record) => {
      setRequests((prev) => {
        const idx = prev.findIndex((r) => r.id === record.id);
        if (idx === -1) return [...prev, record];
        const next = [...prev];
        next[idx] = record;
        return next;
      });
    });
    return unsub;
  }, []); // eslint-disable-line -- subscribe once on mount

  return { requests, refresh };
}

// ─── Console messages ─────────────────────────────────────────────────────────

export function useConsoleMessages(filter: ConsoleListRequest = {}): {
  messages: ConsoleMessageRecord[];
  refresh: () => void;
} {
  const [messages, setMessages] = useState<ConsoleMessageRecord[]>([]);

  const refresh = useCallback((): void => {
    window.debuggerApp.console
      .list(filter)
      .then((res) => {
        if (res.ok) setMessages(res.value.messages);
      })
      .catch(() => { /* ignore */ });
  }, []); // eslint-disable-line -- filter is stable at mount

  useEffect(() => {
    refresh();
    const unsub = window.debuggerApp.console.onEvent((msg) => {
      const record = msg as ConsoleMessageRecord;
      setMessages((prev) => [...prev, record]);
    });
    return unsub;
  }, []); // eslint-disable-line -- subscribe once on mount

  return { messages, refresh };
}

// ─── Page snapshot ────────────────────────────────────────────────────────────

export function useSnapshot(): {
  snapshot: PageSnapshot | null;
  loading: boolean;
  takeSnapshot: () => void;
} {
  const [snapshot, setSnapshot] = useState<PageSnapshot | null>(null);
  const [loading, setLoading] = useState(false);

  const takeSnapshot = useCallback((): void => {
    setLoading(true);
    window.debuggerApp.page
      .snapshot({})
      .then((res) => {
        if (res.ok) setSnapshot(res.value);
      })
      .catch(() => { /* ignore */ })
      .finally(() => { setLoading(false); });
  }, []);

  useEffect(() => {
    const unsub = window.debuggerApp.page.onSnapshotEvent((snap) => {
      setSnapshot(snap as PageSnapshot);
    });
    return unsub;
  }, []);

  return { snapshot, loading, takeSnapshot };
}

// ─── Agent events ─────────────────────────────────────────────────────────────

export function useAgentEvents(): ActivityEvent[] {
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  useEffect(() => {
    const unsub = window.debuggerApp.agent.onEvent((ev: AgentEventPush) => {
      setEvents((prev) => [...prev, ev]);
    });
    return unsub;
  }, []);
  return events;
}

// ─── Tool list ────────────────────────────────────────────────────────────────

export function useToolList(): ToolSummary[] {
  const [tools, setTools] = useState<ToolSummary[]>([]);
  useEffect(() => {
    window.debuggerApp.tools
      .list()
      .then((res) => {
        if (res.ok) setTools(res.value.tools);
      })
      .catch(() => { /* ignore */ });
  }, []);
  return tools;
}

// ─── Update state ─────────────────────────────────────────────────────────────

export function useUpdateState(): UpdateState {
  const [state, setState] = useState<UpdateState>({ status: 'idle' });

  useEffect(() => {
    // Fetch current state on mount.
    window.debuggerApp.updates
      .get()
      .then((res) => {
        if (res.ok) setState(res.value);
      })
      .catch(() => { /* ignore */ });

    // Subscribe to push events.
    const unsub = window.debuggerApp.updates.onEvent((s) => {
      setState(s);
    });
    return unsub;
  }, []);

  return state;
}
