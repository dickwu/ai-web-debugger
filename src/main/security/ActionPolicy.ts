/**
 * ActionPolicy — classifies tool calls into allow/confirm/deny buckets.
 * Spec §18.9.
 *
 * Default policy:
 *   allow:   navigate, snapshot, get, wait, dialog
 *   confirm: click, fill, interact, eval-readonly
 *   deny:    eval, network, state, download, upload
 */

export type ActionCategory =
  | 'navigate'
  | 'snapshot'
  | 'get'
  | 'wait'
  | 'click'
  | 'fill'
  | 'interact'
  | 'eval'
  | 'eval-readonly'
  | 'network'
  | 'state'
  | 'download'
  | 'upload'
  | 'dialog';

export type PolicyDecision = 'allow' | 'confirm' | 'deny';

export interface ActionPolicyConfig {
  allow?: ActionCategory[];
  confirm?: ActionCategory[];
  deny?: ActionCategory[];
}

const DEFAULT_ALLOW: ReadonlySet<ActionCategory> = new Set<ActionCategory>([
  'navigate',
  'snapshot',
  'get',
  'wait',
  'dialog',
]);

const DEFAULT_CONFIRM: ReadonlySet<ActionCategory> = new Set<ActionCategory>([
  'click',
  'fill',
  'interact',
  'eval-readonly',
]);

const DEFAULT_DENY: ReadonlySet<ActionCategory> = new Set<ActionCategory>([
  'eval',
  'network',
  'state',
  'download',
  'upload',
]);

export class ActionPolicy {
  private readonly allowSet: ReadonlySet<ActionCategory>;
  private readonly confirmSet: ReadonlySet<ActionCategory>;
  private readonly denySet: ReadonlySet<ActionCategory>;

  constructor(config?: ActionPolicyConfig) {
    if (config) {
      this.allowSet = new Set(config.allow ?? [...DEFAULT_ALLOW]);
      this.confirmSet = new Set(config.confirm ?? [...DEFAULT_CONFIRM]);
      this.denySet = new Set(config.deny ?? [...DEFAULT_DENY]);
    } else {
      this.allowSet = DEFAULT_ALLOW;
      this.confirmSet = DEFAULT_CONFIRM;
      this.denySet = DEFAULT_DENY;
    }
  }

  /**
   * Evaluate a category.
   * Precedence: deny > confirm > allow > confirm (default for unknown).
   */
  evaluate(category: ActionCategory, _ctx?: unknown): PolicyDecision {
    if (this.denySet.has(category)) return 'deny';
    if (this.confirmSet.has(category)) return 'confirm';
    if (this.allowSet.has(category)) return 'allow';
    // Unknown categories default to confirm (safe).
    return 'confirm';
  }
}
