import { createHash } from "node:crypto";
import {
  APPLY_REQUEST_TOOL_CALLS_RECORDED,
  type ApplyAgentTiming,
} from "@nestor/contracts";
import type { AgentLoopTurnEvent } from "@nestor/agent-runtime";
import { screenKey } from "../form-state/form-replay";
import type { ApplyExecutionOutcome } from "../actions/execution";
import type { ApplyFormObservation, ApplyProposal } from "../types";

const isFieldWrite = (proposal: ApplyProposal) =>
  proposal.tool === "type" ||
  proposal.tool === "select" ||
  proposal.tool === "set_checkbox";

/** The step a press left, by the site's step marker or, without one, its fields. */
function formStepIdentity(observation: ApplyFormObservation): string {
  return JSON.stringify({
    url: observation.url,
    step: observation.step,
    controls:
      observation.step.label !== null || observation.step.index !== null
        ? undefined
        : observation.controls.map(
            ({ ref, kind, label, groupLabel, visible }) => ({
              ref,
              kind,
              label,
              groupLabel,
              visible,
            }),
          ),
  });
}

/** A short one-way fingerprint of the page address (no query) and step. */
export function applyPageStepHash(observation: ApplyFormObservation): string {
  return createHash("sha256")
    .update(screenKey(observation))
    .digest("hex")
    .slice(0, 16);
}

let nextProfileId = 0;

/** Where one application's time goes: the model, the page and the tools. */
export class ApplyClock {
  readonly startedAt: number;
  readonly profileId = ++nextProfileId;
  lastObservation: string | undefined;
  modelCall = 0;
  readonly timing: ApplyAgentTiming = {
    totalMs: 0,
    modelMs: 0,
    modelTurns: 0,
    auxiliaryModelMs: 0,
    auxiliaryModelCalls: 0,
    transportCalls: 0,
    transportRetries: 0,
    tokenUsage: {
      reportedCalls: 0,
      unreportedCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      reasoningTokens: 0,
    },
    questionReadingCalls: 0,
    questionReadingMs: 0,
    answerCheckCalls: 0,
    answerCheckMs: 0,
    toolMs: 0,
    pageReadMs: 0,
    pageReads: 0,
    writeMs: 0,
    uploadMs: 0,
    longestSteps: [],
    requests: [],
  };
  observationChars = 0;
  pageStepHash: string | undefined;
  readonly answerSources: Array<{
    storedFactFills: number;
    answersWaited: number;
  }> = [];
  readonly activeTools = new Map<
    object,
    {
      startedAt: number;
      name: string;
      key: "pageReadMs" | "writeMs" | "uploadMs";
    }
  >();
  readonly activeModels = new Map<
    object,
    { startedAt: number; loop: boolean; kind: "question" | "answer" | "other" }
  >();

  constructor(readonly now: () => Date) {
    this.startedAt = this.now().getTime();
  }
}

export function writeProfile(
  clock: ApplyClock,
  event: string,
  data: Record<string, unknown>,
) {
  if (process.env.NESTOR_APPLY_PROFILE === "1")
    console.info(
      "[apply-profile]",
      JSON.stringify({
        application: clock.profileId,
        event,
        elapsedMs: Math.max(0, clock.now().getTime() - clock.startedAt),
        ...data,
      }),
    );
}

/** Adds one to a counter of the request (model turn) now being carried out. */
export function countOnTurn(
  clock: ApplyClock,
  field:
    | "fieldsAttempted"
    | "fieldsFilled"
    | "storedFactFills"
    | "answersWaited"
    | "stepsAdvanced",
) {
  const request = clock.timing.requests.at(-1);
  if (request) request[field] = (request[field] ?? 0) + 1;
}

export function storedFactFilled(clock: ApplyClock) {
  const counts = clock.answerSources.at(-1);
  if (counts) counts.storedFactFills += 1;
  countOnTurn(clock, "storedFactFills");
}

export function noteLongStep(
  clock: ApplyClock,
  toolName: string,
  durationMs: number,
) {
  clock.timing.longestSteps = [
    ...clock.timing.longestSteps,
    { toolName, durationMs },
  ]
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, 5);
}

export async function measureStep<T>(
  clock: ApplyClock,
  name: string,
  key: "pageReadMs" | "writeMs" | "uploadMs",
  work: () => Promise<T>,
): Promise<T> {
  const start = clock.now().getTime();
  const activeKey = {};
  clock.activeTools.set(activeKey, { startedAt: start, name, key });
  if (key === "pageReadMs") clock.timing.pageReads += 1;
  try {
    return await work();
  } finally {
    const duration = Math.max(0, clock.now().getTime() - start);
    clock.activeTools.delete(activeKey);
    clock.timing[key] += duration;
    writeProfile(clock, "hands", { purpose: name, durationMs: duration });
  }
}

export function setObservationChars(clock: ApplyClock, chars: number) {
  clock.observationChars = chars;
}

export function setTimedPage(
  clock: ApplyClock,
  observation: ApplyFormObservation,
) {
  clock.pageStepHash = applyPageStepHash(observation);
}

export function onTurnEvent(clock: ApplyClock, event: AgentLoopTurnEvent) {
  const request = clock.timing.requests.at(-1);
  if (!request) return;
  if (event.type === "reconnected") request.reconnected = true;
  else if (event.type === "no_tool_reply") request.noToolReply = true;
  else {
    const names = (request.toolNames ??= []);
    const statuses = (request.toolStatuses ??= []);
    if (names.length < APPLY_REQUEST_TOOL_CALLS_RECORDED) {
      names.push(event.toolName.slice(0, 100) || "unnamed");
      statuses.push(event.status);
    }
    if (event.status === "not_attempted")
      request.unattemptedCount = (request.unattemptedCount ?? 0) + 1;
  }
}

/** Entries inside one batched call that never ran. */
export function onEntriesNotAttempted(clock: ApplyClock, count: number) {
  const request = clock.timing.requests.at(-1);
  if (request && count > 0)
    request.unattemptedCount = (request.unattemptedCount ?? 0) + count;
}

export function onStepAdvanced(clock: ApplyClock) {
  return countOnTurn(clock, "stepsAdvanced");
}

// Confirmation can arrive on a later observation. Credit the request
// which selected the file, even when the model has since called finish.
export function trackUpload(clock: ApplyClock) {
  const request = clock.timing.requests.at(-1);
  return () => {
    if (request) request.uploadsAttached = (request.uploadsAttached ?? 0) + 1;
  };
}

export function onStoredFactFilled(clock: ApplyClock) {
  return storedFactFilled(clock);
}

export function onAnswerWaited(clock: ApplyClock) {
  const counts = clock.answerSources.at(-1);
  if (counts) counts.answersWaited += 1;
  countOnTurn(clock, "answersWaited");
}

export function answerSourcesPerTurn(clock: ApplyClock) {
  return clock.answerSources.map((counts) => ({ ...counts }));
}

export function onFieldAttempt(clock: ApplyClock) {
  return countOnTurn(clock, "fieldsAttempted");
}

export function onFieldFilled(clock: ApplyClock) {
  return countOnTurn(clock, "fieldsFilled");
}

/**
 * One browser operation, from a single tool call or a fill_fields entry,
 * is about to run. Pair with `onProposalOutcome`.
 */
export function onProposalStart(clock: ApplyClock, proposal: ApplyProposal) {
  if (isFieldWrite(proposal)) countOnTurn(clock, "fieldsAttempted");
}

/** Counts what one browser operation achieved for the current request. */
export function onProposalOutcome(
  clock: ApplyClock,
  proposal: ApplyProposal,
  before: ApplyFormObservation,
  outcome: ApplyExecutionOutcome,
) {
  // A write that lands on a clickable ref, a verification code or a picker
  // search reports "moved"; it still went through.
  if (
    isFieldWrite(proposal) &&
    (outcome.kind === "filled" || outcome.kind === "moved")
  ) {
    countOnTurn(clock, "fieldsFilled");
    if (
      outcome.kind === "filled" &&
      outcome.filled.answer.sourceKind !== "generated"
    )
      storedFactFilled(clock);
  }
  if (
    proposal.tool === "click" &&
    outcome.kind === "moved" &&
    before.actions.some(
      (action) => action.ref === proposal.ref && action.kind === "advance",
    ) &&
    formStepIdentity(before) !== formStepIdentity(outcome.observation)
  )
    countOnTurn(clock, "stepsAdvanced");
}

export function onToolTiming(
  clock: ApplyClock,
  {
    toolName,
    durationMs,
  }: {
    toolName: string;
    durationMs: number;
  },
) {
  clock.timing.toolMs += durationMs;
  noteLongStep(clock, toolName, durationMs);
}

export function timingSnapshot(clock: ApplyClock): ApplyAgentTiming {
  const current = clock.now().getTime();
  const active = [...clock.activeModels.values()];
  const pendingTools = [...clock.activeTools.values()];
  const pendingMs = (key: "pageReadMs" | "writeMs" | "uploadMs") =>
    pendingTools
      .filter((tool) => tool.key === key)
      .reduce((sum, tool) => sum + Math.max(0, current - tool.startedAt), 0);
  return {
    ...clock.timing,
    tokenUsage: {
      ...clock.timing.tokenUsage!,
      ...(clock.timing.tokenUsage?.estimated
        ? { estimated: { ...clock.timing.tokenUsage.estimated } }
        : {}),
    },
    totalMs: Math.max(0, current - clock.startedAt),
    modelMs:
      clock.timing.modelMs +
      active
        .filter((call) => call.loop)
        .reduce((sum, call) => sum + Math.max(0, current - call.startedAt), 0),
    auxiliaryModelMs:
      clock.timing.auxiliaryModelMs +
      active
        .filter((call) => !call.loop)
        .reduce((sum, call) => sum + Math.max(0, current - call.startedAt), 0),
    questionReadingMs:
      clock.timing.questionReadingMs! +
      active
        .filter((call) => call.kind === "question")
        .reduce((sum, call) => sum + Math.max(0, current - call.startedAt), 0),
    answerCheckMs:
      clock.timing.answerCheckMs! +
      active
        .filter((call) => call.kind === "answer")
        .reduce((sum, call) => sum + Math.max(0, current - call.startedAt), 0),
    pageReadMs: clock.timing.pageReadMs + pendingMs("pageReadMs"),
    writeMs: clock.timing.writeMs + pendingMs("writeMs"),
    uploadMs: clock.timing.uploadMs + pendingMs("uploadMs"),
    // Record owning tool spans once, rather than their nested reads again.
    longestSteps: [...clock.timing.longestSteps],
    requests: clock.timing.requests.slice(0, 1000).map((request) => ({
      ...request,
      ...(request.toolNames ? { toolNames: [...request.toolNames] } : {}),
      ...(request.toolStatuses
        ? { toolStatuses: [...request.toolStatuses] }
        : {}),
    })),
  };
}

/** Only sizes, counts and durations are retained, never page or candidate text. */
export function createApplyTiming(now: () => Date): ApplyClock {
  return new ApplyClock(now);
}
