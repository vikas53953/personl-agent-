import type { Proposal, ProposalKind, Store } from '../store.js';
import type { ReminderPayload } from './proposal.js';

/**
 * What runs a proposal once the owner tapped Approve. The approval module calls it
 * only with a proposal it has moved to `executing` and whose hash still matches, and
 * only with the stored payload: the model is never asked between the tap and the run.
 *
 * S2 law 6: this is the only module that may make a Google request that is not a GET.
 * The mail and event executors come in the next PRs (build order 3 and 4); until then
 * only the reminder one is registered and a mail or event proposal cannot be approved.
 */
export type ExecResult =
  /** It went out. `at` is when, for the done text. */
  | { ok: true; at: Date }
  /** Refused or failed; nothing went out. `google` gives the failure text, `not-connected` the reconnect text. */
  | { ok: false; why: 'google' | 'not-connected' };

export interface Executor {
  readonly kind: ProposalKind;
  run(p: Proposal, payload: unknown, now: Date): Promise<ExecResult>;
}

/** Sets the reminder exactly as the card showed it. */
export class ReminderExecutor implements Executor {
  readonly kind = 'reminder' as const;
  constructor(private store: Store) {}
  async run(_p: Proposal, payload: unknown, now: Date): Promise<ExecResult> {
    const r = payload as ReminderPayload;
    this.store.addJob(new Date(r.at), r.repeat, r.text, r.urgent);
    return { ok: true, at: now };
  }
}

export class Executors {
  private byKind = new Map<ProposalKind, Executor>();
  register(e: Executor): this {
    this.byKind.set(e.kind, e);
    return this;
  }
  get(kind: ProposalKind): Executor | undefined {
    return this.byKind.get(kind);
  }
}
