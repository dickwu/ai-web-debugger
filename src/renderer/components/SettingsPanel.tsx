/**
 * SettingsPanel — per-card collapsible settings mapped to CaptureSettings.
 * Calls config.get() on mount, config.set(patch) on save per card.
 */

import { useState, useEffect, useCallback } from 'react';
import type { CaptureSettings } from '@shared/types.js';

// ─── Types ────────────────────────────────────────────────────────────────────

type CardId = 'capture' | 'security' | 'browser' | 'llm';

interface CardState {
  open: boolean;
  dirty: boolean;
}

// ─── LLM config (renderer-side only, extends settings display) ────────────────

interface LlmDisplayConfig {
  provider: string;
  model: string;
  apiKeyEnvName: string;
}

// ─── Settings card wrapper ────────────────────────────────────────────────────

interface SettingsCardProps {
  id: CardId;
  title: string;
  cardState: CardState;
  onToggle: () => void;
  dirty: boolean;
  onSave: () => void;
  children: React.ReactNode;
}

function SettingsCard({ title, cardState, onToggle, dirty, onSave, children }: SettingsCardProps): React.JSX.Element {
  return (
    <div className={`settings-card${cardState.open ? ' settings-card--open' : ''}`}>
      <button className="settings-card__header" onClick={onToggle} aria-expanded={cardState.open}>
        <span className="settings-card__title">{title}</span>
        {dirty && <span className="settings-dirty-badge">unsaved</span>}
        <span className="settings-card__chevron">{cardState.open ? '▾' : '▸'}</span>
      </button>
      {cardState.open && (
        <div className="settings-card__body">
          {children}
          <div className="settings-card__footer">
            <button
              className={`settings-save-btn${dirty ? ' settings-save-btn--active' : ''}`}
              onClick={onSave}
              disabled={!dirty}
            >
              Save
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Field helpers ────────────────────────────────────────────────────────────

interface ToggleFieldProps {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
  description?: string;
}

function ToggleField({ label, checked, disabled, onChange, description }: ToggleFieldProps): React.JSX.Element {
  return (
    <label className={`settings-field settings-toggle${disabled ? ' settings-toggle--disabled' : ''}`}>
      <span className="settings-field__label">
        {label}
        {description && <span className="settings-field__desc">{description}</span>}
      </span>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => { if (!disabled) onChange(e.target.checked); }}
        aria-label={label}
      />
    </label>
  );
}

interface NumberFieldProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  onChange: (v: number) => void;
  description?: string;
}

function NumberField({ label, value, min, max, onChange, description }: NumberFieldProps): React.JSX.Element {
  return (
    <label className="settings-field">
      <span className="settings-field__label">
        {label}
        {description && <span className="settings-field__desc">{description}</span>}
      </span>
      <input
        type="number"
        className="settings-input"
        value={value}
        min={min}
        max={max}
        onChange={(e) => { onChange(Number(e.target.value)); }}
        aria-label={label}
      />
    </label>
  );
}

interface TextFieldProps {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  description?: string;
}

function TextField({ label, value, onChange, placeholder, description }: TextFieldProps): React.JSX.Element {
  return (
    <label className="settings-field">
      <span className="settings-field__label">
        {label}
        {description && <span className="settings-field__desc">{description}</span>}
      </span>
      <input
        type="text"
        className="settings-input"
        value={value}
        placeholder={placeholder}
        onChange={(e) => { onChange(e.target.value); }}
        aria-label={label}
      />
    </label>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

const DEFAULT_SETTINGS: CaptureSettings = {
  maxTextBodyBytes: 2_000_000,
  preserveLogAcrossNavigations: true,
  captureResponseBodies: true,
  captureRequestPostData: true,
  redactSecrets: true,
  allowPrivateNetworkTargets: false,
  allowedDomains: [],
  blockedDomains: [],
};

const DEFAULT_LLM: LlmDisplayConfig = {
  provider: '',
  model: '',
  apiKeyEnvName: 'LLM_API_KEY',
};

export function SettingsPanel(): React.JSX.Element {
  const [settings, setSettings] = useState<CaptureSettings>(DEFAULT_SETTINGS);
  const [llm, setLlm] = useState<LlmDisplayConfig>(DEFAULT_LLM);
  const [savedSettings, setSavedSettings] = useState<CaptureSettings>(DEFAULT_SETTINGS);
  const [cards, setCards] = useState<Record<CardId, CardState>>({
    capture:  { open: true,  dirty: false },
    security: { open: false, dirty: false },
    browser:  { open: false, dirty: false },
    llm:      { open: false, dirty: false },
  });
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

  useEffect(() => {
    window.debuggerApp.config.get().then((res) => {
      if (res.ok) {
        setSettings(res.value);
        setSavedSettings(res.value);
      }
    }).catch(() => { /* ignore */ });
  }, []);

  const toggleCard = useCallback((id: CardId): void => {
    setCards((prev) => ({
      ...prev,
      [id]: { ...prev[id], open: !prev[id].open },
    }));
  }, []);

  const markDirty = useCallback((id: CardId): void => {
    setCards((prev) => ({
      ...prev,
      [id]: { ...prev[id], dirty: true },
    }));
  }, []);

  const saveCard = useCallback((id: CardId): void => {
    const patch: Partial<CaptureSettings> = {};

    if (id === 'capture') {
      patch.maxTextBodyBytes = settings.maxTextBodyBytes;
      patch.captureRequestPostData = settings.captureRequestPostData;
      patch.captureResponseBodies = settings.captureResponseBodies;
      patch.redactSecrets = settings.redactSecrets;
      patch.preserveLogAcrossNavigations = settings.preserveLogAcrossNavigations;
    } else if (id === 'security') {
      patch.allowPrivateNetworkTargets = settings.allowPrivateNetworkTargets;
      patch.allowedDomains = settings.allowedDomains;
      patch.blockedDomains = settings.blockedDomains;
    }

    if (id === 'llm') {
      // LLM config is display-only in renderer; no real patch needed here
      setCards((prev) => ({ ...prev, llm: { ...prev.llm, dirty: false } }));
      setSaveMsg('LLM settings noted (set env vars to apply)');
      setTimeout(() => { setSaveMsg(null); }, 3000);
      return;
    }

    window.debuggerApp.config.set({ settings: patch }).then((res) => {
      if (res.ok) {
        setSavedSettings(res.value);
        setSettings(res.value);
        setCards((prev) => ({ ...prev, [id]: { ...prev[id], dirty: false } }));
        setSaveMsg('Saved');
        setTimeout(() => { setSaveMsg(null); }, 2000);
      }
    }).catch(() => { /* ignore */ });
  }, [settings]);

  const patchSettings = useCallback((cardId: CardId, patch: Partial<CaptureSettings>): void => {
    setSettings((prev) => ({ ...prev, ...patch }));
    markDirty(cardId);
  }, [markDirty]);

  const isDirtyCapture = savedSettings.maxTextBodyBytes !== settings.maxTextBodyBytes ||
    savedSettings.captureRequestPostData !== settings.captureRequestPostData ||
    savedSettings.captureResponseBodies !== settings.captureResponseBodies ||
    savedSettings.redactSecrets !== settings.redactSecrets ||
    savedSettings.preserveLogAcrossNavigations !== settings.preserveLogAcrossNavigations;

  const isDirtySecurity = savedSettings.allowPrivateNetworkTargets !== settings.allowPrivateNetworkTargets ||
    JSON.stringify(savedSettings.allowedDomains) !== JSON.stringify(settings.allowedDomains);

  return (
    <div className="settings-panel">
      {saveMsg && <div className="settings-save-toast" role="status">{saveMsg}</div>}

      {/* Capture */}
      <SettingsCard
        id="capture"
        title="Capture"
        cardState={cards.capture}
        onToggle={() => { toggleCard('capture'); }}
        dirty={isDirtyCapture}
        onSave={() => { saveCard('capture'); }}
      >
        <NumberField
          label="Max body bytes"
          value={settings.maxTextBodyBytes}
          min={0}
          onChange={(v) => { patchSettings('capture', { maxTextBodyBytes: v }); }}
          description="Max bytes captured per response body"
        />
        <ToggleField
          label="Capture request POST data"
          checked={settings.captureRequestPostData}
          onChange={(v) => { patchSettings('capture', { captureRequestPostData: v }); }}
        />
        <ToggleField
          label="Capture response bodies"
          checked={settings.captureResponseBodies}
          onChange={(v) => { patchSettings('capture', { captureResponseBodies: v }); }}
        />
        <ToggleField
          label="Redact secrets"
          checked={settings.redactSecrets}
          onChange={(v) => { patchSettings('capture', { redactSecrets: v }); }}
          description="Mask authorization headers, tokens, cookies"
        />
        <ToggleField
          label="Preserve log across navigations"
          checked={settings.preserveLogAcrossNavigations}
          onChange={(v) => { patchSettings('capture', { preserveLogAcrossNavigations: v }); }}
        />
      </SettingsCard>

      {/* Security */}
      <SettingsCard
        id="security"
        title="Security"
        cardState={cards.security}
        onToggle={() => { toggleCard('security'); }}
        dirty={isDirtySecurity}
        onSave={() => { saveCard('security'); }}
      >
        <ToggleField
          label="Content boundaries"
          checked={true}
          disabled={true}
          onChange={() => { /* always on */ }}
          description="Always wraps page-derived content with untrusted marker (required)"
        />
        <ToggleField
          label="Allow private network targets"
          checked={settings.allowPrivateNetworkTargets}
          onChange={(v) => { patchSettings('security', { allowPrivateNetworkTargets: v }); }}
          description="Allow navigating to localhost / RFC1918 addresses"
        />
        <label className="settings-field settings-field--block">
          <span className="settings-field__label">
            Allowed domains
            <span className="settings-field__desc">One domain per line. Empty = allow all.</span>
          </span>
          <textarea
            className="settings-textarea"
            rows={4}
            value={(settings.allowedDomains ?? []).join('\n')}
            onChange={(e) => {
              const domains = e.target.value.split('\n').map((d) => d.trim()).filter(Boolean);
              patchSettings('security', { allowedDomains: domains });
            }}
            aria-label="Allowed domains"
            placeholder="example.com&#10;api.example.com"
          />
        </label>
      </SettingsCard>

      {/* Browser */}
      <SettingsCard
        id="browser"
        title="Browser"
        cardState={cards.browser}
        onToggle={() => { toggleCard('browser'); }}
        dirty={cards.browser.dirty}
        onSave={() => { saveCard('browser'); }}
      >
        <p className="detail-empty" style={{ padding: '8px 0' }}>
          Browser settings (viewport, userAgent, timeout) are configured via env or config file. Live editing coming in a later phase.
        </p>
      </SettingsCard>

      {/* LLM */}
      <SettingsCard
        id="llm"
        title="LLM"
        cardState={cards.llm}
        onToggle={() => { toggleCard('llm'); }}
        dirty={cards.llm.dirty}
        onSave={() => { saveCard('llm'); }}
      >
        <TextField
          label="Provider"
          value={llm.provider}
          placeholder="anthropic / openai"
          onChange={(v) => { setLlm((p) => ({ ...p, provider: v })); markDirty('llm'); }}
          description="Set LLM_PROVIDER env var"
        />
        <TextField
          label="Model"
          value={llm.model}
          placeholder="claude-3-5-sonnet-latest"
          onChange={(v) => { setLlm((p) => ({ ...p, model: v })); markDirty('llm'); }}
          description="Set LLM_MODEL env var"
        />
        <TextField
          label="API key env var name"
          value={llm.apiKeyEnvName}
          placeholder="LLM_API_KEY"
          onChange={(v) => { setLlm((p) => ({ ...p, apiKeyEnvName: v })); markDirty('llm'); }}
          description="Name of the environment variable that holds the key (not the key itself)"
        />
        <div className="settings-field">
          <span className="settings-field__label">Key present</span>
          <span className="settings-env-status settings-env-status--unknown">unknown (check env)</span>
        </div>
      </SettingsCard>
    </div>
  );
}
