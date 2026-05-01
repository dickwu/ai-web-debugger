/**
 * ToolRunner — manual tool execution surface (Phase 3 acceptance).
 * Used inside AgentPanel.
 */

import { useState, useCallback } from 'react';
import type { ToolSummary } from '@shared/events.js';
import type { BoundaryWrapped } from '@shared/types.js';
import { JsonView } from './JsonView.js';

interface ToolRunnerProps {
  tools: ToolSummary[];
}

type RunState =
  | { status: 'idle' }
  | { status: 'running' }
  | { status: 'done'; result: unknown }
  | { status: 'error'; msg: string };

function isBoundaryWrapped(v: unknown): v is BoundaryWrapped<unknown> {
  return (
    v != null &&
    typeof v === 'object' &&
    '_boundary' in v &&
    (v as Record<string, unknown>)['_boundary'] != null
  );
}

export function ToolRunner({ tools }: ToolRunnerProps): React.JSX.Element {
  const [selectedTool, setSelectedTool] = useState<string>(tools[0]?.name ?? '');
  const [argsText, setArgsText] = useState('{}');
  const [argsError, setArgsError] = useState<string | null>(null);
  const [runState, setRunState] = useState<RunState>({ status: 'idle' });

  const handleArgsBlur = useCallback((): void => {
    try {
      JSON.parse(argsText);
      setArgsError(null);
    } catch {
      setArgsError('Invalid JSON');
    }
  }, [argsText]);

  const handleRun = useCallback((): void => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(argsText);
      setArgsError(null);
    } catch {
      setArgsError('Invalid JSON');
      return;
    }
    setRunState({ status: 'running' });
    window.debuggerApp.tools
      .run({ name: selectedTool, args: parsed })
      .then((res) => {
        if (res.ok) setRunState({ status: 'done', result: res.value });
        else setRunState({ status: 'error', msg: res.error });
      })
      .catch((e: unknown) => { setRunState({ status: 'error', msg: String(e) }); });
  }, [selectedTool, argsText]);

  const selected = tools.find((t) => t.name === selectedTool);

  return (
    <div className="tool-runner">
      <div className="tool-runner__header">Manual Tool Runner</div>

      <div className="tool-runner__row">
        <select
          className="filter-select"
          value={selectedTool}
          onChange={(e) => {
            setSelectedTool(e.target.value);
            setArgsText('{}');
            setArgsError(null);
            setRunState({ status: 'idle' });
          }}
          aria-label="Select tool"
        >
          {tools.map((t) => (
            <option key={t.name} value={t.name}>{t.name}</option>
          ))}
        </select>
        {selected && (
          <span className={`risk-badge risk-badge--${selected.risk}`}>{selected.risk}</span>
        )}
      </div>

      {selected && (
        <p className="tool-runner__desc">{selected.description}</p>
      )}

      <textarea
        className={`tool-runner__args${argsError ? ' tool-runner__args--error' : ''}`}
        value={argsText}
        onChange={(e) => { setArgsText(e.target.value); }}
        onBlur={handleArgsBlur}
        rows={5}
        aria-label="Tool arguments (JSON)"
        spellCheck={false}
      />
      {argsError && <p className="tool-runner__args-error">{argsError}</p>}

      <button
        className="agent-btn"
        onClick={handleRun}
        disabled={runState.status === 'running' || Boolean(argsError)}
      >
        {runState.status === 'running' ? 'Running…' : 'Run'}
      </button>

      {runState.status === 'error' && (
        <p className="detail-empty detail-empty--error">Error: {runState.msg}</p>
      )}

      {runState.status === 'done' && (
        <div className="tool-runner__result">
          {isBoundaryWrapped(runState.result) ? (
            <>
              <div className="boundary-badge">
                untrusted page content — origin: {runState.result._boundary.origin} · {runState.result._boundary.sourceType}
              </div>
              <JsonView value={runState.result.data} maxDepth={3} label="data" />
            </>
          ) : (
            <JsonView value={runState.result} maxDepth={3} />
          )}
        </div>
      )}
    </div>
  );
}
