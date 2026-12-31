import {
  APPLY_LISTBOX_TRIGGER_SELECTOR,
  type ApplyWriteResult,
} from "@nestor/contracts";
import type { Frame, Locator, Page } from "playwright";
import {
  COMBINED_CONTROL_RESULT_STATE_ARG,
  finalizeControlResultState,
  readBaseControlResultState,
  readCombinedControlResultState,
  type CombinedControlResultBundle,
} from "./control-result-state";
import {
  collectCustomComboboxStates,
  type CustomComboboxState,
} from "./custom-combobox-state";
import {
  heldItems,
  pickLookupList,
  withListboxReader,
  type ListboxFacts,
  type ListsBefore,
} from "./listbox-relation";

import { evaluatePresent } from "./present-control/evaluate-present";

export interface PreOpenPickerSnapshot {
  isNative: boolean;
  hasSingleInnerSelect: boolean;
  ariaExpanded: string | null;
  ariaControls: string | null;
  ariaOwns: string | null;
  wrapperExpanded: boolean;
  editable: boolean;
  facts: ListboxFacts[];
  customState: CustomComboboxState | null;
  structuredPopupMark: string | null;
  committedOwnByMark: Array<{ mark: string | null; items: string[] }>;
}

export interface ShownChoicesBundle {
  labels: string[];
  value: string;
  editable: boolean;
  popupVisible: boolean | null;
  ariaExpanded: string | null;
  ariaBusy: string | null;
  activeInsideLocator: boolean;
  controlState?: NonNullable<ApplyWriteResult["controlState"]>;
}

export interface PostChooseOptionSnapshot {
  ariaExpanded: string | null;
  ariaBusy: string | null;
  controlState: NonNullable<ApplyWriteResult["controlState"]>;
  boundTarget: BoundListResolution;
}

export interface BoundListResolution {
  id: string | null;
  mark: string | null;
  structuredMark: string | null;
  facts: ListboxFacts[];
  ariaExpanded: string | null;
  ariaBusy: string | null;
  inputValue: string;
}

function findStructuredPopupMarkInPage(
  element: Element,
  markAttr: string,
  rowSelector: string,
): string | null {
  const shown = (node: Element) => {
    if (node.getClientRects().length === 0) return false;
    const style = getComputedStyle(node);
    return (
      !["hidden", "collapse"].includes(style.visibility) &&
      style.opacity !== "0"
    );
  };
  const isFloating = (node: Element) => {
    for (let at: Element | null = node; at; at = at.parentElement) {
      const position = getComputedStyle(at).position;
      if (position === "fixed" || position === "absolute") return true;
      if (at instanceof HTMLDialogElement && at.open) return true;
      try {
        if (at.matches(":popover-open")) return true;
      } catch {
        // Popover pseudo-class unsupported.
      }
    }
    return false;
  };
  const roots: Array<Document | ShadowRoot> = [document];
  const own = element.getRootNode();
  if (own instanceof ShadowRoot) roots.push(own);
  for (let i = 0; i < roots.length; i++) {
    for (const node of roots[i]!.querySelectorAll("*")) {
      if (node.shadowRoot && !roots.includes(node.shadowRoot)) {
        roots.push(node.shadowRoot);
      }
    }
  }
  const candidates = [
    ...new Set(
      roots.flatMap((root) => {
        if (
          !root.querySelector("[role='tree'], [role='menu'], [role='dialog']")
        )
          return [];
        return [
          ...root.querySelectorAll(
            "[role='tree'], [role='menu'], [role='dialog']",
          ),
        ];
      }),
    ),
  ].filter((container) => {
    if (container === element || container.contains(element)) return false;
    if (!shown(container) || !isFloating(container)) return false;
    const hasAriaRows = [...container.querySelectorAll(rowSelector)].some(
      shown,
    );
    if (hasAriaRows) return true;
    return [
      ...container.querySelectorAll(
        "input[type='checkbox'], input[type='radio'], [role='checkbox'], [role='radio']",
      ),
    ].some(shown);
  });
  if (candidates.length === 0) return null;
  const box = element.getBoundingClientRect();
  candidates.sort((left, right) => {
    const dist = (node: Element) => {
      const rect = node.getBoundingClientRect();
      const dy = Math.max(rect.top - box.bottom, box.top - rect.bottom, 0);
      const dx = Math.max(rect.left - box.right, box.left - rect.right, 0);
      return dy * dy + dx * dx;
    };
    return dist(left) - dist(right);
  });
  const chosen = candidates[0]!;
  let existing = chosen.getAttribute(markAttr);
  if (!existing) {
    existing = Math.random().toString(36).slice(2);
    chosen.setAttribute(markAttr, existing);
  }
  return existing;
}

export function buildListsBeforeFromFacts(
  facts: readonly ListboxFacts[],
  alreadyExpanded: boolean,
): ListsBefore {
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

// Fixed in-package compiled evaluator avoiding dynamic Function per call inside page.
/* eslint-disable @typescript-eslint/no-implied-eval -- fixed in-package DOM readers, never page or model code */
const compiledPreOpenPickerReader = (
  new Function(
    `return (element, arg) => {
    const isNative = element.tagName === "SELECT";
    if (isNative) {
      return {
        isNative: true,
        hasSingleInnerSelect: false,
        ariaExpanded: null,
        ariaControls: null,
        ariaOwns: null,
        wrapperExpanded: false,
        editable: false,
        facts: [],
        customState: null,
        structuredPopupMark: null,
        committedOwnByMark: [],
      };
    }
    const hasSingleInnerSelect = element.querySelectorAll("select").length === 1;
    if (hasSingleInnerSelect) {
      return {
        isNative: false,
        hasSingleInnerSelect: true,
        ariaExpanded: null,
        ariaControls: null,
        ariaOwns: null,
        wrapperExpanded: false,
        editable: false,
        facts: [],
        customState: null,
        structuredPopupMark: null,
        committedOwnByMark: [],
      };
    }
    const ariaExpanded = element.getAttribute("aria-expanded");
    const ariaControls = element.getAttribute("aria-controls");
    const ariaOwns = element.getAttribute("aria-owns");
    const wrapper = element.closest(
      "[role='combobox'], [data-prompt], [data-automation-id*='multiSelect' i], [data-automation-id*='selectWidget' i]",
    );
    const wrapperExpanded = Boolean(
      wrapper &&
        (wrapper.getAttribute("aria-expanded") === "true" ||
          (wrapper.querySelector("[aria-expanded='true']") !== null &&
            wrapper.querySelectorAll(
              "input:not([type='hidden']), select, textarea, [role='combobox']",
            ).length <= 1)),
    );
    const editable =
      element.matches("input, textarea, [contenteditable='true']") &&
      !element.matches(
        "input[type='button'], :disabled, [readonly], [aria-readonly='true']",
      );
    let facts = [];
    try {
      facts = (${withListboxReader((el, mark: string, f) => f(el, mark)).toString()})(element, arg.markAttr);
    } catch {}
    let customState = null;
    try {
      customState = (${collectCustomComboboxStates.toString()})([element], [0])[0]?.[1] ?? null;
    } catch {}
    let structuredPopupMark = null;
    if (!ariaControls && !ariaOwns && facts.length === 0) {
      try {
        structuredPopupMark = (${findStructuredPopupMarkInPage.toString()})(element, arg.markAttr, arg.rowSelector);
      } catch {}
    }
    const committedOwnByMark = [];
    const promptBox = element.closest(
      "[data-prompt], [data-automation-id*='multiSelect' i], [data-automation-id*='selectWidget' i]",
    );
    if (promptBox) {
      const lists = [...promptBox.querySelectorAll("[role='listbox']")].filter(
        (list) =>
          !list.contains(element) &&
          list.getClientRects().length > 0 &&
          getComputedStyle(list).visibility !== "hidden",
      );
      for (const list of lists) {
        const listMeta = (list.getAttribute("aria-label") ?? "") + " " + (list.getAttribute("data-automation-id") ?? "") + " " + (typeof list.className === "string" ? list.className : "");
        const listMarkedSelected = /\\b(?:selected|pill|pills|chip|chips)\\b/iu.test(listMeta);
        const items = [];
        for (const row of list.querySelectorAll("[role='option']")) {
          if (
            row.getClientRects().length === 0 ||
            getComputedStyle(row).visibility === "hidden"
          )
            continue;
          const hasRemoveAffordance =
            Boolean(
              row.querySelector(
                "button, [role='button'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i]",
              ),
            ) ||
            /(?:[×✕✖✗✘]|press\\s+delete\\s+to\\s+clear)/iu.test(
              row.textContent ?? "",
            );
          if (
            !listMarkedSelected &&
            row.getAttribute("aria-selected") !== "true" &&
            !hasRemoveAffordance
          )
            continue;
          const clone = row.cloneNode(true);
          for (const noise of clone.querySelectorAll(
            "button, [role='button'], svg, [aria-hidden='true'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i], script, style, noscript, template",
          )) {
            noise.remove();
          }
          const text = (clone.textContent ?? "")
            .replace(/,?\\s*press\\s+delete\\s+to\\s+clear\\s+value\\.?/giu, "")
            .replace(/^\\s*[×✕✖✗✘]\\s*/u, "")
            .replace(/\\s*[×✕✖✗✘]\\s*$/u, "")
            .replace(/\\s+/gu, " ")
            .trim();
          if (text) items.push(text);
        }
        if (items.length > 0) {
          committedOwnByMark.push({ mark: list.getAttribute(arg.markAttr), items });
        }
      }
    }
    return {
      isNative: false,
      hasSingleInnerSelect: false,
      ariaExpanded,
      ariaControls,
      ariaOwns,
      wrapperExpanded,
      editable,
      facts,
      customState,
      structuredPopupMark,
      committedOwnByMark,
    };
  }`,
  ) as () => (
    element: Element,
    arg: { markAttr: string; rowSelector: string },
  ) => PreOpenPickerSnapshot
)();
/* eslint-enable @typescript-eslint/no-implied-eval */

/* eslint-disable @typescript-eslint/no-implied-eval -- fixed in-package DOM readers, never page or model code */
const compiledResolveBoundList = (
  new Function(
    `return (element, arg) => {
    const ariaExpanded = element.getAttribute("aria-expanded");
    const ariaBusy = element.getAttribute("aria-busy");
    const inputValue =
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement
        ? element.value
        : (element.textContent ?? "");
    const ids = (
      element.getAttribute("aria-controls") ??
      element.getAttribute("aria-owns") ??
      ""
    ).trim().split(/\\s+/u).filter(Boolean);
    if (ids.length === 1) {
      const ownRoot = element.getRootNode();
      const targetEl =
        (ownRoot && "getElementById" in ownRoot ? ownRoot.getElementById(ids[0]) : null) ||
        document.getElementById(ids[0]);
      let mark = null;
      if (targetEl) {
        mark = targetEl.getAttribute(arg.markAttr);
        if (!mark) {
          mark = Math.random().toString(36).slice(2);
          targetEl.setAttribute(arg.markAttr, mark);
        }
      }
      return {
        id: ids[0],
        mark,
        structuredMark: null,
        facts: [],
        ariaExpanded,
        ariaBusy,
        inputValue,
      };
    }
    let facts = [];
    try {
      facts = (${withListboxReader((el, mark: string, f) => f(el, mark)).toString()})(element, arg.markAttr);
    } catch {}
    let structuredMark = null;
    if (facts.length === 0 || arg.includeStructuredFallback) {
      try {
        structuredMark = (${findStructuredPopupMarkInPage.toString()})(element, arg.markAttr, arg.rowSelector);
      } catch {}
    }
    return {
      id: null,
      mark: null,
      structuredMark,
      facts,
      ariaExpanded,
      ariaBusy,
      inputValue,
    };
  }`,
  ) as () => (
    element: Element,
    arg: {
      markAttr: string;
      rowSelector: string;
      includeStructuredFallback: boolean;
    },
  ) => BoundListResolution
)();
/* eslint-enable @typescript-eslint/no-implied-eval */

/* eslint-disable @typescript-eslint/no-implied-eval -- fixed in-package DOM readers, never page or model code */
const compiledShownChoicesReader = (
  new Function(
    `return async (element, arg) => {
    if (arg.blurFirst) {
      const root = element.getRootNode();
      const active = root && "activeElement" in root ? root.activeElement : null;
      if (active instanceof HTMLElement && element.contains(active)) {
        active.blur();
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    let composite = null;
    try {
      composite = (${collectCustomComboboxStates.toString()})([element], [0])[0]?.[1] ?? null;
    } catch {}
    const inPopup = (node) =>
      Boolean(
        arg.popupMark &&
        node.closest("[" + arg.markAttr + '="' + arg.popupMark + '"]'),
      );
    const visible = (node) =>
      node.getClientRects().length > 0 &&
      !node.closest('[hidden], [inert], [aria-hidden="true"]') &&
      getComputedStyle(node).visibility !== "hidden";
    const rootEl = element.closest(
      "[class*='__control'], [class*='-control'], .select-shell, [class*='select-shell'], [data-prompt], [data-automation-id*='multiSelect' i]",
    );
    const isChipActionButton = (node) =>
      node.matches(
        "button, [role='button'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i]",
      );
    const cleanChip = (node) => {
      const clone = node.cloneNode(true);
      for (const noise of clone.querySelectorAll(
        "button, [role='button'], svg, [aria-hidden='true'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i], script, style, noscript, template",
      )) {
        noise.remove();
      }
      const raw = (clone.textContent ?? "").trim() || (node.innerText ?? "");
      return raw
        .replace(/,?\\s*press\\s+delete\\s+to\\s+clear\\s+value\\.?/giu, "")
        .replace(/^\\s*[×✕✖✗✘]\\s*/u, "")
        .replace(/\\s*[×✕✖✗✘]\\s*$/u, "")
        .replace(/\\s+/gu, " ")
        .trim();
    };
    const rawChipNodes = rootEl
      ? [
          ...rootEl.querySelectorAll(
            "[class*='multi-value__label'], [class*='multiValue'] [class*='label' i], [role='listitem'], [role='list'] li, [class*='chip' i], [class*='pill' i], [class*='token' i]",
          ),
        ].filter(
          (chip) =>
            chip !== element &&
            !chip.contains(element) &&
            !inPopup(chip) &&
            !isChipActionButton(chip) &&
            visible(chip) &&
            cleanChip(chip).length > 0,
        )
      : [];
    const chipNodes = rawChipNodes.filter(
      (chip) =>
        chip.getAttribute("role") !== "list" &&
        chip.tagName !== "UL" &&
        chip.tagName !== "OL" &&
        !rawChipNodes.some((other) => other !== chip && chip.contains(other)),
    );
    const chips = chipNodes.map(cleanChip).filter(Boolean);
    const editable =
      !element.matches(":disabled, [readonly], [aria-readonly='true']") &&
      (element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement ||
        element.isContentEditable);
    const value =
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement
        ? element.value
        : (element.innerText ?? element.textContent ?? "");
    const listboxTrigger =
      element.matches(arg.triggerSelector) ||
      element.matches(
        "[role='combobox']:not(input, textarea, [contenteditable='true'])",
      );
    let facts = [];
    if (!listboxTrigger) {
      try {
        facts = (${withListboxReader((el, mark: string, f) => f(el, mark)).toString()})(element, arg.markAttr);
      } catch {}
    }
    let popupVisible = null;
    if (arg.popupMark) {
      const ownRoot = element.getRootNode();
      const selector = "[" + arg.markAttr + '="' + arg.popupMark + '"]';
      const popupEl =
        (ownRoot && "querySelector" in ownRoot ? ownRoot.querySelector(selector) : null) ||
        document.querySelector(selector);
      if (!popupEl) {
        popupVisible = false;
      } else {
        const style = getComputedStyle(popupEl);
        popupVisible =
          popupEl.getClientRects().length > 0 &&
          !["hidden", "collapse"].includes(style.visibility) &&
          style.opacity !== "0";
      }
    }
    const activeRoot = element.getRootNode();
    const activeEl =
      activeRoot && "activeElement" in activeRoot ? activeRoot.activeElement : null;
    const activeInsideLocator = Boolean(
      activeEl instanceof HTMLElement && element.contains(activeEl),
    );
    let stateBundle = null;
    if (arg.includeControlState) {
      try {
        const base = (${readBaseControlResultState.toString()})(element, arg.stateArg.listboxTriggerSelector);
        if (base) {
          const ownList = !base.isListboxTrigger && !base.isNonInputCombobox
            ? facts.filter((l) => l.relation === "own")
            : [];
          stateBundle = {
            base,
            custom: !base.present || base.secret || base.isSelect || base.isToggle ? null : composite,
            ownListboxItems:
              !base.present || base.secret || base.isSelect || base.isToggle || base.isListboxTrigger || base.isNonInputCombobox
                ? null
                : ownList.length
                  ? ownList.flatMap((l) => l.items)
                  : null,
          };
        }
      } catch {}
    }
    return {
      composite,
      ownLabels: [...chips, element.getAttribute("aria-valuetext") ?? ""],
      value,
      editable,
      listboxTrigger,
      facts,
      popupVisible,
      ariaExpanded: element.getAttribute("aria-expanded"),
      ariaBusy: element.getAttribute("aria-busy"),
      activeInsideLocator,
      stateBundle,
    };
  }`,
  ) as () => (
    element: Element,
    arg: {
      triggerSelector: string;
      markAttr: string;
      popupMark: string | null;
      blurFirst: boolean;
      includeControlState: boolean;
      stateArg: typeof COMBINED_CONTROL_RESULT_STATE_ARG;
    },
  ) => Promise<{
    composite: CustomComboboxState | null;
    ownLabels: string[];
    value: string;
    editable: boolean;
    listboxTrigger: boolean;
    facts: ListboxFacts[];
    popupVisible: boolean | null;
    ariaExpanded: string | null;
    ariaBusy: string | null;
    activeInsideLocator: boolean;
    stateBundle: CombinedControlResultBundle | null;
  }>
)();
/* eslint-enable @typescript-eslint/no-implied-eval */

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
/* eslint-enable @typescript-eslint/no-implied-eval */

export interface ListProbeArg {
  markAttr: string;
  rowSelector: string;
  loadingSource: string;
  resolve: boolean;
  listSelector: string | null;
  before: ListsBefore | null;
  freshOnly: boolean;
  allowChanged: boolean;
  readState: boolean;
  blur: boolean;
  frame: boolean;
  waitMs: number;
  minWakeMs: number;
}

export interface ListProbeRaw<Raw> {
  blurred: boolean;
  ariaExpanded: string | null;
  ariaBusy: string | null;
  inputValue: string;
  selector: string | null;
  mark: string | null;
  raw: Raw | null;
}

/**
 * One page evaluation that resolves the control's bound list (the same
 * resolution and pick as resolveBoundListCombined + pickLookupList), reads
 * that list's rows (the same reader as readList), and can first blur, draw a
 * frame or wait for the DOM to stay still. Fixed in-package code only.
 */
export function compileListProbe<Raw>(
  readRaw: (
    element: Element,
    input: { loadingSource: string; rowSelector: string },
  ) => Raw,
): (element: Element, arg: ListProbeArg) => Promise<ListProbeRaw<Raw>> {
  /* eslint-disable @typescript-eslint/no-implied-eval -- fixed in-package DOM readers, never page or model code */
  return (
    new Function(
      `return async (element, arg) => {
    const resolveBound = (${compiledResolveBoundList.toString()});
    const pick = (${pickLookupList.toString()});
    const readRaw = (${readRaw.toString()});
    let blurred = false;
    if (arg.blur) {
      const root = element.getRootNode();
      const active = root && "activeElement" in root ? root.activeElement : null;
      if (active instanceof HTMLElement && element.contains(active)) {
        active.blur();
        blurred = true;
      }
    }
    if (arg.frame) {
      await new Promise((resolve) => {
        let settled = false;
        let rafId = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(fallback);
          if (rafId !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
          resolve();
        };
        const fallback = setTimeout(finish, 32);
        if (!document.hidden && typeof requestAnimationFrame === "function") {
          rafId = requestAnimationFrame(() => setTimeout(finish, 0));
        } else {
          setTimeout(finish, 0);
        }
      });
    }
    const deepQuery = (selector) => {
      const out = [];
      const roots = [document];
      for (let i = 0; i < roots.length; i++) {
        for (const node of roots[i].querySelectorAll("*")) {
          if (node.matches(selector)) out.push(node);
          if (node.shadowRoot) roots.push(node.shadowRoot);
        }
      }
      return out;
    };
    const target = (selector) => {
      if (!selector) return null;
      const found = deepQuery(selector);
      return found.length === 1 && found[0].isConnected ? found[0] : null;
    };
    const locate = () => {
      if (!arg.resolve) {
        return {
          ariaExpanded: element.getAttribute("aria-expanded"),
          ariaBusy: element.getAttribute("aria-busy"),
          inputValue:
            element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
              ? element.value
              : (element.textContent ?? ""),
          selector: arg.listSelector,
          mark: null,
        };
      }
      const r = resolveBound(element, {
        markAttr: arg.markAttr,
        rowSelector: arg.rowSelector,
        includeStructuredFallback: true,
      });
      let selector = null;
      let mark = null;
      if (r.id) {
        selector = '[id="' + r.id.replace(/["\\\\]/gu, "\\\\$&") + '"]';
        mark = r.mark;
      } else {
        const picked = pick(r.facts, arg.before, arg.freshOnly, arg.allowChanged);
        const chosen = picked ?? r.structuredMark;
        if (chosen) {
          selector = "[" + arg.markAttr + '="' + chosen + '"]';
          mark = chosen;
        }
      }
      return {
        ariaExpanded: r.ariaExpanded,
        ariaBusy: r.ariaBusy,
        inputValue: r.inputValue,
        selector,
        mark,
      };
    };
    if (arg.waitMs > 0) {
      const first = locate();
      const list = target(first.selector);
      await new Promise((resolve) => {
        const started = performance.now();
        let done = false;
        let timer = null;
        let observer = null;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          observer?.disconnect();
          resolve();
        };
        timer = setTimeout(finish, arg.waitMs);
        // Our own marks are not the page changing.
        const relevant = (record) =>
          !(record.type === "attributes" && (record.attributeName ?? "").startsWith("data-nestor-"));
        observer = new MutationObserver((records) => {
          if (done || !records.some(relevant)) return;
          const elapsed = performance.now() - started;
          clearTimeout(timer);
          timer = setTimeout(
            finish,
            Math.max(0, Math.min(arg.minWakeMs - elapsed, arg.waitMs - elapsed)),
          );
        });
        const options = { subtree: true, childList: true, attributes: true, characterData: true };
        const watched = new Set([document]);
        const ownRoot = element.getRootNode();
        if (ownRoot instanceof ShadowRoot) watched.add(ownRoot);
        if (list) {
          watched.add(list);
          const listRoot = list.getRootNode();
          if (listRoot instanceof ShadowRoot) watched.add(listRoot);
          if (list.shadowRoot) watched.add(list.shadowRoot);
        }
        for (const node of watched) observer.observe(node, options);
      });
    }
    const at = locate();
    let raw = null;
    if (arg.readState) {
      const list = target(at.selector);
      if (list) {
        try {
          raw = readRaw(list, { loadingSource: arg.loadingSource, rowSelector: arg.rowSelector });
        } catch {
          raw = null;
        }
      }
    }
    return { blurred, ...at, raw };
  }`,
    ) as () => (
      element: Element,
      arg: ListProbeArg,
    ) => Promise<ListProbeRaw<Raw>>
  )();
  /* eslint-enable @typescript-eslint/no-implied-eval */
}

export async function inspectPickerBeforeAction(
  locator: Locator,
  markAttr: string,
  rowSelector: string,
): Promise<PreOpenPickerSnapshot> {
  const result = await evaluatePresent(locator, compiledPreOpenPickerReader, {
    markAttr,
    rowSelector,
  });
  // Support minimal mock locators in unit tests that return boolean `true` for
  // the initial native-select check.
  if (typeof result === "boolean") {
    return {
      isNative: result,
      hasSingleInnerSelect: false,
      ariaExpanded: null,
      ariaControls: null,
      ariaOwns: null,
      wrapperExpanded: false,
      editable: false,
      facts: [],
      customState: null,
      structuredPopupMark: null,
      committedOwnByMark: [],
    };
  }
  return result;
}

/** Selector each bound-list locator was built from, so later reads can find the same list in one page evaluation. */
const boundListSelectors = new WeakMap<Locator, string>();

export function boundListLocator(
  scope: Frame | Page,
  selector: string,
): Locator {
  const locator = scope.locator(selector);
  boundListSelectors.set(locator, selector);
  return locator;
}

export function boundListSelector(list: Locator): string | null {
  return boundListSelectors.get(list) ?? null;
}

export function boundListIdSelector(id: string): string {
  return `[id="${id.replace(/["\\]/gu, "\\$&")}"]`;
}

export function resolveBoundLocatorFromFacts(
  scope: Frame | Page,
  resolution: BoundListResolution,
  markAttr: string,
  before: ListsBefore | null,
  freshOnly: boolean,
  allowChanged: boolean,
): { locator: Locator | null; mark: string | null } {
  if (resolution.id) {
    return {
      locator: boundListLocator(scope, boundListIdSelector(resolution.id)),
      mark: resolution.mark,
    };
  }
  const mark = pickLookupList(
    resolution.facts,
    before,
    freshOnly,
    allowChanged,
  );
  if (mark) {
    return {
      locator: boundListLocator(scope, `[${markAttr}="${mark}"]`),
      mark,
    };
  }
  if (resolution.structuredMark) {
    return {
      locator: boundListLocator(
        scope,
        `[${markAttr}="${resolution.structuredMark}"]`,
      ),
      mark: resolution.structuredMark,
    };
  }
  return { locator: null, mark: null };
}

export async function resolveBoundListCombined(
  scope: Frame | Page,
  locator: Locator,
  markAttr: string,
  rowSelector: string,
  before: ListsBefore | null,
  freshOnly = false,
  allowChanged = false,
): Promise<{
  locator: Locator | null;
  mark: string | null;
  ariaExpanded: string | null;
  ariaBusy: string | null;
  inputValue: string;
}> {
  const resolution = await evaluatePresent(locator, compiledResolveBoundList, {
    markAttr,
    rowSelector,
    includeStructuredFallback: true,
  }).catch(() => null);
  if (!resolution) {
    return {
      locator: null,
      mark: null,
      ariaExpanded: null,
      ariaBusy: null,
      inputValue: "",
    };
  }
  const picked = resolveBoundLocatorFromFacts(
    scope,
    resolution,
    markAttr,
    before,
    freshOnly,
    allowChanged,
  );
  return {
    ...picked,
    ariaExpanded: resolution.ariaExpanded,
    ariaBusy: resolution.ariaBusy,
    inputValue: resolution.inputValue,
  };
}

export async function readShownChoicesCombined(
  locator: Locator,
  markAttr: string,
  popupMark?: string | null,
  blurFirst = false,
  includeControlState = false,
): Promise<ShownChoicesBundle> {
  const raw = await evaluatePresent(locator, compiledShownChoicesReader, {
    triggerSelector: APPLY_LISTBOX_TRIGGER_SELECTOR,
    markAttr,
    popupMark: popupMark ?? null,
    blurFirst,
    includeControlState,
    stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
  });
  const held = raw.listboxTrigger
    ? []
    : (heldItems(raw.facts.filter((list) => list.mark !== popupMark)) ?? []);
  const clean = (value: string) => value.replace(/\s+/gu, " ").trim();
  const cleanHeldItem = (value: string) =>
    value
      .replace(/,?\s*press\s+delete\s+to\s+clear\s+value\.?/giu, "")
      .replace(/^\s*[×✕✖✗✘]\s*/u, "")
      .replace(/\s*[×✕✖✗✘]\s*$/u, "")
      .replace(/\s+/gu, " ")
      .trim();
  return {
    labels: [
      ...new Set(
        [
          raw.composite?.selectedOptionLabel ?? "",
          ...(raw.composite?.selectedItems ?? []),
          ...raw.ownLabels,
          ...held.map(cleanHeldItem),
        ]
          .map(clean)
          .filter(Boolean),
      ),
    ],
    value: clean(raw.value),
    editable: raw.editable,
    popupVisible: raw.popupVisible,
    ariaExpanded: raw.ariaExpanded,
    ariaBusy: raw.ariaBusy,
    activeInsideLocator: raw.activeInsideLocator,
    ...(includeControlState && raw.stateBundle
      ? { controlState: finalizeControlResultState(raw.stateBundle) }
      : {}),
  };
}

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
