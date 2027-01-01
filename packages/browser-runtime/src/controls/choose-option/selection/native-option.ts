import { reportSelfLimitHit } from "@nestor/core";
import type { ApplyWriteResult } from "@nestor/contracts";
import type { Locator } from "playwright";

import type { ControlRequests } from "../../control-requests";
import { IDLE_MS, POLL_MS, pause, lookupTiming } from "../timing";
import { normalizeOptionLabel } from "../labels";
import { type ListReport, missing, uncertain } from "../option-choice-results";
import {
  presentControl,
  evaluatePresent,
} from "../../present-control/evaluate-present";

interface NativeState {
  disabled: boolean;
  busy: boolean;
  options: Array<{ text: string; value: string; disabled: boolean }>;
}

export async function chooseNativeOption(
  locator: Locator,
  label: string,
  requests: ControlRequests,
  report: ListReport,
  signal?: AbortSignal,
): Promise<ApplyWriteResult> {
  const wanted = normalizeOptionLabel(label);
  let lastKey = "";
  let stableSince = Date.now();
  for (;;) {
    signal?.throwIfAborted();
    requests.checkPage();
    const state = await evaluatePresent(
      locator,
      (element): NativeState => {
        const select = element as HTMLSelectElement;
        return {
          disabled: select.disabled,
          busy: select.getAttribute("aria-busy") === "true",
          options: Array.from(select.options).map((option) => ({
            text: (option.label.trim() || option.text.trim())
              .replace(/\s+/gu, " ")
              .trim(),
            value: option.value,
            disabled: option.disabled,
          })),
        };
      },
      undefined,
    );
    report(
      {
        visible: false,
        loading: state.busy,
        noResults: false,
        options: state.options
          .filter((option) => !option.disabled && option.value !== "")
          .map((option) => option.text),
      },
      !state.busy && !state.disabled,
    );
    const index = state.options.findIndex(
      (option) =>
        !option.disabled && normalizeOptionLabel(option.text) === wanted,
    );
    if (index >= 0 && !state.disabled) {
      const select = await presentControl(locator);
      try {
        await select.selectOption({ index }, { force: true });
      } finally {
        await select.dispose();
      }
      const chosen = await evaluatePresent(
        locator,
        (element, targetIndex) => {
          const select = element as HTMLSelectElement;
          const labelOf = (option: HTMLOptionElement) =>
            (option.label.trim() || option.text.trim())
              .replace(/\s+/gu, " ")
              .trim();
          const selected = Array.from(select.selectedOptions);
          const picked = selected.find(
            (option) => option.index === targetIndex,
          );
          return picked
            ? labelOf(picked)
            : selected.map(labelOf).filter(Boolean).join(", ");
        },
        index,
      );
      const held = chosen.replace(/\s+/gu, " ").trim();
      return normalizeOptionLabel(chosen) === wanted
        ? { ok: true, observedValue: held }
        : uncertain(
            held
              ? `After "${label}" was chosen the list holds "${held}", so "${label}" is not what it holds.`
              : `The list did not keep "${label}" selected.`,
          );
    }
    const real = state.options
      .filter((option) => !option.disabled && option.value !== "")
      .map((option) => option.text.replace(/\s+/gu, " ").trim())
      .filter(Boolean);
    const key = JSON.stringify(state);
    if (key !== lastKey) {
      lastKey = key;
      stableSince = Date.now();
    }
    // A dependent list fills in after another answer; an empty or
    // placeholder-only list has not offered anything yet.
    const busy = state.disabled || state.busy;
    const { quiet, idleAfter } = lookupTiming(
      requests,
      stableSince,
      IDLE_MS,
      busy,
    );
    if (!busy && real.length > 0 && (quiet || idleAfter !== null))
      return missing(label, real);
    if (idleAfter !== null) {
      reportSelfLimitHit({
        limit: "native_option_idle",
        kind: "idle",
        value: idleAfter,
        where: "browser-runtime/chooseNativeOption",
      });
      return uncertain(
        "The list had no choices to read yet, so whether it offers that option is unknown.",
      );
    }
    await pause(POLL_MS, signal);
  }
}
