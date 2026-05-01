/**
 * SnapshotPanel — spec §9.4
 * Page snapshot viewer with tabs for overview, elements, headings, links, forms, frames, raw JSON.
 */

import { useState, useEffect, useCallback } from 'react';
import type { PageSnapshot, InteractiveElement } from '@shared/types.js';
import { JsonView } from './JsonView.js';

type SnapshotTab = 'overview' | 'elements' | 'headings' | 'links' | 'forms' | 'frames' | 'raw';

const TABS: Array<{ id: SnapshotTab; label: string }> = [
  { id: 'overview',  label: 'Overview' },
  { id: 'elements',  label: 'Elements' },
  { id: 'headings',  label: 'Headings' },
  { id: 'links',     label: 'Links' },
  { id: 'forms',     label: 'Forms' },
  { id: 'frames',    label: 'Frames' },
  { id: 'raw',       label: 'Raw JSON' },
];

// ─── Sub-tabs ─────────────────────────────────────────────────────────────────

interface OverviewTabProps {
  snap: PageSnapshot;
}
function OverviewTab({ snap }: OverviewTabProps): React.JSX.Element {
  return (
    <div className="snapshot-overview">
      <div className="snapshot-kv"><span>URL</span><span className="snapshot-val">{snap.url}</span></div>
      <div className="snapshot-kv"><span>Title</span><span className="snapshot-val">{snap.title}</span></div>
      <div className="snapshot-kv"><span>Ready state</span><span className="snapshot-val">{snap.readyState}</span></div>
      <div className="snapshot-kv"><span>Language</span><span className="snapshot-val">{snap.language ?? '—'}</span></div>
      <div className="snapshot-kv">
        <span>Viewport</span>
        <span className="snapshot-val">{snap.viewport.width}×{snap.viewport.height} (dpr {snap.viewport.deviceScaleFactor ?? 1})</span>
      </div>
      <div className="snapshot-kv"><span>Interactive elements</span><span className="snapshot-val">{snap.interactiveElements.length}</span></div>
      <div className="snapshot-kv"><span>Links</span><span className="snapshot-val">{snap.links.length}</span></div>
      <div className="snapshot-kv"><span>Forms</span><span className="snapshot-val">{snap.forms.length}</span></div>
      <div className="snapshot-kv"><span>Frames</span><span className="snapshot-val">{snap.frames.length}</span></div>
      <div className="snapshot-kv"><span>Scripts</span><span className="snapshot-val">{snap.scripts.length}</span></div>
      <div className="snapshot-kv"><span>Stylesheets</span><span className="snapshot-val">{snap.stylesheets.length}</span></div>
      {snap.warnings.length > 0 && (
        <div className="snapshot-warnings">
          {snap.warnings.map((w, i) => <div key={i} className="snapshot-warning">{w}</div>)}
        </div>
      )}
      {Object.keys(snap.meta).length > 0 && (
        <div className="snapshot-meta">
          <div className="snapshot-section-title">Meta tags</div>
          {Object.entries(snap.meta).map(([k, v]) => (
            <div key={k} className="snapshot-kv">
              <span>{k}</span><span className="snapshot-val">{v.slice(0, 120)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface ElementsTabProps {
  elements: InteractiveElement[];
  search: string;
  onSearchChange: (v: string) => void;
  selectedRef: string | null;
  onSelectRef: (ref: string | null) => void;
}
function ElementsTab({ elements, search, onSearchChange, selectedRef, onSelectRef }: ElementsTabProps): React.JSX.Element {
  const filtered = elements.filter((el) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (
      (el.role ?? '').toLowerCase().includes(q) ||
      (el.name ?? '').toLowerCase().includes(q) ||
      (el.text ?? '').toLowerCase().includes(q) ||
      (el.selector ?? '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="snapshot-tab-content">
      <input
        className="filter-input"
        placeholder="Search by role / name / selector…"
        value={search}
        onChange={(e) => { onSearchChange(e.target.value); }}
        aria-label="Search interactive elements"
      />
      <div className="elements-list" role="list">
        {filtered.length === 0 && <p className="detail-empty">No elements{search ? ' matching search' : ''}</p>}
        {filtered.map((el) => {
          const ref = el.id;
          const isSelected = selectedRef === ref;
          return (
            <button
              key={ref}
              role="listitem"
              className={`element-row${isSelected ? ' element-row--selected' : ''}${el.disabled ? ' element-row--disabled' : ''}`}
              onClick={() => { onSelectRef(isSelected ? null : ref); }}
              aria-selected={isSelected}
            >
              <span className="element-ref">{ref}</span>
              <span className="element-role">{el.role ?? el.tagName ?? '?'}</span>
              <span className="element-name">{(el.name ?? el.text ?? '').slice(0, 60)}</span>
              {el.disabled && <span className="element-badge">disabled</span>}
              {el.visible === false && <span className="element-badge element-badge--hidden">hidden</span>}
              {el.selector && <span className="element-selector">{el.selector.slice(0, 50)}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

interface SnapshotPanelProps {
  selectedRef?: string;
}

export function SnapshotPanel({ selectedRef: externalRef }: SnapshotPanelProps): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<PageSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [screenshotPath, setScreenshotPath] = useState<string | null>(null);
  const [screenshotLoading, setScreenshotLoading] = useState(false);
  const [tab, setTab] = useState<SnapshotTab>('overview');
  const [elemSearch, setElemSearch] = useState('');
  const [selectedElemRef, setSelectedElemRef] = useState<string | null>(null);

  // Auto-refresh on snapshot push
  useEffect(() => {
    const unsub = window.debuggerApp.page.onSnapshotEvent((snap) => {
      setSnapshot(snap as PageSnapshot);
    });
    return unsub;
  }, []);

  // Honour external ref selection
  useEffect(() => {
    if (externalRef) {
      setSelectedElemRef(externalRef);
      setTab('elements');
    }
  }, [externalRef]);

  const handleSnapshot = useCallback((): void => {
    setLoading(true);
    window.debuggerApp.page.snapshot({}).then((res) => {
      if (res.ok) setSnapshot(res.value);
    }).catch(() => { /* ignore */ }).finally(() => { setLoading(false); });
  }, []);

  const handleScreenshot = useCallback((): void => {
    setScreenshotLoading(true);
    window.debuggerApp.page.screenshot({ annotate: true }).then((res) => {
      if (res.ok) setScreenshotPath(res.value.path);
    }).catch(() => { /* ignore */ }).finally(() => { setScreenshotLoading(false); });
  }, []);

  return (
    <div className="snapshot-panel">
      {/* Top actions */}
      <div className="filter-bar">
        <button className="filter-btn" onClick={handleSnapshot} disabled={loading}>
          {loading ? 'Loading…' : 'Snapshot'}
        </button>
        <button className="filter-btn" onClick={handleScreenshot} disabled={screenshotLoading}>
          {screenshotLoading ? 'Capturing…' : 'Screenshot'}
        </button>
        {snapshot && (
          <span className="filter-count">
            {snapshot.interactiveElements.length} elements · captured {new Date(snapshot.capturedAt).toLocaleTimeString()}
          </span>
        )}
      </div>

      {/* Screenshot result */}
      {screenshotPath && (
        <div className="screenshot-container">
          <img
            src={`file://${screenshotPath}`}
            alt="Page screenshot"
            className="screenshot-img"
            width={500}
          />
          <button
            className="screenshot-close"
            onClick={() => { setScreenshotPath(null); }}
            aria-label="Close screenshot"
          >✕</button>
        </div>
      )}

      {!snapshot && !loading && (
        <p className="detail-empty" style={{ marginTop: 40 }}>Click &quot;Snapshot&quot; to capture page state</p>
      )}

      {snapshot && (
        <>
          {/* Tab nav */}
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

          <div className="snapshot-body" role="tabpanel">
            {tab === 'overview' && <OverviewTab snap={snapshot} />}

            {tab === 'elements' && (
              <ElementsTab
                elements={snapshot.interactiveElements}
                search={elemSearch}
                onSearchChange={setElemSearch}
                selectedRef={selectedElemRef}
                onSelectRef={setSelectedElemRef}
              />
            )}

            {tab === 'headings' && (
              <div className="snapshot-tab-content">
                {snapshot.headings.length === 0
                  ? <p className="detail-empty">No headings</p>
                  : snapshot.headings.map((h, i) => (
                    <div key={i} className={`heading-row heading-row--h${h.level}`}>
                      <span className="heading-level">H{h.level}</span>
                      <span className="heading-text">{h.text}</span>
                      {h.selector && <span className="heading-selector">{h.selector}</span>}
                    </div>
                  ))
                }
              </div>
            )}

            {tab === 'links' && (
              <div className="snapshot-tab-content">
                {snapshot.links.length === 0
                  ? <p className="detail-empty">No links</p>
                  : snapshot.links.map((l, i) => (
                    <div key={i} className="link-row">
                      <span className="link-text">{l.text || '(no text)'}</span>
                      <span className="link-href" title={l.href}>{l.href.slice(0, 80)}</span>
                    </div>
                  ))
                }
              </div>
            )}

            {tab === 'forms' && (
              <div className="snapshot-tab-content">
                {snapshot.forms.length === 0
                  ? <p className="detail-empty">No forms</p>
                  : snapshot.forms.map((form, i) => (
                    <div key={i} className="form-card">
                      <div className="form-card__header">
                        <span>{form.selector ?? `Form ${i + 1}`}</span>
                        <span>{form.method?.toUpperCase() ?? 'GET'} {form.action?.slice(0, 60) ?? '—'}</span>
                      </div>
                      <div className="form-card__fields">
                        {form.fields.map((field, j) => (
                          <div key={j} className="element-row">
                            <span className="element-role">{field.role ?? field.tagName ?? 'input'}</span>
                            <span className="element-name">{field.name ?? field.placeholder ?? field.text ?? '—'}</span>
                            {field.type && <span className="element-badge">{field.type}</span>}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                }
              </div>
            )}

            {tab === 'frames' && (
              <div className="snapshot-tab-content">
                {snapshot.frames.length === 0
                  ? <p className="detail-empty">No frames</p>
                  : snapshot.frames.map((frame, i) => (
                    <div key={i} className="snapshot-kv">
                      <span>{frame.id ?? `frame-${i}`}</span>
                      <span className="snapshot-val">{frame.url ?? '—'} ({frame.securityOrigin ?? '?'})</span>
                    </div>
                  ))
                }
              </div>
            )}

            {tab === 'raw' && (
              <div className="snapshot-tab-content">
                <JsonView value={snapshot} maxDepth={2} />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
