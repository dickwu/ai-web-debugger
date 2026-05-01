/**
 * ConsolePanel — spec §9.3
 * Filtered console message list with expandable args/stacktrace.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import type { ConsoleMessageRecord, SerializedRemoteObject } from '@shared/types.js';
import { JsonView } from './JsonView.js';

// ─── Types ────────────────────────────────────────────────────────────────────

type Level = 'verbose' | 'info' | 'warning' | 'error';

const ALL_LEVELS: Level[] = ['verbose', 'info', 'warning', 'error'];

interface Filters {
  levels: Set<Level>;
  search: string;
  preserveLog: boolean;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function levelIcon(level: Level): string {
  switch (level) {
    case 'verbose': return '●';
    case 'info':    return 'ℹ';
    case 'warning': return '⚠';
    case 'error':   return '✖';
    default:        return '●';
  }
}

function levelClass(level: Level): string {
  switch (level) {
    case 'verbose': return 'console-row--verbose';
    case 'info':    return 'console-row--info';
    case 'warning': return 'console-row--warning';
    case 'error':   return 'console-row--error';
    default:        return '';
  }
}

function formatTimestamp(ts: number): string {
  const d = new Date(ts * 1000);
  return d.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }) +
    '.' + String(d.getMilliseconds()).padStart(3, '0');
}

function formatLocation(url: string | undefined, line: number | undefined, col: number | undefined): string {
  if (!url) return '';
  const short = url.replace(/^https?:\/\/[^/]+/, '').slice(0, 40) || url.slice(0, 40);
  if (line != null) return `${short}:${line}${col != null ? `:${col}` : ''}`;
  return short;
}

function serializeArg(arg: SerializedRemoteObject): unknown {
  if (arg.value !== undefined) return arg.value;
  if (arg.description) return arg.description;
  if (arg.unserializableValue) return arg.unserializableValue;
  return `[${arg.type ?? 'unknown'}]`;
}

// ─── Row component ────────────────────────────────────────────────────────────

interface ConsoleRowProps {
  msg: ConsoleMessageRecord;
  isSelected: boolean;
  onSelect: () => void;
}

function ConsoleRow({ msg, isSelected, onSelect }: ConsoleRowProps): React.JSX.Element {
  const isError = msg.level === 'error' || msg.type === 'exception';
  const rowClass = [
    'console-row',
    levelClass(msg.level),
    isError ? 'console-row--exception' : '',
    isSelected ? 'console-row--selected' : '',
  ].filter(Boolean).join(' ');

  const location = formatLocation(msg.url, msg.lineNumber, msg.columnNumber);

  return (
    <>
      <button
        className={rowClass}
        onClick={onSelect}
        aria-expanded={isSelected}
        aria-label={`${msg.level}: ${msg.text}`}
      >
        <span className="console-ts" aria-hidden="true">{formatTimestamp(msg.timestamp)}</span>
        <span className={`console-icon console-icon--${msg.level}`} aria-label={msg.level}>{levelIcon(msg.level)}</span>
        <span className="console-text">{msg.text.slice(0, 300)}{msg.text.length > 300 ? '…' : ''}</span>
        {location && <span className="console-location" title={msg.url}>{location}</span>}
      </button>

      {isSelected && (
        <div className="console-detail" role="region" aria-label="Message details">
          {msg.args && msg.args.length > 0 && (
            <div className="console-detail__section">
              <div className="console-detail__label">Args</div>
              {msg.args.map((arg, i) => (
                <JsonView key={i} value={serializeArg(arg)} maxDepth={2} />
              ))}
            </div>
          )}
          {msg.stackTrace != null && (
            <div className="console-detail__section">
              <div className="console-detail__label">Stack Trace</div>
              <JsonView value={msg.stackTrace} maxDepth={3} />
            </div>
          )}
          {msg.args == null && msg.stackTrace == null && (
            <p className="detail-empty">No additional details</p>
          )}
        </div>
      )}
    </>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

interface ConsolePanelProps {
  selectedId?: string;
}

export function ConsolePanel({ selectedId }: ConsolePanelProps): React.JSX.Element {
  const [messages, setMessages] = useState<ConsoleMessageRecord[]>([]);
  const [selectedMsgId, setSelectedMsgId] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>({
    levels: new Set<Level>(ALL_LEVELS),
    search: '',
    preserveLog: true,
  });
  const bottomRef = useRef<HTMLDivElement>(null);

  // Seed from list
  useEffect(() => {
    window.debuggerApp.console.list({}).then((res) => {
      if (res.ok) setMessages(res.value.messages);
    }).catch(() => { /* ignore */ });
  }, []);

  // Live updates
  useEffect(() => {
    const unsub = window.debuggerApp.console.onEvent((msg) => {
      setMessages((prev) => [...prev, msg as ConsoleMessageRecord]);
    });
    return unsub;
  }, []);

  // Auto-scroll to bottom on new messages
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  // External selection
  useEffect(() => {
    if (selectedId) setSelectedMsgId(selectedId);
  }, [selectedId]);

  const handleClear = useCallback((): void => {
    setMessages([]);
    setSelectedMsgId(null);
  }, []);

  const toggleLevel = useCallback((level: Level): void => {
    setFilters((f) => {
      const next = new Set(f.levels);
      if (next.has(level)) next.delete(level);
      else next.add(level);
      return { ...f, levels: next };
    });
  }, []);

  const filtered = messages.filter((m) => {
    if (!filters.levels.has(m.level)) return false;
    if (filters.search && !m.text.toLowerCase().includes(filters.search.toLowerCase())) return false;
    return true;
  });

  return (
    <div className="console-panel">
      {/* Filter bar */}
      <div className="filter-bar">
        {ALL_LEVELS.map((level) => (
          <label key={level} className={`level-toggle level-toggle--${level}`}>
            <input
              type="checkbox"
              checked={filters.levels.has(level)}
              onChange={() => { toggleLevel(level); }}
              aria-label={`Show ${level} messages`}
            />
            {level}
          </label>
        ))}
        <input
          className="filter-input"
          placeholder="Filter messages…"
          value={filters.search}
          onChange={(e) => { setFilters((f) => ({ ...f, search: e.target.value })); }}
          aria-label="Filter console messages"
        />
        <label className="filter-checkbox">
          <input
            type="checkbox"
            checked={filters.preserveLog}
            onChange={(e) => { setFilters((f) => ({ ...f, preserveLog: e.target.checked })); }}
          />
          Preserve log
        </label>
        <button className="filter-btn" onClick={handleClear}>Clear</button>
        <span className="filter-count">{filtered.length} / {messages.length}</span>
      </div>

      {/* Message list */}
      <div className="console-list" role="log" aria-live="polite" aria-label="Console messages">
        {filtered.length === 0 && (
          <div className="network-empty">
            {messages.length === 0 ? 'No console messages yet' : 'No messages matching filters'}
          </div>
        )}
        {filtered.map((msg) => (
          <ConsoleRow
            key={msg.id}
            msg={msg}
            isSelected={selectedMsgId === msg.id}
            onSelect={() => { setSelectedMsgId(selectedMsgId === msg.id ? null : msg.id); }}
          />
        ))}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
