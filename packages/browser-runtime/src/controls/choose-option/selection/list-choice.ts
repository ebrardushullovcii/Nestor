import type { ApplyWriteResult } from "@nestor/contracts";
import type { Frame, JSHandle, Locator, Page } from "playwright";
import type { ControlRequests } from "../../control-requests";
import type { ListsBefore } from "../../listbox-relation";
import { normalizeOptionLabel } from "../labels";
import type { PickerOpenContext } from "../list-state/picker-facts";
import { selectRow } from "./press-row";
import type { ListReport } from "../option-choice-results";
import { settle } from "../list-state/settle-list";

export interface ListChoiceRequest {
  scope: Frame | Page;
  locator: Locator;
  label: string;
  searchable: boolean;
  requests: ControlRequests;
  report: ListReport;
  before: ListsBefore;
  signal: AbortSignal | undefined;
  onProgress: (() => void) | undefined;
  /** The control already said its list is closed. */
  knownClosed: boolean;
}

/** One choice being made in a list, and what has been seen of the list so far. */
export interface ListChoice extends ListChoiceRequest {
  wanted: string;
  openContext: JSHandle<PickerOpenContext> | null;
  searchInput: Locator | null;
  initialList: Locator | null;
  initialListMark: string | null;
  /** The answer the search box held before anything was typed into it. */
  priorCommittedValue: { input: Locator; value: string } | null;
  mutatedSearchInput: boolean;
  /** The rows shown before typing, to tell whether typing changed them. */
  beforeSearchSignature: string | null;
  searchStartedAt: number;
  /** Typing alone was seen to change the rows. */
  pickerFiltersLive: boolean;
  /** Every row the list offered, by its normalized label. */
  offered: Map<string, string>;
}

export type SettledPicker = Awaited<ReturnType<typeof settle>>;

export function settleChoice(
  choice: ListChoice,
  idleMs: number,
  searched: boolean,
  query = choice.wanted,
  openedAt?: number,
): Promise<SettledPicker> {
  return settle(
    choice.scope,
    choice.locator,
    choice.before,
    choice.wanted,
    idleMs,
    searched,
    query,
    choice.requests,
    choice.report,
    choice.signal,
    openedAt,
  );
}

export function takeRow(
  choice: ListChoice,
  list: Locator,
  text: string,
): Promise<ApplyWriteResult> {
  return selectRow(list, choice.locator, text, choice.signal);
}

export function collectOffered(
  choice: ListChoice,
  options: readonly string[],
): void {
  for (const option of options)
    if (!choice.offered.has(normalizeOptionLabel(option)))
      choice.offered.set(normalizeOptionLabel(option), option);
}

export function noteLiveFiltering(
  choice: ListChoice,
  result: SettledPicker,
  signatureBefore: string | null,
): void {
  if (
    signatureBefore !== null &&
    signatureBefore !== "[]" &&
    result.kind === "settled" &&
    JSON.stringify(result.state.options) !== signatureBefore
  )
    choice.pickerFiltersLive = true;
}
