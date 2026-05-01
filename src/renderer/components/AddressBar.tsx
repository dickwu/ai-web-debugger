/**
 * AddressBar — URL input + navigation buttons.
 *
 * Wires to window.debuggerApp.browser.* via the preload API.
 * Displays lastError as a red banner when present.
 */

import { useState, type KeyboardEvent, type FormEvent } from 'react';
import type { BrowserState } from '@shared/types.js';

interface AddressBarProps {
  state: BrowserState;
}

export function AddressBar({ state }: AddressBarProps): React.JSX.Element {
  const [inputUrl, setInputUrl] = useState<string>(state.url);

  // Keep input in sync when state.url changes from external navigation.
  // Only update if the input doesn't have focus to avoid clobbering typing.
  const handleFocus = (): void => {
    // On focus, show the raw URL for editing.
    setInputUrl(state.url);
  };

  const navigate = (url: string): void => {
    let normalized = url.trim();
    if (!normalized) return;
    // Auto-prefix https:// if no protocol is given.
    if (!/^[a-zA-Z][a-zA-Z0-9+\-.]*:/.test(normalized)) {
      normalized = `https://${normalized}`;
    }
    setInputUrl(normalized);
    window.debuggerApp.browser.navigate(normalized).catch(console.error);
  };

  const handleSubmit = (e: FormEvent): void => {
    e.preventDefault();
    navigate(inputUrl);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Escape') {
      setInputUrl(state.url);
      (e.target as HTMLInputElement).blur();
    }
  };

  const handleReload = (): void => {
    window.debuggerApp.browser.reload().catch(console.error);
  };

  const handleBack = (): void => {
    window.debuggerApp.browser.back().catch(console.error);
  };

  const handleForward = (): void => {
    window.debuggerApp.browser.forward().catch(console.error);
  };

  const handleStop = (): void => {
    window.debuggerApp.browser.stop().catch(console.error);
  };

  return (
    <form className="address-bar" onSubmit={handleSubmit} role="search" aria-label="Address bar">
      {/* Back */}
      <button
        type="button"
        className="address-bar__btn"
        title="Back"
        disabled={!state.canGoBack}
        onClick={handleBack}
        aria-label="Go back"
      >
        &#8592;
      </button>

      {/* Forward */}
      <button
        type="button"
        className="address-bar__btn"
        title="Forward"
        disabled={!state.canGoForward}
        onClick={handleForward}
        aria-label="Go forward"
      >
        &#8594;
      </button>

      {/* Reload / Stop */}
      {state.isLoading ? (
        <button
          type="button"
          className="address-bar__btn"
          title="Stop loading"
          onClick={handleStop}
          aria-label="Stop loading"
        >
          &#x2715;
        </button>
      ) : (
        <button
          type="button"
          className="address-bar__btn"
          title="Reload"
          onClick={handleReload}
          aria-label="Reload page"
        >
          &#8635;
        </button>
      )}

      {/* URL input */}
      <input
        type="text"
        className="address-bar__input"
        value={inputUrl}
        onChange={(e) => { setInputUrl(e.target.value); }}
        onFocus={handleFocus}
        onKeyDown={handleKeyDown}
        placeholder="Enter URL…"
        aria-label="URL"
        spellCheck={false}
        autoComplete="off"
      />

      {/* Go button */}
      <button type="submit" className="address-bar__btn" title="Go" aria-label="Navigate to URL">
        Go
      </button>

      {/* Error banner */}
      {state.lastError && (
        <span className="address-bar__error" role="alert" title={state.lastError}>
          {state.lastError}
        </span>
      )}
    </form>
  );
}
