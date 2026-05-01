/**
 * JsonView — lightweight read-only JSON viewer with collapsible nodes.
 * No external dependency. ~120 lines.
 */

import { useState, useCallback } from 'react';

interface JsonViewProps {
  value: unknown;
  /** Max auto-expanded depth (default 2). Deeper nodes start collapsed. */
  maxDepth?: number;
  /** Label shown at root level */
  label?: string;
}

export function JsonView({ value, maxDepth = 2, label }: JsonViewProps): React.JSX.Element {
  const handleCopy = useCallback((): void => {
    void navigator.clipboard.writeText(JSON.stringify(value, null, 2));
  }, [value]);

  return (
    <div className="json-view">
      {label != null && <span className="json-view__label">{label}: </span>}
      <button className="json-view__copy" onClick={handleCopy} title="Copy JSON" aria-label="Copy JSON">
        copy
      </button>
      <JsonNode value={value} depth={0} maxDepth={maxDepth} />
    </div>
  );
}

interface JsonNodeProps {
  value: unknown;
  depth: number;
  maxDepth: number;
  keyLabel?: string;
}

function JsonNode({ value, depth, maxDepth, keyLabel }: JsonNodeProps): React.JSX.Element {
  const [open, setOpen] = useState(depth < maxDepth);

  const toggle = useCallback((): void => {
    setOpen((o) => !o);
  }, []);

  const keySpan = keyLabel != null ? (
    <span className="json-view__key">{keyLabel}: </span>
  ) : null;

  if (value === null) {
    return <span className="json-view__line">{keySpan}<span className="json-null">null</span></span>;
  }

  if (typeof value === 'boolean') {
    return <span className="json-view__line">{keySpan}<span className="json-bool">{String(value)}</span></span>;
  }

  if (typeof value === 'number') {
    return <span className="json-view__line">{keySpan}<span className="json-num">{String(value)}</span></span>;
  }

  if (typeof value === 'string') {
    const display = value.length > 200 ? value.slice(0, 200) + '…' : value;
    return (
      <span className="json-view__line">
        {keySpan}<span className="json-str">&quot;{display}&quot;</span>
      </span>
    );
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <span className="json-view__line">{keySpan}<span className="json-bracket">[]</span></span>;
    }
    return (
      <span className="json-view__block">
        <button className="json-view__toggle" onClick={toggle} aria-expanded={open}>
          {keySpan}<span className="json-bracket">[</span>
          {!open && <span className="json-ellipsis"> {value.length} items </span>}
          {!open && <span className="json-bracket">]</span>}
        </button>
        {open && (
          <span className="json-view__children">
            {value.map((item, i) => (
              <JsonNode key={i} value={item} depth={depth + 1} maxDepth={maxDepth} keyLabel={String(i)} />
            ))}
            <span className="json-bracket">]</span>
          </span>
        )}
      </span>
    );
  }

  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>);
    if (keys.length === 0) {
      return <span className="json-view__line">{keySpan}<span className="json-bracket">{'{}'}</span></span>;
    }
    return (
      <span className="json-view__block">
        <button className="json-view__toggle" onClick={toggle} aria-expanded={open}>
          {keySpan}<span className="json-bracket">{'{'}</span>
          {!open && <span className="json-ellipsis"> {keys.length} keys </span>}
          {!open && <span className="json-bracket">{'}'}</span>}
        </button>
        {open && (
          <span className="json-view__children">
            {keys.map((k) => (
              <JsonNode
                key={k}
                value={(value as Record<string, unknown>)[k]}
                depth={depth + 1}
                maxDepth={maxDepth}
                keyLabel={k}
              />
            ))}
            <span className="json-bracket">{'}'}</span>
          </span>
        )}
      </span>
    );
  }

  return <span className="json-view__line">{keySpan}<span className="json-unknown">{String(value)}</span></span>;
}
