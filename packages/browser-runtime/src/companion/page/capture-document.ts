import type { RawApplyPage } from "@nestor/contracts";
import {
  collectCustomComboboxStates,
  type CustomComboboxState,
} from "../../controls/custom-combobox-state";
import {
  readFieldValidation,
  readPressability,
} from "../../page/element-state";
import { createListboxReader } from "../../controls/listbox-relation";
import { pressableLabel } from "../../page/pressable-label";
import { visiblePageText } from "../../page/visible-page-text";
import type { APPLY_PAGE_SELECTORS } from "../../page-mechanics/observation/selectors";
import { collectApplyDocumentSnapshot } from "../../page-mechanics/observation/collect-document-snapshot";
import { readApplySummaryRows } from "../../page-mechanics/observation/summary-rows";
import type { ApplicationFinalControlKind } from "../../shared/submission-types";

export interface NativeControl {
  binding: string;
  ordinal: number;
  label: string;
  kind: ApplicationFinalControlKind;
  formIndex: number;
  actionUrl: string;
  actionMethod: string;
  actionTarget: string;
}

interface Registry {
  ids: WeakMap<Element, Record<string, string>>;
  nodes: Map<string, WeakRef<Element>>;
  counts: Record<string, number>;
}

export type Snapshot = {
  page: RawApplyPage;
  native: NativeControl[];
  customEntries: ReadonlyArray<readonly [number, CustomComboboxState | null]>;
  heldEntries: ReadonlyArray<readonly [number, string[] | null]>;
};

// Serialized with the existing self-contained DOM readers. Keep all identities in
// the CDP-owned object so the page cannot see or copy them when cloning a field.
function capture(
  this: Registry,
  collect: typeof collectApplyDocumentSnapshot,
  summary: typeof readApplySummaryRows,
  label: typeof pressableLabel,
  pressability: typeof readPressability,
  validation: typeof readFieldValidation,
  text: typeof visiblePageText,
  collectCustom: typeof collectCustomComboboxStates,
  createListbox: typeof createListboxReader,
  selectors: typeof APPLY_PAGE_SELECTORS,
  finalSelector: string,
  prefix: string,
  ...closed: ShadowRoot[]
): Snapshot {
  const elements: Element[] = [];
  const all = Object.values(selectors).join(",") + ",dl";
  const visit = (root: Document | ShadowRoot) => {
    elements.push(...root.querySelectorAll(all));
    for (const node of root.querySelectorAll("*"))
      if (node.shadowRoot) visit(node.shadowRoot);
  };
  visit(document);
  closed.forEach(visit);
  const identify = (node: Element, kind: string) => {
    const ids = this.ids.get(node) ?? {};
    this.ids.set(node, ids);
    if (!ids[kind]) {
      const ordinal = this.counts[kind] ?? 0;
      const ref = prefix + kind + ordinal;
      this.counts[kind] = ordinal + 1;
      ids[kind] = ref;
      this.nodes.set(ref, new WeakRef(node));
    }
    return ids[kind];
  };
  const page: RawApplyPage = {
    ...collect(elements, { ...selectors, controlRefPrefix: prefix }, true),
    stepLabel:
      document
        .querySelector<HTMLElement>("[aria-current=step],[role=progressbar]")
        ?.innerText.trim() || null,
    openedTabs: [],
    summaryRows: summary(elements.filter((el) => el.matches("dl"))),
  };
  for (const root of closed) page.bodyText += "\n" + text(root);
  const kinds = { controls: "c", actions: "a", links: "l", clickables: "e" };
  for (const group of Object.keys(kinds) as (keyof typeof kinds)[]) {
    const matches = elements.filter((el) => el.matches(selectors[group]));
    for (const entry of page[group]) {
      const node = matches[entry.index]!;
      entry.ref = identify(node, kinds[group]);
      if ("disabled" in entry) {
        const state = pressability(node);
        entry.disabled ||= state.inert || state.disabled;
        const scope =
          (node as HTMLInputElement).form ??
          node.closest("form,[role=form],[role=dialog],dialog");
        if (scope) entry.scopeKey = "scope:" + identify(scope, "s");
      }
      if ("inputType" in entry) Object.assign(entry, validation(node, text));
      else entry.label = label.call(node) || entry.label;
    }
  }
  const native: NativeControl[] = [];
  document
    .querySelectorAll<HTMLButtonElement | HTMLInputElement>(finalSelector)
    .forEach((node, ordinal) => {
      const form = node.form,
        rect = node.getBoundingClientRect(),
        style = getComputedStyle(node);
      const type = (node.getAttribute("type") ?? "").toLowerCase();
      if (
        !form ||
        node.matches(":disabled,[aria-disabled=true]") ||
        !rect.width ||
        !rect.height ||
        style.display === "none" ||
        style.visibility === "hidden" ||
        Number(style.opacity) <= 0
      )
        return;
      if (node instanceof HTMLButtonElement && type && type !== "submit")
        return;
      const fallback =
        location.protocol === "https:" || location.protocol === "http:"
          ? location.origin + location.pathname + location.search
          : location.href;
      const url = URL.parse(
        node.getAttribute("formaction") ||
          form.getAttribute("action") ||
          fallback,
        document.baseURI,
      );
      native.push({
        binding: identify(node, "n"),
        ordinal,
        kind:
          node instanceof HTMLButtonElement
            ? "button"
            : type === "submit"
              ? "input_submit"
              : "input_image",
        label: [
          node.getAttribute("aria-label"),
          node.title,
          node.getAttribute("value"),
          node.textContent,
          node.getAttribute("name"),
        ]
          .filter((value) => typeof value === "string")
          .join(" ")
          .replace(/\s+/gu, " ")
          .trim(),
        formIndex: Array.from(document.forms).indexOf(form),
        actionUrl: url?.href ?? "about:blank",
        actionMethod: (
          node.getAttribute("formmethod") ??
          form.getAttribute("method") ??
          "GET"
        ).toUpperCase(),
        actionTarget:
          node.getAttribute("formtarget") ??
          form.getAttribute("target") ??
          "_self",
      });
    });
  const matchedControls = elements.filter((el) =>
    el.matches(selectors.controls),
  );
  const customIndexes = page.controls
    .filter(
      (control) =>
        control.tagName !== "select" &&
        !["checkbox", "radio", "file", "password"].includes(
          control.inputType,
        ) &&
        !["checkbox", "radio"].includes(control.role),
    )
    .map((control) => control.index);
  const heldIndexes = page.controls
    .filter(
      (control) =>
        control.tagName !== "select" &&
        (control.role === "combobox" ||
          (["input", "textarea"].includes(control.tagName) &&
            ["text", "search", "", "textarea"].includes(control.inputType))),
    )
    .map((control) => control.index);
  let customEntries: ReadonlyArray<
    readonly [number, CustomComboboxState | null]
  > = [];
  try {
    if (customIndexes.length)
      customEntries = collectCustom(matchedControls, customIndexes);
  } catch {
    /* ignore custom combobox read failure */
  }
  let heldEntries: ReadonlyArray<readonly [number, string[] | null]> = [];
  try {
    if (heldIndexes.length) {
      const readFacts = createListbox(
        matchedControls,
        selectors.listboxTriggers,
      );
      heldEntries = heldIndexes.map((index) => {
        const element = matchedControls[index];
        const own = element
          ? readFacts(element, "").filter((list) => list.relation === "own")
          : [];
        return [
          index,
          own.length ? own.flatMap((list) => list.items) : null,
        ] as const;
      });
    }
  } catch {
    /* ignore held items read failure */
  }
  return { page, native, customEntries, heldEntries };
}

export const reader = `function(...args) {
  return (${capture.toString()}).call(this,
    ${collectApplyDocumentSnapshot.toString()},${readApplySummaryRows.toString()},
    ${pressableLabel.toString()},${readPressability.toString()},${readFieldValidation.toString()},${visiblePageText.toString()},
    ${collectCustomComboboxStates.toString()},${createListboxReader.toString()},...args)
}`;
