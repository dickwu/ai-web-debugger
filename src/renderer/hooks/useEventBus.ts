/**
 * useEventBus — in-renderer cross-panel event bus for "evidence-navigate" events.
 * Uses a plain singleton + custom DOM event to avoid any additional state manager dep.
 */

export interface EvidenceNavigatePayload {
  type: 'network' | 'console' | 'snapshot';
  id: string;
}

const EVENT_NAME = 'evidence-navigate';

export function emitEvidenceNavigate(payload: EvidenceNavigatePayload): void {
  window.dispatchEvent(new CustomEvent<EvidenceNavigatePayload>(EVENT_NAME, { detail: payload }));
}

export function subscribeEvidenceNavigate(
  listener: (payload: EvidenceNavigatePayload) => void,
): () => void {
  const handler = (e: Event): void => {
    const detail = (e as CustomEvent<EvidenceNavigatePayload>).detail;
    listener(detail);
  };
  window.addEventListener(EVENT_NAME, handler);
  return () => {
    window.removeEventListener(EVENT_NAME, handler);
  };
}
