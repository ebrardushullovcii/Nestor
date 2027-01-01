import {
  ResumeImportJsonValueSchema,
  type ResumeImportJsonValue,
} from "@nestor/contracts";
import {
  truncateMiddle,
  matchesPathSuffix,
  stringLimitForPath,
  arrayLimitForPath,
  shouldDropKey,
} from "./payload-compaction-limits";
import {
  type CompactionAttemptContext,
  compactGroundingEvidenceItems,
  withGroundingEvidenceCompactionMetadata,
} from "./grounding-evidence-compaction";

const DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS = 196_000;

const APPROX_CHARS_PER_TOKEN = 3;

const INPUT_BUDGET_RATIO = 0.72;

const MIN_USER_PAYLOAD_CHARS = 8_000;

export type OpenAiCompatibleJsonOperation =
  | "extractProfileFromResume"
  | "extractResumeImportStage"
  | "adjudicateResumeImportCandidates"
  | "createResumeDraft"
  | "reviseResumeDraft"
  | "reviseCandidateProfile"
  | "tailorResume"
  | "assessJobFit"
  | "judgeJobFits"
  | "checkResumeClaims"
  | "extractJobsFromPage";

function estimateSerializedLength(value: unknown): number {
  try {
    return JSON.stringify(value).length;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

function compactValue(
  value: ResumeImportJsonValue,
  path: readonly string[],
  level: number,
  context: CompactionAttemptContext,
): ResumeImportJsonValue {
  if (typeof value === "string") {
    return truncateMiddle(value, stringLimitForPath(path, level));
  }

  if (Array.isArray(value)) {
    if (matchesPathSuffix(path, ["groundingEvidence", "items"])) {
      return compactGroundingEvidenceItems(
        value,
        path,
        level,
        context,
        compactValue,
      );
    }

    const limited = value.slice(0, arrayLimitForPath(path, level, value));
    return limited.map((entry) => compactValue(entry, path, level, context));
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  const record = value as Record<string, ResumeImportJsonValue>;
  const nextRecord: Record<string, ResumeImportJsonValue> = {};

  for (const [key, nestedValue] of Object.entries(record)) {
    const nextPath = [...path, key];

    if (shouldDropKey(nextPath, level)) {
      continue;
    }

    nextRecord[key] = compactValue(nestedValue, nextPath, level, context);
  }

  return nextRecord;
}

function responseHeadroomTokensForOperation(
  operation: OpenAiCompatibleJsonOperation,
): number {
  switch (operation) {
    case "extractProfileFromResume":
    case "extractResumeImportStage":
    case "adjudicateResumeImportCandidates":
    case "createResumeDraft":
    case "tailorResume":
    case "judgeJobFits":
    case "checkResumeClaims":
      return 4_096;
    case "reviseResumeDraft":
    case "reviseCandidateProfile":
      return 2_048;
    case "assessJobFit":
    case "extractJobsFromPage":
      return 1_024;
  }
}

export function fitsOpenAiCompatibleUserPayload(input: {
  operation: OpenAiCompatibleJsonOperation;
  modelContextWindowTokens: number | null;
  systemPrompt: string;
  userPayload: unknown;
}): boolean {
  return (
    estimateSerializedLength(input.userPayload) <=
    computeUserPayloadCharBudget(input)
  );
}

function computeUserPayloadCharBudget(input: {
  operation: OpenAiCompatibleJsonOperation;
  modelContextWindowTokens: number | null;
  systemPrompt: string;
}): number {
  const modelContextWindowTokens =
    input.modelContextWindowTokens ?? DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS;
  const reservedOutputTokens = responseHeadroomTokensForOperation(
    input.operation,
  );
  const promptTokens = Math.ceil(
    input.systemPrompt.length / APPROX_CHARS_PER_TOKEN,
  );
  const availableInputTokens =
    Math.floor(modelContextWindowTokens * INPUT_BUDGET_RATIO) -
    reservedOutputTokens -
    promptTokens;

  if (availableInputTokens * APPROX_CHARS_PER_TOKEN < MIN_USER_PAYLOAD_CHARS) {
    throw new Error(
      `OpenAI-compatible request budget is too small for ${input.operation} after reserving prompt and response tokens.`,
    );
  }

  return availableInputTokens * APPROX_CHARS_PER_TOKEN;
}

const PRESIZED_OPERATIONS: ReadonlySet<OpenAiCompatibleJsonOperation> = new Set(
  ["extractJobsFromPage", "judgeJobFits", "checkResumeClaims", "assessJobFit"],
);

export function compactOpenAiCompatibleUserPayload(input: {
  operation: OpenAiCompatibleJsonOperation;
  modelContextWindowTokens: number | null;
  systemPrompt: string;
  userPayload: unknown;
  /** Supplied facts must fit intact; report an oversized request instead of dropping them. */
  preserveFullPayload?: boolean;
}): ResumeImportJsonValue {
  const parsedPayload = ResumeImportJsonValueSchema.safeParse(
    input.userPayload,
  );

  if (!parsedPayload.success) {
    throw new Error(
      `OpenAI-compatible payload for ${input.operation} must be JSON-serializable before compaction.`,
    );
  }

  const charBudget = computeUserPayloadCharBudget(input);
  const originalSize = estimateSerializedLength(parsedPayload.data);

  if (
    input.operation === "extractResumeImportStage" ||
    input.operation === "adjudicateResumeImportCandidates"
  ) {
    if (originalSize <= charBudget) return parsedPayload.data;
    throw new ResumeImportBudgetError(
      "Resume import must be chunked to fit the model input budget.",
    );
  }

  if (input.preserveFullPayload) {
    if (originalSize <= charBudget) return parsedPayload.data;
    throw new Error(
      `The complete context for ${input.operation} exceeds the model's input limit; no candidate facts or listing details were omitted.`,
    );
  }

  // Operations whose payload builders already size every list skip
  // normalization while within budget: the level-one array bounds would
  // otherwise drop the jobs, claims or evidence entries past the twelfth
  // that the call was built to send. Grounded resume generation requests
  // always normalize through the level-one field bounds so oversized
  // individual fields (for example a long targetJob description) stay lean
  // even when the total payload fits; candidate-safe evidence anchoring
  // engages only under omission pressure, and payloads already within every
  // level-one bound pass through unchanged.
  if (PRESIZED_OPERATIONS.has(input.operation) && originalSize <= charBudget) {
    return parsedPayload.data;
  }

  // A full assessment must read all supplied evidence. Report an oversized
  // request rather than silently removing requirements from its middle.
  if (input.operation === "assessJobFit") {
    throw new FullFitEvidenceBudgetError(
      "The full listing and profile exceed the model's input limit. The assessment could not be completed; your previous assessment was kept. Choose a model with a larger context window and try again.",
    );
  }

  for (const level of [1, 2, 3]) {
    const context: CompactionAttemptContext = {
      groundingEvidenceCompaction: null,
    };
    const compacted = withGroundingEvidenceCompactionMetadata(
      compactValue(parsedPayload.data, [], level, context),
      context,
    );

    if (estimateSerializedLength(compacted) <= charBudget) {
      return compacted;
    }
  }

  throw new Error(
    `OpenAI-compatible payload exceeds charBudget after compaction for ${input.operation}.`,
  );
}

/** A full read cannot omit supplied evidence to fit the model budget. */
export class FullFitEvidenceBudgetError extends Error {}

export class ResumeImportBudgetError extends Error {}
