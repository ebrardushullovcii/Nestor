import { setTimeout as delay } from "node:timers/promises";
import type {
  ApplySelectOptionOptions,
  ApplyWriteResult,
} from "@nestor/contracts";
import type { CompanionTab } from "./companion-tab";
import { pickerSource } from "./picker/page-picker";
import { type Attempt, select } from "./picker/select-option";
import { verify } from "./picker/verify-choice";
import { prepareSearch, enterSearch } from "./picker/search-list";

export async function choosePickerOption(
  tab: CompanionTab,
  ref: string,
  label: string,
  click: (ref: string) => Promise<ApplyWriteResult>,
  readState: (ref: string) => Promise<ApplyWriteResult>,
  settings?: ApplySelectOptionOptions,
): Promise<ApplyWriteResult> {
  const signal =
    settings?.signal && tab.signal
      ? AbortSignal.any([settings.signal, tab.signal])
      : (settings?.signal ?? tab.signal);
  const attempt = () => {
    signal?.throwIfAborted();
    settings?.onProgress?.();
    signal?.throwIfAborted();
    return tab.element<Attempt>(
      ref,
      `(el,label)=>(${select.toString()})(el,label,${pickerSource})`,
      label,
    );
  };
  let result = await attempt();
  if (!result.choice && !result.open) {
    signal?.throwIfAborted();
    const opened = await click(ref);
    if (!opened.ok) return opened;
    result = await attempt();
  }
  let filtered = false;
  if (!result.choice && result.searchable) {
    signal?.throwIfAborted();
    filtered = await tab.element<boolean>(
      ref,
      `el=>(${prepareSearch.toString()})(el,${pickerSource})`,
    );
    if (filtered) {
      signal?.throwIfAborted();
      await tab.send("Input.insertText", { text: label.trim() });
      for (let poll = 0; poll <= 10; poll++) {
        if (poll) await delay(120, undefined, { signal });
        result = await attempt();
        if (result.choice) break;
        if (poll === 5 && !result.options.length) {
          signal?.throwIfAborted();
          await tab.element(
            ref,
            `el=>(${enterSearch.toString()})(el,${pickerSource})`,
          );
        }
      }
    }
  }
  if (!result.choice)
    return {
      ok: false,
      reason: "option_not_offered",
      error: "Choice not offered.",
      offeredOptions: result.options,
    };
  const { choice } = result;
  for (let i = 0; i < 4; i++) {
    if (i) await delay(80, undefined, { signal });
    signal?.throwIfAborted();
    if (
      await tab.element<boolean>(
        ref,
        `(el,choice,filtered)=>(${verify.toString()})(el,choice,filtered,${pickerSource})`,
        choice,
        filtered,
      )
    ) {
      const state = await readState(ref);
      if (!state.ok) return state;
      return {
        ...state,
        observedValue: state.observedValue || choice.label,
        controlState: {
          ...state.controlState,
          present: true,
          selectedOptions: [choice.label],
        },
      };
    }
  }
  const { controlState } = await readState(ref);
  return {
    ok: false,
    error: "The picker did not confirm the selected value.",
    ...(controlState ? { controlState } : {}),
  };
}
