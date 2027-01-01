import type { Frame, Locator, Page } from "playwright";
import type { ListsBefore } from "../../listbox-relation";
import { clickPresent } from "../../present-control";
import { OPTION_ROW_SELECTOR } from "./option-readers";
import { LIST_MARK, type ListProbe, EMPTY_PROBE, probeList } from "./read-list";
import { attribute, listFacts } from "./picker-facts";
import {
  presentControl,
  evaluatePresent,
} from "../../present-control/evaluate-present";
import { resolveBoundListCombined } from "../../picker-state/bound-list";

/**
 * What each open list shows just before an action, so the list the action
 * opened or changed can be told from lists that were already there. Take it
 * before the click or the keys.
 */
export async function openListsBefore(locator: Locator): Promise<ListsBefore> {
  const alreadyExpanded =
    (await attribute(locator, "aria-expanded")) === "true" ||
    (await evaluatePresent(
      locator,
      (element) => {
        const wrapper = element.closest(
          "[role='combobox'], [data-prompt], [data-automation-id*='multiSelect' i], [data-automation-id*='selectWidget' i]",
        );
        if (!wrapper) return false;
        if (wrapper.getAttribute("aria-expanded") === "true") return true;
        return (
          wrapper.querySelector("[aria-expanded='true']") !== null &&
          wrapper.querySelectorAll(
            "input:not([type='hidden']), select, textarea, [role='combobox']",
          ).length <= 1
        );
      },
      undefined,
    ).catch(() => false));
  const facts = await listFacts(locator);
  const adjacentPopups = alreadyExpanded
    ? facts.filter((list) => list.relation === "popup" && list.adjacent)
    : [];
  const omittedMark =
    adjacentPopups.length === 1 ? adjacentPopups[0]!.mark : null;
  return Object.fromEntries(
    facts
      .filter((list) => list.mark !== omittedMark)
      .map((list) => [list.mark, list.signature]),
  );
}

/**
 * The list this control names as its own (aria-controls or aria-owns, else
 * the list its active option sits in). For a selection, an unnamed popup
 * must open during this interaction. Text lookups also track changes to
 * the suggestions already visible beside the field.
 */
export async function boundList(
  scope: Frame | Page,
  locator: Locator,
  before: ListsBefore | null,
  freshOnly = false,
  allowChanged = false,
): Promise<Locator | null> {
  const resolved = await resolveBoundListCombined(
    scope,
    locator,
    LIST_MARK,
    OPTION_ROW_SELECTOR,
    before,
    freshOnly,
    allowChanged,
  );
  return resolved.locator;
}

export async function openCustomList(
  scope: Frame | Page,
  locator: Locator,
  before: ListsBefore,
  signal?: AbortSignal,
  knownClosed = false,
): Promise<{
  list: Locator | null;
  listMark: string | null;
  inputValue?: string;
  /** The read that found the list open, rows included. */
  probe?: ListProbe;
}> {
  const checkOpen = async (): Promise<{
    open: boolean;
    list: Locator | null;
    listMark: string | null;
    inputValue: string;
    probe: ListProbe;
  }> => {
    // Resolve the bound list and read its rows in one page evaluation.
    const resolved =
      (await probeList(scope, locator, {
        before,
        freshOnly: true,
        allowChanged: false,
        readState: true,
      })) ?? EMPTY_PROBE;
    if (resolved.ariaExpanded === "true") {
      return {
        open: true,
        list: resolved.list,
        listMark: resolved.mark,
        inputValue: resolved.inputValue,
        probe: resolved,
      };
    }
    if (resolved.ariaExpanded === "false") {
      return {
        open: false,
        list: null,
        listMark: null,
        inputValue: resolved.inputValue,
        probe: resolved,
      };
    }
    const visible = resolved.list !== null && resolved.state?.visible === true;
    return {
      open: visible,
      list: visible ? resolved.list : null,
      listMark: visible ? resolved.mark : null,
      inputValue: resolved.inputValue,
      probe: resolved,
    };
  };

  // A click could close an already-open picker. On some comboboxes it only
  // focuses the input, so use the keyboard to open the popup if still closed.
  signal?.throwIfAborted();
  if (!knownClosed) {
    const pre = await checkOpen();
    if (pre.open)
      return {
        list: pre.list,
        listMark: pre.listMark,
        inputValue: pre.inputValue,
        probe: pre.probe,
      };
  }
  await clickPresent(locator, signal);
  signal?.throwIfAborted();
  const post = await checkOpen();
  if (post.open)
    return {
      list: post.list,
      listMark: post.listMark,
      inputValue: post.inputValue,
      probe: post.probe,
    };
  const element = await presentControl(locator);
  try {
    const key = await element.evaluate((node) => {
      if (!(node instanceof Element)) return null;
      if (node.matches("[role='combobox']")) return "ArrowDown";
      if (
        node.matches(
          "button[type='button'][aria-haspopup='listbox' i], input[type='button'][aria-haspopup='listbox' i]",
        )
      )
        return "Space";
      return null;
    });
    signal?.throwIfAborted();
    if (key) await element.press(key, { timeout: 0 });
  } finally {
    await element.dispose();
  }
  return { list: null, listMark: null };
}
