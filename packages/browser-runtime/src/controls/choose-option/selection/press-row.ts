import type { ApplyWriteResult } from "@nestor/contracts";
import type { Locator } from "playwright";
import { IDLE_MS, STABLE_MS, POLL_MS, pause } from "../timing";
import { normalizeOptionLabel, exactName } from "../labels";
import {
  OPTION_ROW_SELECTOR,
  withOptionReaders,
} from "../list-state/option-readers";
import { LIST_MARK, readList } from "../list-state/read-list";
import { attribute } from "../list-state/picker-facts";
import { closeList } from "../list-state/close-list";
import { evaluatePresent } from "../../present-control/evaluate-present";
import { readShownChoicesCombined } from "../../picker-state/shown-choices";

/**
 * Presses the row by what it says, not where it sits: a list that redraws as
 * it scrolls puts a different choice at the same position. Supports flat
 * [role='option'] rows as well as hierarchical treeitem/menuitem rows and
 * nested checkbox/radio prompt items.
 */
export async function pressRow(list: Locator, text: string): Promise<void> {
  const clicked = await evaluatePresent(
    list,
    withOptionReaders(
      (
        element,
        input: { wanted: string; rowSelector: string },
        nodes,
        label,
        rowElements,
        rowLabelFn,
        optionLabels,
      ) => {
        const normalize = (value: string) =>
          value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
        const drawn = (node: Element) =>
          node.getClientRects().length > 0 &&
          !["hidden", "collapse"].includes(getComputedStyle(node).visibility) &&
          getComputedStyle(node).opacity !== "0";
        const descendants = nodes(element);
        const rows = rowElements(descendants, input.rowSelector, drawn);
        const names = optionLabels(rows, label, rowLabelFn);
        const matched = rows.find(
          (row) =>
            row.closest("[aria-disabled='true'], [disabled]") === null &&
            normalize(names.get(row)!) === input.wanted,
        );
        if (!matched) return false;
        const row = matched as HTMLElement;
        row.scrollIntoView({ block: "nearest", inline: "nearest" });
        // For prompt rows containing a native checkbox or radio input (not
        // inside a nested child group), click the input so native toggle state
        // updates and bubbles to row listeners.
        const innerToggle =
          row instanceof HTMLInputElement
            ? row
            : ([
                ...row.querySelectorAll(
                  "input[type='checkbox'], input[type='radio']",
                ),
              ].find(
                (toggle) =>
                  drawn(toggle) &&
                  toggle.closest("[role='group']") ===
                    row.closest("[role='group']") &&
                  toggle.closest("[role='treeitem']") ===
                    row.closest("[role='treeitem']"),
              ) ?? null);
        const pressTarget = (innerToggle ?? row) as HTMLElement;
        const box = pressTarget.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        // What a person's pointer would touch inside the row, such as its link or checkbox.
        const hit = (
          pressTarget.getRootNode() as Document | ShadowRoot
        ).elementFromPoint(x, y);
        const target =
          innerToggle ?? (hit && pressTarget.contains(hit) ? hit : pressTarget);
        const mouse = {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: window,
          clientX: x,
          clientY: y,
          button: 0,
        };
        const pointer = {
          ...mouse,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
        };
        target.dispatchEvent(new PointerEvent("pointerover", pointer));
        target.dispatchEvent(new MouseEvent("mouseover", mouse));
        target.dispatchEvent(new PointerEvent("pointermove", pointer));
        target.dispatchEvent(new MouseEvent("mousemove", mouse));
        target.dispatchEvent(
          new PointerEvent("pointerdown", { ...pointer, buttons: 1 }),
        );
        target.dispatchEvent(
          new MouseEvent("mousedown", { ...mouse, buttons: 1 }),
        );
        target.dispatchEvent(new PointerEvent("pointerup", pointer));
        target.dispatchEvent(new MouseEvent("mouseup", mouse));
        target.dispatchEvent(new MouseEvent("click", { ...mouse, detail: 1 }));
        return true;
      },
    ),
    {
      wanted: normalizeOptionLabel(text),
      rowSelector: OPTION_ROW_SELECTOR,
    },
  );
  if (clicked) return;
  await evaluatePresent(
    list.getByRole("option", { name: exactName(text) }).first(),
    (node) => {
      (node as HTMLElement).click();
    },
    undefined,
  );
}

/**
 * Expands collapsed hierarchical branches (aria-expanded="false") inside an
 * open popup tree/menu so nested leaves can be inspected and chosen.
 */
export async function expandCollapsedBranches(
  list: Locator,
  wanted: string,
  signal?: AbortSignal,
): Promise<void> {
  const MAX_ROUNDS = 3;
  const MAX_CLICKS_PER_ROUND = 12;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    signal?.throwIfAborted();
    const step = await evaluatePresent(
      list,
      withOptionReaders(
        (
          element,
          input: { wanted: string; rowSelector: string; maxClicks: number },
          nodes,
          label,
          rowElements,
          rowLabelFn,
          optionLabels,
        ) => {
          const normalize = (value: string) =>
            value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
          const drawn = (node: Element) =>
            node.getClientRects().length > 0 &&
            !["hidden", "collapse"].includes(
              getComputedStyle(node).visibility,
            ) &&
            getComputedStyle(node).opacity !== "0";
          const descendants = nodes(element);
          const rows = rowElements(descendants, input.rowSelector, drawn);
          const names = optionLabels(rows, label, rowLabelFn);
          if (
            rows.some(
              (row) =>
                row.closest("[aria-disabled='true'], [disabled]") === null &&
                normalize(names.get(row)!) === input.wanted,
            )
          ) {
            return { found: true, expanded: 0 };
          }
          const collapsed = rows.filter(
            (row) =>
              row.closest("[aria-disabled='true'], [disabled]") === null &&
              (row.getAttribute("aria-expanded") === "false" ||
                row.querySelector("[aria-expanded='false']") !== null),
          );
          let expanded = 0;
          for (const branch of collapsed.slice(0, input.maxClicks)) {
            const toggle =
              branch.querySelector<HTMLElement>("[aria-expanded='false']") ??
              (branch as HTMLElement);
            toggle.click();
            expanded++;
          }
          return { found: false, expanded };
        },
      ),
      {
        wanted,
        rowSelector: OPTION_ROW_SELECTOR,
        maxClicks: MAX_CLICKS_PER_ROUND,
      },
    ).catch(() => ({ found: false, expanded: 0 }));
    if (step.found || step.expanded === 0) return;
    await pause(200, signal);
  }
}

/**
 * Presses the row and reports what the control then holds. The result is a
 * success only when that is the row the model asked for; anything else is
 * returned as what the picker shows, so the model sees the actual answer.
 */
export async function selectRow(
  list: Locator,
  locator: Locator,
  text: string,
  signal?: AbortSignal,
  knownPopupMark?: string | null,
  knownBeforeValue?: string,
): Promise<ApplyWriteResult> {
  signal?.throwIfAborted();
  const popupMark =
    knownPopupMark !== undefined && knownPopupMark !== null
      ? knownPopupMark
      : await attribute(list, LIST_MARK).catch(() => null);
  const beforeValue =
    knownBeforeValue !== undefined
      ? knownBeforeValue.replace(/\s+/gu, " ").trim()
      : (await readShownChoicesCombined(locator, LIST_MARK, popupMark)).value;
  signal?.throwIfAborted();
  await pressRow(list, text);
  const wanted = normalizeOptionLabel(text);
  const matches = (value: string) => normalizeOptionLabel(value) === wanted;
  let lookupCommitted = false;
  const matchingChoice = (
    shown: Awaited<ReturnType<typeof readShownChoicesCombined>>,
  ) =>
    shown.labels.find(matches) ??
    (shown.labels.length === 0 &&
    matches(shown.value) &&
    (!shown.editable || shown.value !== beforeValue || lookupCommitted)
      ? shown.value
      : undefined);
  // A picker may commit a moment after the press. Search text alone does
  // not prove that anything was selected.
  const pressedAt = Date.now();
  let shown = await readShownChoicesCombined(
    locator,
    LIST_MARK,
    popupMark,
    false,
    true,
  );
  let lastKey = "";
  let stableSince = pressedAt;
  let listConfirmedClosed = false;
  for (;;) {
    signal?.throwIfAborted();
    const fastClosed =
      shown.ariaExpanded === "false" || shown.popupVisible === false;
    if (fastClosed) {
      lookupCommitted = true;
      listConfirmedClosed = true;
    } else {
      const popup = await readList(list);
      const closed =
        popup?.visible === false ||
        (popup === null && (await list.count()) === 0);
      lookupCommitted ||= closed;
      listConfirmedClosed = closed;
    }
    if (matchingChoice(shown)) break;
    const key = JSON.stringify({
      labels: shown.labels,
      value: shown.value,
      editable: shown.editable,
    });
    if (key !== lastKey) {
      lastKey = key;
      stableSince = Date.now();
    }
    if (
      Date.now() - stableSince >= STABLE_MS ||
      Date.now() - pressedAt >= IDLE_MS
    )
      break;
    await pause(POLL_MS, signal);
    shown = await readShownChoicesCombined(
      locator,
      LIST_MARK,
      popupMark,
      false,
      true,
    );
  }
  let retained: Awaited<ReturnType<typeof readShownChoicesCombined>>;
  if (listConfirmedClosed) {
    // Popup is already closed: blur focus if it remains inside the control so
    // blur-clear widgets still get verified after leaving the field.
    retained = shown.activeInsideLocator
      ? await readShownChoicesCombined(
          locator,
          LIST_MARK,
          popupMark,
          true,
          true,
        )
      : shown;
  } else {
    await closeList(locator, list, signal);
    retained = await readShownChoicesCombined(
      locator,
      LIST_MARK,
      popupMark,
      false,
      true,
    );
  }
  const match = matchingChoice(retained);
  if (match) {
    const confirmedClosed =
      listConfirmedClosed &&
      (retained.ariaExpanded === "false" || retained.popupVisible === false);
    return {
      ok: true,
      observedValue: match,
      ...(confirmedClosed && retained.controlState
        ? {
            controlState: retained.controlState,
            optionList: {
              open: false,
              busy: retained.ariaBusy === "true",
              options: [],
              complete: false,
            },
          }
        : {}),
    };
  }
  const values =
    retained.labels.length > 0
      ? retained.labels
      : retained.value
        ? [retained.value]
        : [];

  return {
    ok: false,
    error: values.length
      ? `After "${text}" was pressed the picker shows ${values.map((value) => `"${value}"`).join(", ")}, so "${text}" is not what it holds.`
      : `"${text}" was pressed, but the picker shows no choice.`,
  };
}
