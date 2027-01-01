import { setTimeout as delay } from "node:timers/promises";
import type {
  ApplySelectOptionOptions,
  ApplyWriteResult,
} from "@nestor/contracts";
import type { CompanionTab } from "./companion-tab";
import { pickerSource, type picker } from "./picker/page-picker";
import { type Attempt, select } from "./picker/select-option";
import { verify } from "./picker/verify-choice";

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

function prepareSearch(el: HTMLElement, read: typeof picker) {
  const { search } = read(el);
  if (!search) return false;
  search.focus();
  if (!search.matches(":focus")) return false;
  if (
    search instanceof HTMLInputElement ||
    search instanceof HTMLTextAreaElement
  )
    search.select();
  else {
    const range = document.createRange();
    range.selectNodeContents(search);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  }
  return true;
}

function enterSearch(el: HTMLElement, read: typeof picker) {
  const { search, nodes, datalist } = read(el);
  if (
    !search?.matches(":focus") ||
    datalist ||
    nodes.length ||
    search.getAttribute("aria-activedescendant")
  )
    return;
  // Deliver the widget's search key without Chromium implicitly submitting
  // the surrounding application form when the list is still empty.
  for (const type of ["keydown", "keyup"])
    search.dispatchEvent(
      new KeyboardEvent(type, {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        which: 13,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
}
