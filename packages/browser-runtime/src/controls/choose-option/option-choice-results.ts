import type { ApplyWriteResult } from "@nestor/contracts";
import { normalizeOptionLabel } from "./labels";

import type { ListState } from "./list-state/read-list";

export const missing = (
  label: string,
  offeredOptions: string[],
  note = "",
): ApplyWriteResult => {
  const wanted = normalizeOptionLabel(label);
  const matching = wanted
    ? offeredOptions
        .filter((option) => normalizeOptionLabel(option).includes(wanted))
        .slice(0, 5)
    : [];
  const preview = (matching.length > 0 ? matching : offeredOptions.slice(0, 3))
    .map((option) => JSON.stringify(option))
    .join(", ");
  const hint = preview
    ? matching.length > 0
      ? ` Matching offered labels: ${preview}.`
      : ` Sample offered labels: ${preview}.`
    : "";
  return {
    ok: false,
    reason: "option_not_offered",
    offeredOptions,
    error: `The list did not offer "${label}".${note}${hint}`,
  };
};

/** The list could not prove what it offers; never evidence that a choice is absent. */
export const uncertain = (error: string): ApplyWriteResult => ({
  ok: false,
  error,
});

export type ListReport = (state: ListState, complete?: boolean) => void;
