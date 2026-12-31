import {
  isVerificationCodeControl,
  type RawApplyPage,
} from "@nestor/contracts";

import {
  collectCustomComboboxStates,
  type CustomComboboxState,
} from "../custom-combobox-state";
import { readFieldValidation, readPressability } from "../element-state";
import { createListboxReader } from "../listbox-relation";
import { pressableLabel } from "../pressable-label";
import { visiblePageText } from "../visible-page-text";
import type { CompanionTab } from "./companion-tab";
import { APPLY_PAGE_SELECTORS } from "../page-mechanics/selectors";
import { collectApplyDocumentSnapshot } from "../page-mechanics/collect-document-snapshot";
import { readApplySummaryRows } from "../page-mechanics/summary-rows";
import { applyObservedControlEnrichment } from "../page-mechanics/observed-controls";
import type { FrameWorld } from "./tab/tab-state";
import type { ApplicationFinalControlKind } from "../submission-hands/submission-types";
import { APPLICATION_FINAL_CONTROL_SELECTOR } from "../submission-hands/read-form";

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
type Snapshot = {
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
const reader = `function(...args) {
  return (${capture.toString()}).call(this,
    ${collectApplyDocumentSnapshot.toString()},${readApplySummaryRows.toString()},
    ${pressableLabel.toString()},${readPressability.toString()},${readFieldValidation.toString()},${visiblePageText.toString()},
    ${collectCustomComboboxStates.toString()},${createListboxReader.toString()},...args)
}`;

async function captureFrame(tab: CompanionTab, world: FrameWorld) {
  const roots: string[] = [];
  try {
    for (const backendNodeId of world.closedRoots) {
      const { node } = await tab.send<{
        node: { backendNodeId: number; shadowRootType: string };
      }>("DOM.describeNode", { backendNodeId }, world.sessionId);
      if (node.shadowRootType === "closed")
        roots.push(await tab.resolve(world, node.backendNodeId));
    }
    const snapshot = await tab.call<Snapshot>(
      world,
      reader,
      [APPLY_PAGE_SELECTORS, APPLICATION_FINAL_CONTROL_SELECTOR, world.prefix],
      roots,
    );
    const { page, native, customEntries, heldEntries } = snapshot;
    const customStates = new Map<number, CustomComboboxState>();
    for (const [index, state] of customEntries) {
      if (state) customStates.set(index, state);
    }
    const held = new Map<number, string[]>(
      heldEntries.flatMap(([index, items]) =>
        items ? [[index, items] as [number, string[]]] : [],
      ),
    );
    page.controls = applyObservedControlEnrichment(
      page.controls,
      customStates,
      held,
    );
    for (const control of page.controls)
      if (
        control.inputType === "password" ||
        isVerificationCodeControl(control)
      ) {
        control.value = "";
        tab.secretRefs.add(control.ref!);
      }
    for (const entry of [
      ...page.controls,
      ...page.actions,
      ...page.links,
      ...page.clickables,
    ])
      tab.refs.set(entry.ref!, world);
    for (const entry of native) tab.refs.set(entry.binding, world);
    return snapshot;
  } finally {
    await Promise.all(roots.map((root) => tab.release(world, root)));
  }
}

export async function captureTab(tab: CompanionTab) {
  const [main, ...frames] = await tab.refreshFrames({
    includeClosedRoots: true,
  });
  if (!main) throw new Error("Application page is unavailable.");
  const snapshot = await captureFrame(tab, main);
  const { page } = snapshot;
  tab.url = page.url ?? "";
  tab.title = page.title ?? "";
  page.networkMutationCount = tab.network.mutations;
  page.pageMessages = [...tab.messages];
  if (frames.length) page.embeddedFrames = [];
  for (const frame of frames) {
    const box = await tab.ownerBox(frame).catch(() => null);
    const child = await captureFrame(tab, frame).catch(() => null);
    const url = URL.parse(child?.page.url ?? frame.url);
    const owner = {
      origin: url?.origin ?? "null",
      pathname: url?.pathname ?? "",
    };
    page.embeddedFrames!.push({
      origin: owner.origin,
      name: frame.name,
      width: box?.width ?? 0,
      height: box?.height ?? 0,
      crossOrigin: owner.origin !== URL.parse(tab.url)?.origin,
      readable: !!child,
      controlCount: child?.page.controls.length ?? 0,
      actionCount: child?.page.actions.length ?? 0,
    });
    if (!child) continue;
    for (const group of [
      "controls",
      "actions",
      "links",
      "clickables",
    ] as const) {
      for (const entry of child.page[group]) entry.frame = owner;
    }
    page.controls.push(...child.page.controls);
    page.actions.push(...child.page.actions);
    page.links.push(...child.page.links);
    page.clickables.push(...child.page.clickables);
    page.headings.push(...child.page.headings);
    page.validationErrors.push(...child.page.validationErrors);
    page.summaryRows?.push(
      ...(child.page.summaryRows ?? []).map((row) => ({
        ...row,
        frame: owner,
      })),
    );
    page.bodyText += "\n" + child.page.bodyText;
    page.loading ||= child.page.loading;
    page.stepLabel ??= child.page.stepLabel;
  }
  const heldInSubmittingForm = new Set<string>();
  const selectionList = [...tab.selections.values()];
  for (const control of page.controls) {
    if (!control.upload) continue;
    const direct = control.ref ? tab.selections.get(control.ref) : undefined;
    const directMatches =
      direct &&
      (!control.upload.fileName ||
        (direct.name === control.upload.fileName &&
          direct.size === control.upload.fileSize));
    const heldMatches =
      !directMatches && control.upload.fileName
        ? selectionList.filter(
            (file) =>
              file.name === control.upload?.fileName &&
              file.size === control.upload?.fileSize,
          )
        : [];
    const holders =
      heldMatches.length === 1
        ? page.controls.filter(
            (other) =>
              other.upload?.fileName === control.upload?.fileName &&
              other.upload?.fileSize === control.upload?.fileSize,
          )
        : [];
    const selected =
      (directMatches ? direct : undefined) ??
      (heldMatches.length === 1 && holders.length === 1
        ? heldMatches[0]
        : undefined);
    if (selected) {
      control.upload.selectedFileName = selected.name;
      control.upload.selectedFileSize = selected.size;
      const evidence = tab.network.uploadEvidence(selected);
      if (evidence) {
        control.upload.network = evidence.network;
        control.upload.requests = evidence.requests;
      } else if (
        control.upload.formSubmits === true &&
        control.upload.fileName === selected.name &&
        control.upload.fileSize === selected.size
      ) {
        heldInSubmittingForm.add(`${selected.name}\0${selected.size}`);
      }
    }
  }
  if (selectionList.length) {
    // Report observed upload carrier outcomes when present; omit synthetic
    // "unconfirmed" only when a native submitting <form> holds the exact file
    // with no separate async upload request (matching Playwright's ledger).
    const uploads = selectionList.flatMap((file) => {
      const evidence = tab.network.uploadEvidence(file);
      if (evidence) return [{ fileName: file.name, network: evidence.network }];
      if (heldInSubmittingForm.has(`${file.name}\0${file.size}`)) return [];
      return [{ fileName: file.name, network: "unconfirmed" as const }];
    });
    if (uploads.length) page.uploads = uploads;
  }
  tab.check();
  return snapshot;
}
