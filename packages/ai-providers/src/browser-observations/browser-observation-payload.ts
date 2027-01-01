import { toStringArray } from "../transport/model-response-values";
import {
  BrowserVisualObservationSchema,
  BrowserVisualObservationSetSchema,
  type AgentProviderStatus,
  type BrowserVisualAnalysisInput,
  type BrowserVisualObservation,
  type BrowserVisualObservationSet,
  type BrowserVisualQuestionContext,
} from "@nestor/contracts";

export function uniqueBy<T>(
  values: readonly T[],
  getKey: (value: T) => string,
): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];

  for (const value of values) {
    const key = getKey(value);
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    unique.push(value);
  }

  return unique;
}

export function visualObservationKey(value: BrowserVisualObservation): string {
  return [
    value.id,
    value.kind,
    value.label,
    value.description,
    value.relatedText ?? "",
  ].join("\u0000");
}

export function visualQuestionContextKey(
  value: BrowserVisualQuestionContext,
): string {
  return [
    value.id,
    value.snapshotId,
    value.observationSetId,
    value.promptHint,
    value.fieldKindHint ?? "",
  ].join("\u0000");
}

export function createObservationSetId(snapshotId: string): string {
  return `visual_observation_${snapshotId.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
}

function createQuestionContextId(input: {
  snapshotId: string;
  observationSetId: string;
  index: number;
}): string {
  return `visual_question_${input.snapshotId.replace(/[^a-zA-Z0-9_-]/g, "_")}_${input.observationSetId.replace(/[^a-zA-Z0-9_-]/g, "_")}_${input.index + 1}`;
}

function normalizeObservationKind(
  value: unknown,
): BrowserVisualObservation["kind"] {
  if (typeof value !== "string") return "uncertainty";
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  const aliases: Record<string, BrowserVisualObservation["kind"]> = {
    application_data: "field_control",
    control: "visible_control",
    page: "uncertainty",
    submit_control: "button_state",
  };
  return (
    aliases[normalized] ??
    ([
      "blocker",
      "visible_control",
      "job_card_clue",
      "apply_path_clue",
      "field_control",
      "validation_error",
      "button_state",
      "upload_control",
      "question_context",
      "recovery_note",
      "uncertainty",
    ].includes(normalized)
      ? (normalized as BrowserVisualObservation["kind"])
      : "uncertainty")
  );
}

function normalizeObservationSeverity(
  value: unknown,
): BrowserVisualObservation["severity"] {
  if (value === "critical" || value === "warning" || value === "info") {
    return value;
  }
  if (value === "blocking" || value === "error" || value === "high") {
    return "critical";
  }
  if (value === "warn" || value === "medium") return "warning";
  return "info";
}

function normalizeObservations(
  value: unknown,
  snapshotId: string,
): BrowserVisualObservation[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const candidate = entry as Record<string, unknown>;
    const label =
      typeof candidate.label === "string" ? candidate.label.trim() : "";
    const description =
      typeof candidate.description === "string"
        ? candidate.description.trim()
        : "";
    if (!label || !description) return [];
    const parsed = BrowserVisualObservationSchema.safeParse({
      ...candidate,
      id:
        typeof candidate.id === "string" && candidate.id.trim()
          ? candidate.id.trim()
          : `visual_observation_${snapshotId.replace(/[^a-zA-Z0-9_-]/g, "_")}_${index + 1}`,
      kind: normalizeObservationKind(candidate.kind),
      severity: normalizeObservationSeverity(candidate.severity),
    });
    return parsed.success ? [parsed.data] : [];
  });
}

function normalizeQuestionContexts(
  value: unknown,
  base: { snapshotId: string; observationSetId: string },
): unknown[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return [];
    }

    const candidate = entry as Record<string, unknown>;

    return [
      {
        ...candidate,
        id:
          typeof candidate.id === "string" && candidate.id.trim()
            ? candidate.id.trim()
            : createQuestionContextId({ ...base, index }),
        snapshotId: base.snapshotId,
        observationSetId: base.observationSetId,
      },
    ];
  });
}

export function normalizeVisualPayload(input: {
  rawPayload: unknown;
  analysisInput: BrowserVisualAnalysisInput;
  status: AgentProviderStatus;
}): BrowserVisualObservationSet {
  const payload =
    input.rawPayload &&
    typeof input.rawPayload === "object" &&
    !Array.isArray(input.rawPayload)
      ? (input.rawPayload as Record<string, unknown>)
      : {};
  const base = {
    id:
      typeof payload.id === "string" && payload.id.trim()
        ? payload.id.trim()
        : createObservationSetId(input.analysisInput.snapshot.id),
    snapshotId: input.analysisInput.snapshot.id,
    observedAt: new Date().toISOString(),
    url: input.analysisInput.snapshot.url,
    purpose: input.analysisInput.snapshot.purpose,
    providerKind: input.status.kind,
    providerLabel: input.status.label,
  };
  const observationSetId = base.id;
  const normalized = {
    ...payload,
    ...base,
    summary:
      typeof payload.summary === "string" && payload.summary.trim()
        ? payload.summary.trim()
        : null,
    blockers: toStringArray(payload.blockers),
    visibleControls: toStringArray(payload.visibleControls),
    jobCardClues: toStringArray(payload.jobCardClues),
    applyPathClues: toStringArray(payload.applyPathClues),
    fieldControls: toStringArray(payload.fieldControls),
    validationErrors: toStringArray(payload.validationErrors),
    buttonStates: toStringArray(payload.buttonStates),
    recoveryNotes: toStringArray(payload.recoveryNotes),
    uncertainty: toStringArray(payload.uncertainty),
    observations: normalizeObservations(
      payload.observations,
      input.analysisInput.snapshot.id,
    ),
    questionContexts: normalizeQuestionContexts(payload.questionContexts, {
      snapshotId: input.analysisInput.snapshot.id,
      observationSetId,
    }),
    reconciliations: [],
    rejectedOutputReasons: toStringArray(payload.rejectedOutputReasons),
  };

  const parsed = BrowserVisualObservationSetSchema.safeParse(normalized);
  if (parsed.success) {
    return parsed.data;
  }

  const rejectedOutputReasons = parsed.error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "root";
    return `${path}: ${issue.message}`;
  });

  // Targeted stripping: only null/empty the specific top-level fields that failed validation.
  const recovery: Record<string, unknown> = { ...normalized };
  const clearedKeys = new Set<string>();
  for (const issue of parsed.error.issues) {
    const topKey = issue.path[0];
    if (typeof topKey === "string" && !clearedKeys.has(topKey)) {
      clearedKeys.add(topKey);
      const current = recovery[topKey];
      recovery[topKey] = Array.isArray(current) ? [] : null;
    }
  }

  return BrowserVisualObservationSetSchema.parse({
    ...recovery,
    rejectedOutputReasons,
    uncertainty: [
      ...toStringArray((recovery as { uncertainty?: unknown }).uncertainty),
      "The browser visual provider returned output that did not satisfy the safe observation schema.",
    ],
  });
}

export interface BrowserVisualAnalysisProvider {
  getStatus(): AgentProviderStatus;
  analyzeBrowserVisualSnapshot(
    input: BrowserVisualAnalysisInput,
  ): Promise<BrowserVisualObservationSet>;
}
