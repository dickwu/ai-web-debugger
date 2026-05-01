/**
 * uiStore — minimal singleton UI state using useSyncExternalStore pattern.
 * No Redux, no Zustand. Plain TS + React's useSyncExternalStore.
 */

import { useSyncExternalStore } from 'react';
import type { ApprovalRequest } from '@shared/events.js';

export type ActiveTab = 'network' | 'console' | 'snapshot' | 'agent' | 'settings';

export interface SelectedItems {
  networkRequestId?: string;
  consoleMessageId?: string;
  snapshotElementRef?: string;
}

export interface UiState {
  activeTab: ActiveTab;
  selected: SelectedItems;
  pendingApproval: ApprovalRequest | null;
}

const initialState: UiState = {
  activeTab: 'network',
  selected: {},
  pendingApproval: null,
};

type Listener = () => void;

let state: UiState = { ...initialState };
const listeners = new Set<Listener>();

function notify(): void {
  for (const l of listeners) l();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): UiState {
  return state;
}

export function setActiveTab(tab: ActiveTab): void {
  state = { ...state, activeTab: tab };
  notify();
}

export function setSelected(sel: SelectedItems): void {
  state = { ...state, selected: sel };
  notify();
}

export function setPendingApproval(req: ApprovalRequest | null): void {
  state = { ...state, pendingApproval: req };
  notify();
}

export function useUiStore(): UiState {
  return useSyncExternalStore(subscribe, getSnapshot);
}
