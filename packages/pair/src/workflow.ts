import { ArtifactKindSchema } from "@ryansaxe/pair-protocol";
import { z } from "zod";

export const SessionPhaseSchema = z.enum(["iterate", "plan", "build"]);
export type SessionPhase = z.infer<typeof SessionPhaseSchema>;

export const SendIntentSchema = z.enum([
  "keep-iterating",
  "write-plan",
  "build",
  "update-plan",
  "back-to-iterating",
  "build-from-plan",
  "keep-building",
]);
export type SendIntent = z.infer<typeof SendIntentSchema>;

export interface PhaseSendIntentOption {
  readonly id: SendIntent;
  readonly label: string;
  readonly description: string;
  readonly isDefault: boolean;
}

const PHASE_INTENTS: Readonly<
  Record<SessionPhase, readonly PhaseSendIntentOption[]>
> = {
  iterate: [
    {
      id: "keep-iterating",
      label: "Keep iterating",
      description: "Continue exploring options in the next round.",
      isDefault: true,
    },
    {
      id: "write-plan",
      label: "Write a plan",
      description:
        "Distill a self-contained Plan snapshot with no open choices.",
      isDefault: false,
    },
    {
      id: "build",
      label: "Build",
      description: "Build the current agreed scope and apply your notes.",
      isDefault: false,
    },
  ],
  plan: [
    {
      id: "update-plan",
      label: "Update plan",
      description:
        "Publish a complete revised Plan snapshot with your changes.",
      isDefault: true,
    },
    {
      id: "back-to-iterating",
      label: "Back to iterating",
      description: "Return to discovery rounds to explore open questions.",
      isDefault: false,
    },
    {
      id: "build-from-plan",
      label: "Build from plan",
      description: "Approve this Plan snapshot and start building.",
      isDefault: false,
    },
  ],
  build: [
    {
      id: "keep-building",
      label: "Keep building",
      description: "Apply your feedback and continue building.",
      isDefault: true,
    },
    {
      id: "back-to-iterating",
      label: "Back to iterating",
      description: "Pause building to rethink design or scope.",
      isDefault: false,
    },
    {
      id: "write-plan",
      label: "Write a plan",
      description: "Distill an updated Plan snapshot before further edits.",
      isDefault: false,
    },
  ],
};

export function getPhaseSendIntents(
  phase: SessionPhase,
): readonly PhaseSendIntentOption[] {
  return PHASE_INTENTS[phase];
}

export const PlanPageSnapshotSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  kind: ArtifactKindSchema,
  content: z.string().min(1),
});
export type PlanPageSnapshot = z.infer<typeof PlanPageSnapshotSchema>;

export const PlanBundleSchema = z.object({
  collectionId: z.string().min(1),
  title: z.string().min(1),
  round: z.number().int().positive(),
  agreedHtml: z.string().min(1),
  pages: z.array(PlanPageSnapshotSchema).min(1),
  openDecisionCount: z.literal(0),
  generatedAt: z.string().datetime(),
});
export type PlanBundle = z.infer<typeof PlanBundleSchema>;
