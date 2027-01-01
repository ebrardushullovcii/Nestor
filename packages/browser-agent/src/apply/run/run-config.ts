import type { ApplyAgentConfig } from "../types";
import type { ApplyRun } from "./apply-run";
import { withFieldAction } from "./field-action";

/** The run's settings, with browser hands that remember which kind of write is under way. */
export function createRunConfig(
  run: Pick<ApplyRun, "input" | "signal" | "hands" | "documentCatalog"> & Parameters<typeof withFieldAction>[0] & { latestSelectResult: ApplyRun["latestSelectResult"] },
): ApplyAgentConfig {
  return {
    ...run.input,
    signal: run.signal,
    hands: {
      ...run.hands,
      fillText: (...args) =>
        withFieldAction(run, "type", () => run.hands.fillText(...args)),
      chooseOption: (...args) =>
        withFieldAction(run, "select", async () => {
          const result = await run.hands.chooseOption(...args);
          run.latestSelectResult = result;
          return result;
        }),
      ...(run.hands.selectOption
        ? {
            selectOption: (...args) =>
              withFieldAction(run, "select", async () => {
                const result = await run.hands.selectOption!(...args);
                run.latestSelectResult = result;
                return result;
              }),
          }
        : {}),
      setToggle: (...args) =>
        withFieldAction(run, "set_checkbox", () =>
          run.hands.setToggle(...args),
        ),
      uploadFile: (...args) =>
        withFieldAction(run, "upload", () => run.hands.uploadFile(...args)),
    },
    sources: {
      ...run.input.sources,
      applicationAutomationMode: run.input.authority.mode,
      documents: run.documentCatalog,
      taskInstructions:
        run.input.application.instructions ??
        run.input.sources.taskInstructions,
    },
  };
}
