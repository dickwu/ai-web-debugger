/**
 * AgentPanel — spec §9.5
 * Task input, streaming activity feed, approval modal, final answer, evidence chips.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import type { ActivityEvent, BoundaryWrapped } from '@shared/types.js';
import type { ApprovalRequest, ToolSummary } from '@shared/events.js';
import { JsonView } from './JsonView.js';
import { EvidenceChip } from './EvidenceChip.js';
import { ToolRunner } from './ToolRunner.js';

// ─── Evidence reference parser ─────────────────────────────────────────────

const EVIDENCE_PATTERN = /\b(network:(?:req_)?[\w-]+|console:(?:msg_)?[\w-]+|dom:[^\s,]+|screenshot:[\w-]+)\b/g;

function extractEvidenceRefs(text: string): string[] {
  const matches = text.match(EVIDENCE_PATTERN);
  return matches ? Array.from(new Set(matches)) : [];
}

// ─── isBoundaryWrapped guard ───────────────────────────────────────────────

function isBoundaryWrapped(v: unknown): v is BoundaryWrapped<unknown> {
  return (
    v != null &&
    typeof v === 'object' &&
    '_boundary' in v &&
    (v as Record<string, unknown>)['_boundary'] != null
  );
}

// ─── Approval modal ────────────────────────────────────────────────────────

interface ApprovalModalProps {
  request: ApprovalRequest;
}

function ApprovalModal({ request }: ApprovalModalProps): React.JSX.Element {
  const [countdown, setCountdown] = useState(30);
  const [responded, setResponded] = useState(false);

  useEffect(() => {
    if (countdown <= 0 || responded) return;
    const t = setTimeout(() => { setCountdown((c) => c - 1); }, 1000);
    return () => { clearTimeout(t); };
  }, [countdown, responded]);

  const respond = useCallback((decision: 'approved' | 'denied'): void => {
    if (responded) return;
    setResponded(true);
    window.debuggerApp.tools
      .respondToApproval({ requestId: request.requestId, decision })
      .catch(() => { /* ignore */ });
  }, [request.requestId, responded]);

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="approval-title">
      <div className="modal-box">
        <h2 id="approval-title" className="modal-title">Action Requires Approval</h2>
        <div className="modal-row">
          <span className="modal-label">Request ID</span>
          <span className="modal-value">{request.requestId}</span>
        </div>
        <div className="modal-row">
          <span className="modal-label">Tool</span>
          <span className="modal-value">{request.toolName}</span>
        </div>
        <div className="modal-row">
          <span className="modal-label">Risk</span>
          <span className={`risk-badge risk-badge--${request.risk}`}>{request.risk}</span>
        </div>
        <div className="modal-row modal-row--block">
          <span className="modal-label">Input summary</span>
          <pre className="modal-pre">{request.inputSummary.slice(0, 500)}</pre>
        </div>
        {!responded && countdown > 0 && (
          <p className="modal-countdown">Auto-deny in {countdown}s</p>
        )}
        {countdown <= 0 && !responded && (
          <p className="modal-countdown modal-countdown--expired">Timed out — action denied</p>
        )}
        <div className="modal-actions">
          <button
            className="modal-btn modal-btn--approve"
            onClick={() => { respond('approved'); }}
            disabled={responded || countdown <= 0}
          >
            Approve
          </button>
          <button
            className="modal-btn modal-btn--deny"
            onClick={() => { respond('denied'); }}
            disabled={responded}
          >
            Deny
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Activity entry ────────────────────────────────────────────────────────

interface ActivityEntryProps {
  event: ActivityEvent;
  step: number;
}

function ActivityEntry({ event, step }: ActivityEntryProps): React.JSX.Element {
  const [inputOpen, setInputOpen] = useState(false);
  const [outputOpen, setOutputOpen] = useState(false);

  const evidenceRefs = event.summary ? extractEvidenceRefs(event.summary) : [];

  const statusClass = event.status ? `activity-entry--${event.status}` : '';

  return (
    <div className={`activity-entry ${statusClass}`} role="listitem">
      <div className="activity-entry__header">
        <span className="activity-step">#{step}</span>
        <span className="activity-title">{event.title}</span>
        {event.risk && <span className={`risk-badge risk-badge--${event.risk}`}>{event.risk}</span>}
        {event.category && <span className="activity-category">{event.category}</span>}
        {event.durationMs != null && <span className="activity-duration">{event.durationMs}ms</span>}
        {event.status && <span className={`activity-status activity-status--${event.status}`}>{event.status}</span>}
      </div>

      {event.summary && <p className="activity-summary">{event.summary}</p>}

      {evidenceRefs.length > 0 && (
        <div className="activity-evidence">
          {evidenceRefs.map((ref) => <EvidenceChip key={ref} reference={ref} />)}
        </div>
      )}

      {event.redactedInput !== undefined && (
        <div className="activity-collapsible">
          <button className="activity-collapse-btn" onClick={() => { setInputOpen((o) => !o); }}>
            {inputOpen ? '▾' : '▸'} Input
          </button>
          {inputOpen && (
            isBoundaryWrapped(event.redactedInput) ? (
              <>
                <div className="boundary-badge">untrusted page content</div>
                <JsonView value={event.redactedInput.data} maxDepth={2} />
              </>
            ) : (
              <JsonView value={event.redactedInput} maxDepth={2} />
            )
          )}
        </div>
      )}

      {event.redactedOutput !== undefined && (
        <div className="activity-collapsible">
          <button className="activity-collapse-btn" onClick={() => { setOutputOpen((o) => !o); }}>
            {outputOpen ? '▾' : '▸'} Output
          </button>
          {outputOpen && (
            isBoundaryWrapped(event.redactedOutput) ? (
              <>
                <div className="boundary-badge">untrusted page content · origin: {event.redactedOutput._boundary.origin}</div>
                <JsonView value={event.redactedOutput.data} maxDepth={2} />
              </>
            ) : (
              <JsonView value={event.redactedOutput} maxDepth={2} />
            )
          )}
        </div>
      )}
    </div>
  );
}

// ─── Main component ────────────────────────────────────────────────────────

export function AgentPanel(): React.JSX.Element {
  const [task, setTask] = useState('');
  const [runId, setRunId] = useState<string | null>(null);
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [finalAnswer, setFinalAnswer] = useState<string | null>(null);
  const [pendingApproval, setPendingApproval] = useState<ApprovalRequest | null>(null);
  const [tools, setTools] = useState<ToolSummary[]>([]);
  const [showToolRunner, setShowToolRunner] = useState(false);
  const feedBottomRef = useRef<HTMLDivElement>(null);

  // Load tool list
  useEffect(() => {
    window.debuggerApp.tools.list().then((res) => {
      if (res.ok) setTools(res.value.tools);
    }).catch(() => { /* ignore */ });
  }, []);

  // Subscribe to tool activity events
  useEffect(() => {
    const unsub = window.debuggerApp.tools.onEvent((ev) => {
      setEvents((prev) => [...prev, ev]);
      if (ev.type === 'agent_message' && ev.summary) {
        setFinalAnswer(ev.summary);
      }
    });
    return unsub;
  }, []);

  // Subscribe to agent events
  useEffect(() => {
    const unsub = window.debuggerApp.agent.onEvent((ev) => {
      setEvents((prev) => [...prev, ev]);
      if (ev.type === 'agent_message' && ev.summary) {
        setFinalAnswer(ev.summary);
      }
    });
    return unsub;
  }, []);

  // Subscribe to approval requests
  useEffect(() => {
    const unsub = window.debuggerApp.tools.onApprovalRequest((req) => {
      setPendingApproval(req);
    });
    return unsub;
  }, []);

  // Auto-scroll feed
  useEffect(() => {
    feedBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [events.length]);

  const handleRun = useCallback((): void => {
    if (!task.trim()) return;
    setEvents([]);
    setFinalAnswer(null);
    window.debuggerApp.agent
      .run({ task: task.trim() })
      .then((res) => {
        if (res.ok) setRunId(res.value.runId);
      })
      .catch(() => { /* ignore */ });
  }, [task]);

  const handleCancel = useCallback((): void => {
    if (!runId) return;
    window.debuggerApp.agent.cancel({ runId }).catch(() => { /* ignore */ });
    setRunId(null);
  }, [runId]);

  const isRunning = runId !== null;

  return (
    <div className="agent-panel">
      {/* Approval modal */}
      {pendingApproval && (
        <ApprovalModal request={pendingApproval} />
      )}

      {/* Task input */}
      <div className="agent-task-area">
        <textarea
          className="agent-task-input"
          placeholder={'Describe the debugging task… e.g. "Why is login failing?"'}
          value={task}
          onChange={(e) => { setTask(e.target.value); }}
          disabled={isRunning}
          rows={3}
          aria-label="Agent task"
        />
        <div className="agent-task-actions">
          <button
            className="agent-btn agent-btn--run"
            onClick={handleRun}
            disabled={isRunning || !task.trim()}
          >
            {isRunning ? 'Running…' : 'Run Agent'}
          </button>
          {isRunning && (
            <button className="agent-btn agent-btn--cancel" onClick={handleCancel}>
              Cancel
            </button>
          )}
          <button
            className={`agent-btn${showToolRunner ? ' agent-btn--active' : ''}`}
            onClick={() => { setShowToolRunner((v) => !v); }}
          >
            {showToolRunner ? 'Hide Tools' : 'Manual Tools'}
          </button>
        </div>
      </div>

      {/* Manual tool runner */}
      {showToolRunner && tools.length > 0 && (
        <ToolRunner tools={tools} />
      )}
      {showToolRunner && tools.length === 0 && (
        <p className="detail-empty">No tools available</p>
      )}

      {/* Activity feed */}
      {events.length > 0 && (
        <div className="activity-feed" role="list" aria-label="Agent activity">
          <div className="activity-feed__title">Activity</div>
          {events.map((ev, i) => (
            <ActivityEntry key={ev.id} event={ev} step={i + 1} />
          ))}
          <div ref={feedBottomRef} />
        </div>
      )}

      {/* Final answer */}
      {finalAnswer && (
        <div className="final-answer">
          <div className="final-answer__title">Agent Result</div>
          <p className="final-answer__text">{finalAnswer}</p>
          {extractEvidenceRefs(finalAnswer).map((ref) => (
            <EvidenceChip key={ref} reference={ref} />
          ))}
        </div>
      )}

      {!isRunning && events.length === 0 && !finalAnswer && (
        <p className="detail-empty" style={{ marginTop: 40 }}>
          Enter a task above and click &quot;Run Agent&quot; to start debugging.
        </p>
      )}
    </div>
  );
}
