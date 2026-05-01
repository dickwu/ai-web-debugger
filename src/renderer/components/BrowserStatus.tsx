/**
 * BrowserStatus — small status strip showing current URL, title, loading state.
 */

import type { BrowserState } from '@shared/types.js';

interface BrowserStatusProps {
  state: BrowserState;
}

export function BrowserStatus({ state }: BrowserStatusProps): React.JSX.Element {
  return (
    <div className="browser-status" role="status" aria-live="polite">
      {state.isLoading && (
        <span className="browser-status__loading" aria-label="Loading">
          &#9679;
        </span>
      )}
      {state.title && (
        <span title={state.title} aria-label={`Page title: ${state.title}`}>
          {state.title.length > 40 ? state.title.slice(0, 37) + '…' : state.title}
        </span>
      )}
      {state.url && (
        <span className="browser-status__url" title={state.url} aria-label={`Current URL: ${state.url}`}>
          {state.url}
        </span>
      )}
    </div>
  );
}
