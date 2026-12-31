import type { Locator } from "playwright";
import {
  COMBINED_CONTROL_RESULT_STATE_ARG,
  finalizeControlResultState,
  readCombinedControlResultState,
  type CombinedControlResultBundle,
} from "../control-result-state";
import { evaluatePresent } from "../present-control/evaluate-present";
import type {
  PostChooseOptionSnapshot,
  BoundListResolution,
} from "./picker-facts";
import { compiledResolveBoundList } from "./bound-list";

 

/* eslint-disable @typescript-eslint/no-implied-eval -- fixed in-package DOM readers, never page or model code */
const compiledPostChooseOptionReader = (
  new Function(
    `return (element, arg) => {
    const bound = (${compiledResolveBoundList.toString()})(element, arg.boundArg);
    let stateBundle = null;
    try {
      stateBundle = (${readCombinedControlResultState.toString()})(element, arg.stateArg);
    } catch {}
    return { bound, stateBundle };
  }`,
  ) as () => (
    element: Element,
    arg: {
      boundArg: {
        markAttr: string;
        rowSelector: string;
        includeStructuredFallback: boolean;
      };
      stateArg: typeof COMBINED_CONTROL_RESULT_STATE_ARG;
    },
  ) => {
    bound: BoundListResolution;
    stateBundle: CombinedControlResultBundle | null;
  }
)();

export async function readPostChooseOptionCombined(
  locator: Locator,
  markAttr: string,
  rowSelector: string,
): Promise<PostChooseOptionSnapshot | null> {
  const raw = await evaluatePresent(locator, compiledPostChooseOptionReader, {
    boundArg: {
      markAttr,
      rowSelector,
      includeStructuredFallback: true,
    },
    stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
  }).catch(() => null);
  if (!raw) return null;
  return {
    ariaExpanded: raw.bound.ariaExpanded,
    ariaBusy: raw.bound.ariaBusy,
    controlState: finalizeControlResultState(raw.stateBundle),
    boundTarget: raw.bound,
  };
}
