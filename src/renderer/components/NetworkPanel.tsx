/**
 * NetworkPanel — spec §9.2
 * Live network request list + detail pane with tabs.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import type { NetworkRequestRecord, BodyPreview } from '@shared/types.js';
import type { NetworkListRequest } from '@shared/events.js';
import { JsonView } from './JsonView.js';

// ─── Types ────────────────────────────────────────────────────────────────────

type DetailTab = 'headers' | 'payload' | 'preview' | 'response' | 'timing' | 'initiator' | 'events';
type StatusRange = 'all' | '2xx' | '3xx' | '4xx' | '5xx';

interface Filters {
  search: string;
  method: string;
  statusRange: StatusRange;
  resourceType: string;
  failedOnly: boolean;
  navigationId: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function statusColor(status: number | undefined, failed: boolean | undefined): string {
  if (failed) return 'status--blocked';
  if (!status) return 'status--pending';
  if (status >= 200 && status < 300) return 'status--2xx';
  if (status >= 300 && status < 400) return 'status--3xx';
  if (status >= 400 && status < 500) return 'status--4xx';
  if (status >= 500) return 'status--5xx';
  return '';
}

function formatBytes(n: number | undefined): string {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDomain(url: string): string {
  try { return new URL(url).hostname; } catch { return url.slice(0, 30); }
}

function formatPath(url: string): string {
  try {
    const u = new URL(url);
    return (u.pathname + u.search).slice(0, 60) || '/';
  } catch { return url.slice(0, 60); }
}

function matchesStatusRange(status: number | undefined, range: StatusRange): boolean {
  if (range === 'all') return true;
  if (!status) return false;
  if (range === '2xx') return status >= 200 && status < 300;
  if (range === '3xx') return status >= 300 && status < 400;
  if (range === '4xx') return status >= 400 && status < 500;
  if (range === '5xx') return status >= 500;
  return true;
}

function applyFilters(records: NetworkRequestRecord[], f: Filters): NetworkRequestRecord[] {
  return records.filter((r) => {
    if (f.search && !r.url.toLowerCase().includes(f.search.toLowerCase())) return false;
    if (f.method && r.method !== f.method) return false;
    if (!matchesStatusRange(r.status, f.statusRange)) return false;
    if (f.resourceType && r.resourceType !== f.resourceType) return false;
    if (f.failedOnly && !r.failed) return false;
    if (f.navigationId && r.navigationId !== f.navigationId) return false;
    return true;
  });
}

// ─── Sub-components ───────────────────────────────────────────────────────────

interface HeadersTabProps {
  record: NetworkRequestRecord;
  showRedacted: boolean;
  onToggleRedacted: () => void;
}

const SENSITIVE_HEADERS = new Set(['authorization', 'cookie', 'set-cookie', 'x-api-key', 'x-auth-token']);

function HeadersTab({ record, showRedacted, onToggleRedacted }: HeadersTabProps): React.JSX.Element {
  const renderHeaders = (headers: Record<string, string> | undefined, label: string): React.JSX.Element => {
    if (!headers) return <p className="detail-empty">No {label}</p>;
    return (
      <div className="headers-group">
        <div className="headers-group__title">{label}</div>
        {Object.entries(headers).map(([k, v]) => {
          const isSensitive = SENSITIVE_HEADERS.has(k.toLowerCase());
          const displayVal = isSensitive && !showRedacted ? '••••••••' : v;
          return (
            <div key={k} className="header-row">
              <span className={`header-name${isSensitive ? ' header-name--sensitive' : ''}`}>{k}</span>
              <span className="header-value">{displayVal}</span>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="detail-tab-content">
      <div className="detail-actions">
        <button className="detail-btn" onClick={onToggleRedacted}>
          {showRedacted ? 'Mask sensitive' : 'Show redacted'}
        </button>
      </div>
      {renderHeaders(record.requestHeaders, 'Request Headers')}
      {renderHeaders(record.responseHeaders, 'Response Headers')}
    </div>
  );
}

interface BodyPreviewTabProps {
  preview: BodyPreview | undefined;
  label: string;
}

function BodyPreviewTab({ preview, label }: BodyPreviewTabProps): React.JSX.Element {
  if (!preview) return <p className="detail-empty">No {label}</p>;
  if (!preview.available) {
    return (
      <p className="detail-empty">
        {preview.omittedReason ? `Omitted: ${preview.omittedReason}` : 'Not available'}
        {preview.cdpError ? ` — ${preview.cdpError}` : ''}
      </p>
    );
  }
  return (
    <div className="body-preview">
      {preview.sha256 && <div className="body-preview__meta">sha256: {preview.sha256}</div>}
      {preview.sizeBytes != null && <div className="body-preview__meta">size: {formatBytes(preview.sizeBytes)}</div>}
      {preview.truncated && (
        <div className="body-preview__truncated">
          Truncated — showing head + tail
          {preview.head && <pre className="body-preview__text">{preview.head}</pre>}
          {preview.tail && <><div className="body-preview__ellipsis">… [omitted] …</div><pre className="body-preview__text">{preview.tail}</pre></>}
        </div>
      )}
      {!preview.truncated && preview.text && <pre className="body-preview__text">{preview.text}</pre>}
    </div>
  );
}

interface ResponseTabProps {
  record: NetworkRequestRecord;
  requestId: string;
}

type BodyState = { status: 'idle' } | { status: 'loading' } | { status: 'done'; preview: BodyPreview } | { status: 'error'; msg: string };

function ResponseTab({ record, requestId }: ResponseTabProps): React.JSX.Element {
  const [bodyState, setBodyState] = useState<BodyState>({ status: 'idle' });
  const loadedRef = useRef(false);

  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    if (record.responseBody) {
      setBodyState({ status: 'done', preview: record.responseBody });
      return;
    }
    setBodyState({ status: 'loading' });
    window.debuggerApp.network
      .getBody({ requestId })
      .then((res) => {
        if (res.ok) setBodyState({ status: 'done', preview: res.value });
        else setBodyState({ status: 'error', msg: res.error });
      })
      .catch((e: unknown) => { setBodyState({ status: 'error', msg: String(e) }); });
  }, [requestId, record.responseBody]);

  if (bodyState.status === 'idle' || bodyState.status === 'loading') {
    return <p className="detail-empty">Loading…</p>;
  }
  if (bodyState.status === 'error') {
    return <p className="detail-empty detail-empty--error">Error: {bodyState.msg}</p>;
  }
  return <BodyPreviewTab preview={bodyState.preview} label="response body" />;
}

interface TimingTabProps {
  record: NetworkRequestRecord;
}

function TimingTab({ record }: TimingTabProps): React.JSX.Element {
  return (
    <div className="detail-tab-content">
      <div className="timing-row"><span>Started</span><span>{record.startedAt}</span></div>
      {record.finishedAt != null && <div className="timing-row"><span>Finished</span><span>{record.finishedAt}</span></div>}
      {record.durationMs != null && <div className="timing-row"><span>Duration</span><span>{record.durationMs} ms</span></div>}
      {record.timing != null && <JsonView value={record.timing} maxDepth={2} label="CDP timing" />}
    </div>
  );
}

interface DetailPaneProps {
  record: NetworkRequestRecord;
  onClose: () => void;
}

function DetailPane({ record, onClose }: DetailPaneProps): React.JSX.Element {
  const [tab, setTab] = useState<DetailTab>('headers');
  const [showRedacted, setShowRedacted] = useState(false);

  const TABS: Array<{ id: DetailTab; label: string }> = [
    { id: 'headers', label: 'Headers' },
    { id: 'payload', label: 'Payload' },
    { id: 'preview', label: 'Preview' },
    { id: 'response', label: 'Response' },
    { id: 'timing', label: 'Timing' },
    { id: 'initiator', label: 'Initiator' },
    { id: 'events', label: 'Raw Events' },
  ];

  return (
    <div className="detail-pane">
      <div className="detail-pane__header">
        <span className="detail-pane__title" title={record.url}>{formatPath(record.url)}</span>
        <button className="detail-close" onClick={onClose} aria-label="Close detail">✕</button>
      </div>
      <nav className="detail-tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={`detail-tab${tab === t.id ? ' active' : ''}`}
            onClick={() => { setTab(t.id); }}
          >
            {t.label}
          </button>
        ))}
      </nav>
      <div className="detail-pane__body" role="tabpanel">
        {tab === 'headers' && (
          <HeadersTab
            record={record}
            showRedacted={showRedacted}
            onToggleRedacted={() => { setShowRedacted((v) => !v); }}
          />
        )}
        {tab === 'payload' && <BodyPreviewTab preview={record.requestPostData} label="request payload" />}
        {tab === 'preview' && <BodyPreviewTab preview={record.responseBody} label="response preview" />}
        {tab === 'response' && <ResponseTab record={record} requestId={record.id} />}
        {tab === 'timing' && <TimingTab record={record} />}
        {tab === 'initiator' && (
          <div className="detail-tab-content">
            <JsonView value={record.initiator} maxDepth={3} label="initiator" />
          </div>
        )}
        {tab === 'events' && (
          <div className="detail-tab-content">
            <JsonView value={record.rawEvents} maxDepth={2} label="rawEvents" />
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

interface NetworkPanelProps {
  /** External selection override (from cross-panel navigation). */
  selectedId?: string;
}

export function NetworkPanel({ selectedId }: NetworkPanelProps): React.JSX.Element {
  const [requests, setRequests] = useState<NetworkRequestRecord[]>([]);
  const [selected, setSelected] = useState<NetworkRequestRecord | null>(null);
  const [filters, setFilters] = useState<Filters>({
    search: '',
    method: '',
    statusRange: 'all',
    resourceType: '',
    failedOnly: false,
    navigationId: '',
  });

  // Seed from initial list
  useEffect(() => {
    const req: NetworkListRequest = {};
    window.debuggerApp.network.list(req).then((res) => {
      if (res.ok) setRequests(res.value.requests);
    }).catch(() => { /* ignore */ });
  }, []);

  // Live updates
  useEffect(() => {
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
  }, []);

  // External selection
  useEffect(() => {
    if (selectedId) {
      const found = requests.find((r) => r.id === selectedId);
      if (found) setSelected(found);
    }
  }, [selectedId, requests]);

  const filtered = applyFilters(requests, filters);

  const uniqueMethods = Array.from(new Set(requests.map((r) => r.method)));
  const uniqueTypes = Array.from(new Set(requests.map((r) => r.resourceType).filter(Boolean))) as string[];
  const uniqueNavIds = Array.from(new Set(requests.map((r) => r.navigationId).filter(Boolean))) as string[];

  const handleClear = useCallback((): void => {
    setRequests([]);
    setSelected(null);
  }, []);

  return (
    <div className="network-panel">
      {/* Filter bar */}
      <div className="filter-bar">
        <input
          className="filter-input"
          placeholder="Filter URL…"
          value={filters.search}
          onChange={(e) => { setFilters((f) => ({ ...f, search: e.target.value })); }}
          aria-label="Filter by URL"
        />
        <select
          className="filter-select"
          value={filters.method}
          onChange={(e) => { setFilters((f) => ({ ...f, method: e.target.value })); }}
          aria-label="Filter by method"
        >
          <option value="">All Methods</option>
          {uniqueMethods.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
        <select
          className="filter-select"
          value={filters.statusRange}
          onChange={(e) => { setFilters((f) => ({ ...f, statusRange: e.target.value as StatusRange })); }}
          aria-label="Filter by status range"
        >
          <option value="all">All Status</option>
          <option value="2xx">2xx</option>
          <option value="3xx">3xx</option>
          <option value="4xx">4xx</option>
          <option value="5xx">5xx</option>
        </select>
        <select
          className="filter-select"
          value={filters.resourceType}
          onChange={(e) => { setFilters((f) => ({ ...f, resourceType: e.target.value })); }}
          aria-label="Filter by resource type"
        >
          <option value="">All Types</option>
          {uniqueTypes.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        {uniqueNavIds.length > 1 && (
          <select
            className="filter-select"
            value={filters.navigationId}
            onChange={(e) => { setFilters((f) => ({ ...f, navigationId: e.target.value })); }}
            aria-label="Filter by navigation"
          >
            <option value="">All Navigations</option>
            {uniqueNavIds.map((n) => <option key={n} value={n}>{n.slice(0, 12)}</option>)}
          </select>
        )}
        <label className="filter-checkbox">
          <input
            type="checkbox"
            checked={filters.failedOnly}
            onChange={(e) => { setFilters((f) => ({ ...f, failedOnly: e.target.checked })); }}
          />
          Failed only
        </label>
        <button className="filter-btn" onClick={handleClear}>Clear</button>
        <span className="filter-count">{filtered.length} / {requests.length}</span>
      </div>

      {/* Main split area */}
      <div className={`network-split${selected ? ' network-split--detail' : ''}`}>
        {/* Request list */}
        <div className="network-list" role="grid" aria-label="Network requests">
          <div className="network-list__header" role="row">
            <span role="columnheader">Method</span>
            <span role="columnheader">Status</span>
            <span role="columnheader">Type</span>
            <span role="columnheader">Domain</span>
            <span role="columnheader">Path</span>
            <span role="columnheader">Duration</span>
            <span role="columnheader">Size</span>
          </div>
          {filtered.length === 0 && (
            <div className="network-empty">No requests{requests.length > 0 ? ' matching filters' : ' yet'}</div>
          )}
          {filtered.map((r) => (
            <button
              key={r.id}
              role="row"
              className={`network-row${selected?.id === r.id ? ' network-row--selected' : ''}${r.failed ? ' network-row--failed' : ''}`}
              onClick={() => { setSelected(r); }}
              aria-selected={selected?.id === r.id}
              title={r.url}
            >
              <span className="net-method">{r.method}</span>
              <span className={`net-status ${statusColor(r.status, r.failed)}`}>
                {r.failed ? 'ERR' : (r.status ?? '…')}
              </span>
              <span className="net-type">{r.resourceType ?? '—'}</span>
              <span className="net-domain">{formatDomain(r.url)}</span>
              <span className="net-path">{formatPath(r.url)}</span>
              <span className="net-duration">{r.durationMs != null ? `${r.durationMs}ms` : '…'}</span>
              <span className="net-size">{formatBytes(r.encodedDataLength)}</span>
            </button>
          ))}
        </div>

        {/* Detail pane */}
        {selected && (
          <DetailPane record={selected} onClose={() => { setSelected(null); }} />
        )}
      </div>
    </div>
  );
}
