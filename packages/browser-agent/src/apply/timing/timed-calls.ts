import type { ModelTokenUsage } from "@nestor/contracts";
import type { LLMClient } from "../../agent/contracts";
import type { ApplyClock } from "./apply-clock";
import { writeProfile, measureStep } from "./apply-clock";
import type { ApplyPageHands } from "../../page/page-types";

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

export function timedHands(
  clock: ApplyClock,
  hands: ApplyPageHands,
): ApplyPageHands {
  return {
    ...hands,
    observe: async () => {
      const observation = await measureStep(
        clock,
        "observe",
        "pageReadMs",
        hands.observe,
      );
      if (process.env.NESTOR_APPLY_PROFILE === "1") {
        const signature = JSON.stringify({
          ...observation,
          observedAt: undefined,
        });
        writeProfile(clock, "observation", {
          unchanged: signature === clock.lastObservation,
          controls: observation.controls.length,
        });
        clock.lastObservation = signature;
      }
      return observation;
    },
    wait: async (ms) => {
      const start = clock.now().getTime();
      try {
        return await hands.wait(ms);
      } finally {
        writeProfile(clock, "wait", {
          requestedMs: ms,
          durationMs: Math.max(0, clock.now().getTime() - start),
        });
      }
    },
    readText: (ref) =>
      measureStep(clock, "read_text", "pageReadMs", () => hands.readText(ref)),
    ...(hands.inspectPicker
      ? {
          inspectPicker: (ref, options) =>
            measureStep(clock, "inspect_picker", "pageReadMs", () =>
              hands.inspectPicker!(ref, options),
            ),
        }
      : {}),
    ...(hands.checkAction
      ? {
          checkAction: (ref: string) =>
            measureStep(clock, "check_action", "pageReadMs", () =>
              hands.checkAction!(ref),
            ),
        }
      : {}),
    fillText: (ref, value) =>
      measureStep(clock, "type", "writeMs", () => hands.fillText(ref, value)),
    chooseOption: (ref, value) =>
      measureStep(clock, "select", "writeMs", () =>
        hands.chooseOption(ref, value),
      ),
    ...(hands.selectOption
      ? {
          selectOption: (ref, value, options) =>
            measureStep(clock, "select", "writeMs", () =>
              hands.selectOption!(ref, value, options),
            ),
        }
      : {}),
    setToggle: (ref, checked) =>
      measureStep(clock, "set_checkbox", "writeMs", () =>
        hands.setToggle(ref, checked),
      ),
    uploadFile: (ref, file) =>
      measureStep(clock, "upload", "uploadMs", () =>
        hands.uploadFile(ref, file),
      ),
  };
}

export function timedModel(clock: ApplyClock, client: LLMClient): LLMClient {
  return {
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
      const start = clock.now().getTime();
      const call = ++clock.modelCall;
      const purpose =
        kind === "question"
          ? "reading_questions"
          : kind === "answer"
            ? "fact_check"
            : "step_decision";
      writeProfile(clock, "model_start", { call, purpose });
      const callUsage = {
        inputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        cachedInputTokens: 0,
      };
      let attempts = 0;
      const key = {};
      clock.activeModels.set(key, { startedAt: start, loop, kind });
      if (kind === "question") clock.timing.questionReadingCalls! += 1;
      if (kind === "answer") clock.timing.answerCheckCalls! += 1;
      if (loop) {
        clock.timing.modelTurns += 1;
        clock.answerSources.push({ storedFactFills: 0, answersWaited: 0 });
        clock.timing.requests.push({
          turn: clock.timing.modelTurns,
          historyChars: serializedMessagesChars(messages),
          observationChars: clock.observationChars,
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
          ...(clock.pageStepHash ? { pageStepHash: clock.pageStepHash } : {}),
        });
      } else clock.timing.auxiliaryModelCalls += 1;
      const usage = clock.timing.tokenUsage!;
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
            writeProfile(clock, "model_attempt", {
              call,
              purpose,
              attempt: event.attempt,
            });
            clock.timing.transportCalls! += 1;
            if (event.attempt > 0) {
              clock.timing.transportRetries! += 1;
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
        const duration = Math.max(0, clock.now().getTime() - start);
        clock.activeModels.delete(key);
        clock.timing[loop ? "modelMs" : "auxiliaryModelMs"] += duration;
        if (kind === "question") clock.timing.questionReadingMs! += duration;
        if (kind === "answer") clock.timing.answerCheckMs! += duration;
        writeProfile(clock, "model_end", {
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
  };
}
