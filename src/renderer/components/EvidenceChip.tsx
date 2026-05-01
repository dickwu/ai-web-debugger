/**
 * EvidenceChip — renders a clickable chip for evidence references.
 * Formats: network:req_<id>, console:msg_<id>, dom:<selector>, screenshot:<id>
 * Click dispatches a custom DOM event that App.tsx listens to for cross-panel nav.
 */

import { useCallback } from 'react';
import { emitEvidenceNavigate } from '../hooks/useEventBus.js';

interface EvidenceChipProps {
  reference: string;
}

type ChipKind = 'network' | 'console' | 'snapshot' | 'unknown';

function parseReference(ref: string): { kind: ChipKind; id: string; label: string } {
  if (ref.startsWith('network:req_') || ref.startsWith('network:')) {
    const id = ref.replace('network:', '');
    return { kind: 'network', id, label: `net:${id.slice(0, 12)}` };
  }
  if (ref.startsWith('console:msg_') || ref.startsWith('console:')) {
    const id = ref.replace('console:', '');
    return { kind: 'console', id, label: `log:${id.slice(0, 12)}` };
  }
  if (ref.startsWith('dom:') || ref.startsWith('screenshot:')) {
    const id = ref.replace(/^(dom:|screenshot:)/, '');
    return { kind: 'snapshot', id, label: ref.slice(0, 20) };
  }
  return { kind: 'unknown', id: ref, label: ref.slice(0, 20) };
}

export function EvidenceChip({ reference }: EvidenceChipProps): React.JSX.Element {
  const { kind, id, label } = parseReference(reference);

  const handleClick = useCallback((): void => {
    if (kind === 'unknown') return;
    emitEvidenceNavigate({ type: kind, id });
  }, [kind, id]);

  return (
    <button
      className={`evidence-chip evidence-chip--${kind}`}
      onClick={handleClick}
      title={reference}
      aria-label={`Navigate to evidence: ${reference}`}
    >
      {label}
    </button>
  );
}
