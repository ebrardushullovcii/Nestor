import { replaceFieldText } from "../../replace-field-text";
import { normalizeOptionLabel } from "../labels";
import type { ListChoice } from "./list-choice";
import { readInputValue, waitNextFrame } from "../list-state/picker-facts";
import { pressRow } from "./press-row";
import { settle } from "../list-state/settle-list";

/** Puts back the answer the search box held, when the new one was not chosen. */
export async function restoreCommittedValue(choice: ListChoice): Promise<void> {
  if (!choice.mutatedSearchInput || !choice.priorCommittedValue) return;
  const { input, value } = choice.priorCommittedValue;
  const current = await readInputValue(input).catch(() => null);
  if (current !== value) {
    await replaceFieldText(input, value).catch(() => undefined);
  }
  // Always run a short non-aborted cleanup settle even when `signal` is
  // already aborted so restoring visible text also re-commits the option
  // in widgets that clear their internal selection on input change.
  const cleanupController = new AbortController();
  const cleanupTimer = setTimeout(() => cleanupController.abort(), 1_500);
  try {
    const normalizedPrior = normalizeOptionLabel(value);
    await waitNextFrame(choice.locator, cleanupController.signal);
    const restored = await settle(
      choice.scope,
      choice.locator,
      choice.before,
      normalizedPrior,
      1_200,
      true,
      normalizedPrior,
      choice.requests,
      undefined,
      cleanupController.signal,
    ).catch(() => null);
    if (restored?.kind === "found") {
      await pressRow(restored.list, restored.text).catch(() => undefined);
    } else if (restored?.kind === "settled") {
      const exactPrior = restored.state.options.find(
        (option) => normalizeOptionLabel(option) === normalizedPrior,
      );
      if (exactPrior) {
        await pressRow(restored.list, exactPrior).catch(() => undefined);
      }
    }
  } finally {
    clearTimeout(cleanupTimer);
  }
}
