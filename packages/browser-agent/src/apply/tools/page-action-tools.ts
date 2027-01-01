import { noteChallengeScreenshot } from "../attempts/note-challenge";
import {
  noteStallScreenshot,
  noteStallPointer,
  noteStallKeyboard,
} from "../attempts/note-stall-input";
import { type AgentLoopTool } from "@nestor/agent-runtime";
import { describeBrowserError } from "@nestor/contracts";
import { createVisualPageTools } from "../../page-tools/visual-tools";
import { createKeyboardTools } from "../../page-tools/keyboard-tools";
import { getApplyToolDefinitions } from "./tool-list";
import type { ApplyFormObservation } from "../types";
import type { ApplyRun } from "../run/apply-run";
import { recordInteractionWrites } from "../form-state/record-writes";
import { tabScreenKey, isTrackedFormPage } from "../tabs/helper-tabs";
import { capturePreActionSnapshot } from "../sends/pre-press-snapshots";
import { describeView } from "../page/describe-view";
import { runProposal } from "../actions/run-proposal";
import { storeContextPart } from "../run/run-records";
import { readPage } from "../page/observe";
import { noteChallengePointer } from "../attempts/note-challenge-press";
import { parseApplyProposal } from "./parse-proposal";

/** The tools that read and change the page, one step at a time. */
export function createPageActionTools(
  run: ApplyRun,
  modelCallIds: Map<string, string[]>,
): AgentLoopTool[] {
  let visualBefore: ApplyFormObservation | null = null;
  const visualTools = createVisualPageTools(
    run.config.hands,
    (...args) => readPage(run, ...args),
    (...args) => describeView(run, ...args),
    {
      onScreenshot: (input, image) => {
        if (isTrackedFormPage(run, run.page)) {
          noteChallengeScreenshot(
            run.challengeAttempts,
            tabScreenKey(run, run.page),
            run.page,
            input.frame,
            image,
          );
          noteStallScreenshot(
            run.interactionLoops,
            tabScreenKey(run, run.page),
            run.page,
            input.frame,
            image,
          );
        }
      },
      onPointer: (input, result, after) => {
        const before = visualBefore ?? after;
        if (result.ok) recordInteractionWrites(run, before, after);
        if (isTrackedFormPage(run, before)) {
          noteChallengePointer(
            run.challengeAttempts,
            tabScreenKey(run, before),
            tabScreenKey(run, after),
            input,
            result,
            isTrackedFormPage(run, after) ? after : null,
          );
          noteStallPointer(
            run.interactionLoops,
            tabScreenKey(run, before),
            tabScreenKey(run, after),
            before,
            input,
            result,
            isTrackedFormPage(run, after) ? after : null,
          );
        }
      },
    },
  );
  const keyboardTools = createKeyboardTools(
    run.config.hands,
    (...args) => readPage(run, ...args),
    (...args) => describeView(run, ...args),
    (...args) => storeContextPart(run, ...args),
    (after, ref, before, typedNonEmpty) => {
      recordInteractionWrites(run, before, after, ref, typedNonEmpty);
    },
    () => run.page,
  );
  return getApplyToolDefinitions().map((definition) => ({
    definition,
    ...(definition.function.name === "finish"
      ? {}
      : { failureKind: "browser" as const }),
    describeError: (error) =>
      describeBrowserError(error, "The browser action failed."),
    execute: async (raw, context) =>
      run.modelActivity.run(context, async () => {
        const visual = [...visualTools, ...keyboardTools].find(
          (tool) => tool.definition.function.name === definition.function.name,
        );
        if (visual) {
          const pointer = definition.function.name === "pointer";
          const beforeTool = pointer ? await readPage(run) : run.page;
          visualBefore = beforeTool;
          if (pointer || definition.function.name === "press_key") {
            capturePreActionSnapshot(run, beforeTool);
          }
          if (definition.function.name !== "screenshot") {
            run.pageObservationFresh = false;
          }
          const toolResult = await visual.execute(raw, context);
          if (
            (definition.function.name === "type_keys" ||
              definition.function.name === "press_key") &&
            isTrackedFormPage(run, beforeTool)
          ) {
            noteStallKeyboard(
              run.interactionLoops,
              tabScreenKey(run, beforeTool),
              run.page
                ? tabScreenKey(run, run.page)
                : tabScreenKey(run, beforeTool),
              definition.function.name,
              beforeTool,
              isTrackedFormPage(run, run.page) ? run.page : null,
              toolResult.kind === "ok" && toolResult.status === "done",
            );
          }
          return toolResult;
        }
        const parsed = parseApplyProposal(definition.function.name, raw);
        if (!parsed.ok)
          return { kind: "ok", status: "failed", content: parsed.error };
        return runProposal(
          run,
          parsed.proposal,
          modelCallIds.get(`${definition.function.name}|${raw}`)?.shift(),
          true,
          undefined,
          context,
          run.pageObservationFresh,
        );
      }),
  }));
}
