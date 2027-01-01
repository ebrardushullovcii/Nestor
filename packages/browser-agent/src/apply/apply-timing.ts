import { createHash } from "node:crypto";
import {
  APPLY_REQUEST_TOOL_CALLS_RECORDED,
  type ApplyAgentTiming,
  type ModelTokenUsage,
} from "@nestor/contracts";
import type { AgentLoopTurnEvent } from "@nestor/agent-runtime";
import type { LLMClient } from "../agent/contracts";
import { screenKey } from "./form-replay";
import type { ApplyExecutionOutcome } from "./policy-executor";
import type {
  ApplyFormObservation,
  ApplyPageHands,
  ApplyProposal,
} from "./types";

const messageJsonCharsCache = new WeakMap<
  object,
  {
    content: unknown;
    toolCalls: unknown;
    continuation: unknown;
    images: unknown;
    chars: number;
  }
>();

function serializedMessagesChars(messages: readonly unknown[]): number {
  if (messages.length === 0) return 2;
  let total = 2 + (messages.length - 1);
  for (const message of messages) {
    if (message && typeof message === "object") {
      const record = message as Record<string, unknown>;
      const cached = messageJsonCharsCache.get(message);
      if (
        cached &&
        cached.content === record.content &&
        cached.toolCalls === record.toolCalls &&
        cached.continuation === record.continuation &&
        cached.images === record.images
      ) {
        total += cached.chars;
        continue;
      }
      const chars = JSON.stringify(message).length;
      messageJsonCharsCache.set(message, {
        content: record.content,
        toolCalls: record.toolCalls,
        continuation: record.continuation,
        images: record.images,
        chars,
      });
      total += chars;
    } else {
      total += JSON.stringify(message).length;
    }
  }
  return total;
}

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

/** Only sizes, counts and durations are retained, never page or candidate text. */
export function createApplyTiming(now: () => Date) {
  const startedAt = now().getTime();
  const profileId = ++nextProfileId;
  const profile = (event: string, data: Record<string, unknown>) => {
    if (process.env.NESTOR_APPLY_PROFILE === "1")
      console.info(
        "[apply-profile]",
        JSON.stringify({
          application: profileId,
          event,
          elapsedMs: Math.max(0, now().getTime() - startedAt),
          ...data,
        }),
      );
  };
  let lastObservation: string | undefined;
  let modelCall = 0;
  const timing: ApplyAgentTiming = {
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
  let observationChars = 0;
  let pageStepHash: string | undefined;
  const answerSources: Array<{
    storedFactFills: number;
    answersWaited: number;
  }> = [];
  const activeTools = new Map<
    object,
    {
      startedAt: number;
      name: string;
      key: "pageReadMs" | "writeMs" | "uploadMs";
    }
  >();
  const activeModels = new Map<
    object,
    { startedAt: number; loop: boolean; kind: "question" | "answer" | "other" }
  >();
  /** Adds one to a counter of the request (model turn) now being carried out. */
  const count = (
    field:
      | "fieldsAttempted"
      | "fieldsFilled"
      | "storedFactFills"
      | "answersWaited"
      | "stepsAdvanced",
  ) => {
    const request = timing.requests.at(-1);
    if (request) request[field] = (request[field] ?? 0) + 1;
  };
  const storedFactFilled = () => {
    const counts = answerSources.at(-1);
    if (counts) counts.storedFactFills += 1;
    count("storedFactFills");
  };
  const step = (toolName: string, durationMs: number) => {
    timing.longestSteps = [...timing.longestSteps, { toolName, durationMs }]
      .sort((a, b) => b.durationMs - a.durationMs)
      .slice(0, 5);
  };
  const measure = async <T>(
    name: string,
    key: "pageReadMs" | "writeMs" | "uploadMs",
    work: () => Promise<T>,
  ): Promise<T> => {
    const start = now().getTime();
    const activeKey = {};
    activeTools.set(activeKey, { startedAt: start, name, key });
    if (key === "pageReadMs") timing.pageReads += 1;
    try {
      return await work();
    } finally {
      const duration = Math.max(0, now().getTime() - start);
      activeTools.delete(activeKey);
      timing[key] += duration;
      profile("hands", { purpose: name, durationMs: duration });
    }
  };
  return {
    setObservationChars: (chars: number) => {
      observationChars = chars;
    },
    setPage: (observation: ApplyFormObservation) => {
      pageStepHash = applyPageStepHash(observation);
    },
    onTurnEvent: (event: AgentLoopTurnEvent) => {
      const request = timing.requests.at(-1);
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
    },
    /** Entries inside one batched call that never ran. */
    onEntriesNotAttempted: (count: number) => {
      const request = timing.requests.at(-1);
      if (request && count > 0)
        request.unattemptedCount = (request.unattemptedCount ?? 0) + count;
    },
    onStepAdvanced: () => count("stepsAdvanced"),
    // Confirmation can arrive on a later observation. Credit the request
    // which selected the file, even when the model has since called finish.
    trackUpload: () => {
      const request = timing.requests.at(-1);
      return () => {
        if (request)
          request.uploadsAttached = (request.uploadsAttached ?? 0) + 1;
      };
    },
    onStoredFactFilled: () => storedFactFilled(),
    onAnswerWaited: () => {
      const counts = answerSources.at(-1);
      if (counts) counts.answersWaited += 1;
      count("answersWaited");
    },
    answerSourcesPerTurn: () => answerSources.map((counts) => ({ ...counts })),
    onFieldAttempt: () => count("fieldsAttempted"),
    onFieldFilled: () => count("fieldsFilled"),
    /**
     * One browser operation, from a single tool call or a fill_fields entry,
     * is about to run. Pair with `onProposalOutcome`.
     */
    onProposalStart: (proposal: ApplyProposal) => {
      if (isFieldWrite(proposal)) count("fieldsAttempted");
    },
    /** Counts what one browser operation achieved for the current request. */
    onProposalOutcome: (
      proposal: ApplyProposal,
      before: ApplyFormObservation,
      outcome: ApplyExecutionOutcome,
    ) => {
      // A write that lands on a clickable ref, a verification code or a picker
      // search reports "moved"; it still went through.
      if (
        isFieldWrite(proposal) &&
        (outcome.kind === "filled" || outcome.kind === "moved")
      ) {
        count("fieldsFilled");
        if (
          outcome.kind === "filled" &&
          outcome.filled.answer.sourceKind !== "generated"
        )
          storedFactFilled();
      }
      if (
        proposal.tool === "click" &&
        outcome.kind === "moved" &&
        before.actions.some(
          (action) => action.ref === proposal.ref && action.kind === "advance",
        ) &&
        formStepIdentity(before) !== formStepIdentity(outcome.observation)
      )
        count("stepsAdvanced");
    },
    onToolTiming: ({
      toolName,
      durationMs,
    }: {
      toolName: string;
      durationMs: number;
    }) => {
      timing.toolMs += durationMs;
      step(toolName, durationMs);
    },
    hands: (hands: ApplyPageHands): ApplyPageHands => ({
      ...hands,
      observe: async () => {
        const observation = await measure(
          "observe",
          "pageReadMs",
          hands.observe,
        );
        if (process.env.NESTOR_APPLY_PROFILE === "1") {
          const signature = JSON.stringify({
            ...observation,
            observedAt: undefined,
          });
          profile("observation", {
            unchanged: signature === lastObservation,
            controls: observation.controls.length,
          });
          lastObservation = signature;
        }
        return observation;
      },
      wait: async (ms) => {
        const start = now().getTime();
        try {
          return await hands.wait(ms);
        } finally {
          profile("wait", {
            requestedMs: ms,
            durationMs: Math.max(0, now().getTime() - start),
          });
        }
      },
      readText: (ref) =>
        measure("read_text", "pageReadMs", () => hands.readText(ref)),
      ...(hands.inspectPicker
        ? {
            inspectPicker: (ref, options) =>
              measure("inspect_picker", "pageReadMs", () =>
                hands.inspectPicker!(ref, options),
              ),
          }
        : {}),
      ...(hands.checkAction
        ? {
            checkAction: (ref: string) =>
              measure("check_action", "pageReadMs", () =>
                hands.checkAction!(ref),
              ),
          }
        : {}),
      fillText: (ref, value) =>
        measure("type", "writeMs", () => hands.fillText(ref, value)),
      chooseOption: (ref, value) =>
        measure("select", "writeMs", () => hands.chooseOption(ref, value)),
      ...(hands.selectOption
        ? {
            selectOption: (ref, value, options) =>
              measure("select", "writeMs", () =>
                hands.selectOption!(ref, value, options),
              ),
          }
        : {}),
      setToggle: (ref, checked) =>
        measure("set_checkbox", "writeMs", () => hands.setToggle(ref, checked)),
      uploadFile: (ref, file) =>
        measure("upload", "uploadMs", () => hands.uploadFile(ref, file)),
    }),
    model: (client: LLMClient): LLMClient => ({
      chatWithTools: async (messages, tools, options) => {
        const loop =
          options?.parallelToolCalls === true ||
          tools.some((tool) => tool.function.name === "finish");
        const kind = tools.some(
          (tool) => tool.function.name === "report_question_kinds",
        )
          ? "question"
          : tools.some((tool) => tool.function.name === "report_answer_checks")
            ? "answer"
            : "other";
        const start = now().getTime();
        const call = ++modelCall;
        const purpose =
          kind === "question"
            ? "reading_questions"
            : kind === "answer"
              ? "fact_check"
              : "step_decision";
        profile("model_start", { call, purpose });
        const callUsage = {
          inputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          cachedInputTokens: 0,
        };
        let attempts = 0;
        const key = {};
        activeModels.set(key, { startedAt: start, loop, kind });
        if (kind === "question") timing.questionReadingCalls! += 1;
        if (kind === "answer") timing.answerCheckCalls! += 1;
        if (loop) {
          timing.modelTurns += 1;
          answerSources.push({ storedFactFills: 0, answersWaited: 0 });
          timing.requests.push({
            turn: timing.modelTurns,
            historyChars: serializedMessagesChars(messages),
            observationChars,
            fieldsAttempted: 0,
            fieldsFilled: 0,
            storedFactFills: 0,
            answersWaited: 0,
            stepsAdvanced: 0,
            uploadsAttached: 0,
            toolNames: [],
            toolStatuses: [],
            unattemptedCount: 0,
            reconnected: false,
            noToolReply: false,
            ...(pageStepHash ? { pageStepHash } : {}),
          });
        } else timing.auxiliaryModelCalls += 1;
        const usage = timing.tokenUsage!;
        usage.unreportedCalls += 1;
        let usageEvents = 0;
        let completed = false;
        const recordUsage = (current: ModelTokenUsage) => {
          for (const field of [
            "inputTokens",
            "outputTokens",
            "reasoningTokens",
            "cachedInputTokens",
          ] as const)
            callUsage[field] += current[field];
          if (!current.estimated) {
            usage.unreportedCalls -= 1;
            usage.reportedCalls += 1;
          }
          for (const field of [
            "inputTokens",
            "outputTokens",
            "cachedInputTokens",
            "reasoningTokens",
          ] as const)
            usage[field] += current[field];
          if (current.estimated) {
            const before = usage.estimated;
            usage.estimated = {
              ...current.estimated,
              calls: (before?.calls ?? 0) + current.estimated.calls,
              inputTokens:
                (before?.inputTokens ?? 0) + current.estimated.inputTokens,
              outputTokens:
                (before?.outputTokens ?? 0) + current.estimated.outputTokens,
            };
          }
        };
        try {
          const response = await client.chatWithTools(messages, tools, {
            ...options,
            includeUsage: true,
            onRequestUsage: (event) => {
              usageEvents += 1;
              recordUsage(event);
              options?.onRequestUsage?.(event);
            },
            onRequestAttempt: (event) => {
              attempts += 1;
              profile("model_attempt", {
                call,
                purpose,
                attempt: event.attempt,
              });
              timing.transportCalls! += 1;
              if (event.attempt > 0) {
                timing.transportRetries! += 1;
                usage.unreportedCalls += 1;
              }
              options?.onRequestAttempt?.(event);
            },
          });
          // Legacy injected clients may only expose usage on their final reply.
          if (!usageEvents && response.usage) {
            recordUsage(response.usage);
            usageEvents += 1;
          }
          completed = true;
          return response;
        } finally {
          const duration = Math.max(0, now().getTime() - start);
          activeModels.delete(key);
          timing[loop ? "modelMs" : "auxiliaryModelMs"] += duration;
          if (kind === "question") timing.questionReadingMs! += duration;
          if (kind === "answer") timing.answerCheckMs! += duration;
          profile("model_end", {
            call,
            purpose,
            durationMs: duration,
            attempts,
            usageReported: usageEvents > 0,
            outcome: completed
              ? "completed"
              : options?.signal?.aborted
                ? "aborted"
                : "failed",
            ...callUsage,
          });
        }
      },
    }),
    snapshot: (): ApplyAgentTiming => {
      const current = now().getTime();
      const active = [...activeModels.values()];
      const pendingTools = [...activeTools.values()];
      const pendingMs = (key: "pageReadMs" | "writeMs" | "uploadMs") =>
        pendingTools
          .filter((tool) => tool.key === key)
          .reduce(
            (sum, tool) => sum + Math.max(0, current - tool.startedAt),
            0,
          );
      return {
        ...timing,
        tokenUsage: {
          ...timing.tokenUsage!,
          ...(timing.tokenUsage?.estimated
            ? { estimated: { ...timing.tokenUsage.estimated } }
            : {}),
        },
        totalMs: Math.max(0, current - startedAt),
        modelMs:
          timing.modelMs +
          active
            .filter((call) => call.loop)
            .reduce(
              (sum, call) => sum + Math.max(0, current - call.startedAt),
              0,
            ),
        auxiliaryModelMs:
          timing.auxiliaryModelMs +
          active
            .filter((call) => !call.loop)
            .reduce(
              (sum, call) => sum + Math.max(0, current - call.startedAt),
              0,
            ),
        questionReadingMs:
          timing.questionReadingMs! +
          active
            .filter((call) => call.kind === "question")
            .reduce(
              (sum, call) => sum + Math.max(0, current - call.startedAt),
              0,
            ),
        answerCheckMs:
          timing.answerCheckMs! +
          active
            .filter((call) => call.kind === "answer")
            .reduce(
              (sum, call) => sum + Math.max(0, current - call.startedAt),
              0,
            ),
        pageReadMs: timing.pageReadMs + pendingMs("pageReadMs"),
        writeMs: timing.writeMs + pendingMs("writeMs"),
        uploadMs: timing.uploadMs + pendingMs("uploadMs"),
        // Record owning tool spans once, rather than their nested reads again.
        longestSteps: [...timing.longestSteps],
        requests: timing.requests.slice(0, 1000).map((request) => ({
          ...request,
          ...(request.toolNames ? { toolNames: [...request.toolNames] } : {}),
          ...(request.toolStatuses
            ? { toolStatuses: [...request.toolStatuses] }
            : {}),
        })),
      };
    },
  };
}
