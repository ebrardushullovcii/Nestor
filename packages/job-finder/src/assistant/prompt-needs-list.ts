import type { AssistantContextReference } from "@nestor/contracts";

/** Needs you rows: open items, or the saved answers, by their own ids. */
export function describeNeedsList(
  list: NonNullable<AssistantContextReference["list"]>,
): string[] {
  const noun =
    list.listKind === "saved_answers" ? "saved answer" : "Needs you item";
  const allTicked = /"allSelected"\s*:\s*true/u.test(list.filterSummary ?? "");
  return [
    `List on screen (${list.listKind}): ${list.totalFilteredCount} in the filtered set (${list.filterSummary}). openId is the ${noun} open beside the list ("this one"), not a selection.`,
    allTicked
      ? `The person used Select all: every ${noun} in this filter is ticked except the ids in except ("these", "the selected ones"), including rows not loaded on screen.${list.listKind === "saved_answers" ? " forget_form_answers takes this as filter {text} with except." : ""}`
      : list.selectedIds.length > 0
        ? `Rows the person ticked ("these", "the selected ones"): ${noun} ids ${list.selectedIds.join(", ")}.`
        : "No rows are ticked.",
    `Rows loaded on screen, top to bottom: ${noun} ids ${list.displayedIds.slice(0, 50).join(", ") || "none"}.`,
  ];
}
