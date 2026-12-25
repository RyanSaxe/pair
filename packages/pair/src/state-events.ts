import type { AgentLease } from "@ryansaxe/pair-protocol";
import { PairSessionSchema } from "./session-types.ts";
import type {
  CreateAgreedInput,
  CreateProposalInput,
  CreateRoundInput,
  CreateWorkItemInput,
  PairProposal,
  PairSession,
  ProposalActionInput,
  UpdatePhaseInput,
  UpsertPageInput,
  UpsertProposalInput,
} from "./session-types.ts";

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function assertSafeSessionId(raw: string, label: string): string {
  if (!SAFE_ID_RE.test(raw)) throw new Error(`Invalid ${label}: "${raw}".`);
  return raw;
}

export type PairSyncScope =
  | { readonly kind: "none" }
  | { readonly kind: "lease_only" }
  | { readonly kind: "collection" }
  | { readonly kind: "agreed" }
  | { readonly kind: "page"; readonly pageId: string }
  | { readonly kind: "work"; readonly notificationId?: string }
  | { readonly kind: "notification"; readonly notificationId: string }
  | { readonly kind: "full" };

interface Stamped {
  readonly timestamp: string;
}

/** Events that may open a new round freeze the previous round's inputs. */
interface RoundOpening extends Stamped {
  readonly previousRoundSnapshotInputs?: Record<string, unknown>;
}

interface PairStateEventPayloads {
  update_agreed: Stamped & { readonly input: CreateAgreedInput };
  update_meta: Stamped & {
    readonly patch: {
      readonly title?: string;
      readonly archived?: boolean;
      readonly lease?: AgentLease | null;
    };
  };
  create_round: RoundOpening & { readonly input: CreateRoundInput };
  upsert_page: RoundOpening & { readonly input: UpsertPageInput };
  update_phase: RoundOpening & { readonly input: UpdatePhaseInput };
  mark_pages_seen: {
    readonly round: number;
    readonly pages: Readonly<Record<string, number>>;
  };
  create_proposal: Stamped & {
    readonly input: CreateProposalInput;
    readonly id: string;
    readonly notificationId: string;
  };
  upsert_proposal: Stamped & {
    readonly input: UpsertProposalInput;
    readonly idIfCreated: string;
    readonly notificationIdIfCreated: string;
  };
  create_work_item: Stamped & {
    readonly input: CreateWorkItemInput;
    readonly id: string;
  };
  delete_saved_work_item: Stamped & { readonly proposalId: string };
  apply_proposal_action: Stamped & {
    readonly proposalId: string;
    readonly input: ProposalActionInput;
  };
  mark_notification_read: { readonly notificationId: string };
}

export type PairStateEventType = keyof PairStateEventPayloads;

export type PairStateEvent<T extends PairStateEventType = PairStateEventType> =
  { [K in T]: { readonly type: K } & PairStateEventPayloads[K] }[T];

export interface PairStateTransitionResult {
  readonly session: PairSession;
  readonly changed: boolean;
  readonly syncScope: PairSyncScope;
  readonly proposal?: PairProposal;
}

export type TransitionTable<T extends PairStateEventType> = {
  readonly [K in T]: (
    session: PairSession,
    event: PairStateEvent<K>,
  ) => PairStateTransitionResult;
};

export function changed(
  session: PairSession,
  patch: Partial<PairSession>,
  syncScope: PairSyncScope,
): PairStateTransitionResult {
  return {
    session: PairSessionSchema.parse({ ...session, ...patch }),
    changed: true,
    syncScope,
  };
}

export function unchanged(session: PairSession): PairStateTransitionResult {
  return { session, changed: false, syncScope: { kind: "none" } };
}
