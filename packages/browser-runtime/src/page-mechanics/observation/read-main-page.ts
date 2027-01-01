import {
  APPLY_CONTROL_SELECTOR,
  type RawApplyPage,
  type RawApplyPageMessage,
} from "@nestor/contracts";
import {
  collectCustomComboboxStates,
  type CustomComboboxState,
} from "../../controls/custom-combobox-state";
import type { Page } from "playwright";
import { controlSnapshot } from "../../page/page-control-refs";
import {
  APPLY_ACTION_SELECTOR,
  APPLY_LINK_SELECTOR,
  APPLY_CLICKABLE_SELECTOR,
  APPLY_STEP_LABEL_SELECTOR,
  APPLY_PAGE_SELECTORS,
} from "./selectors";
import { collectApplyDocumentSnapshot } from "./collect-document-snapshot";
import { readFileFieldLabels } from "./file-field-labels";

import { readApplySummaryRows } from "./summary-rows";
import { collectHeldItems } from "./held-items";
import { applyObservedControlEnrichment } from "./observed-controls";
import { readOpenedTabs } from "../actions/task-popups";

type MainApplyDocumentBundle = ReturnType<
  typeof collectApplyDocumentSnapshot
> & {
  stepLabel: string | null;
  summaryRows: { label: string; value: string }[];
  customEntries: ReadonlyArray<readonly [number, CustomComboboxState | null]>;
  heldEntries: ReadonlyArray<readonly [number, string[] | null]>;
  fileLabels: string[];
  mainPageMessages: RawApplyPageMessage[];
};

const APPLY_MAIN_SNAPSHOT_SELECTOR = `${Object.values(APPLY_PAGE_SELECTORS).join(", ")}, dl, ${APPLY_STEP_LABEL_SELECTOR}`;

let cachedMainApplyBundleReader:
  | ((
      elements: Element[],
      arg: {
        selectors: typeof APPLY_PAGE_SELECTORS;
        stepLabelSelector: string;
      },
    ) => MainApplyDocumentBundle)
  | null = null;

function getMainApplyBundleReader() {
  if (!cachedMainApplyBundleReader) {
    // Fixed in-package browser reader combining the main-frame snapshot,
    // step label, summary rows, combobox enrichment, held items, file labels,
    // and recorded page messages into one CDP evaluation.
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const compileMainApplyBundleReader = new Function(
      `return (elements, arg) => {
        const snapshot = (${collectApplyDocumentSnapshot.toString()})(elements, arg.selectors);
        let stepLabel = null;
        try {
          stepLabel = (${readApplyStepLabelFromElements.toString()})(
            elements.filter((element) => element.matches(arg.stepLabelSelector)),
          );
        } catch {}
        let summaryRows = [];
        try {
          const lists = elements.filter((element) => element.matches("dl"));
          if (lists.length) summaryRows = (${readApplySummaryRows.toString()})(lists);
        } catch {}
        const matchedControls = elements.filter((element) =>
          element.matches(arg.selectors.controls),
        );
        const customIndexes = snapshot.controls
          .filter(
            (control) =>
              control.tagName !== "select" &&
              !["checkbox", "radio", "file", "password"].includes(control.inputType) &&
              !["checkbox", "radio"].includes(control.role),
          )
          .map((control) => control.index);
        const heldIndexes = snapshot.controls
          .filter(
            (control) =>
              control.tagName !== "select" &&
              (control.role === "combobox" ||
                (["input", "textarea"].includes(control.tagName) &&
                  ["text", "search", "", "textarea"].includes(control.inputType))),
          )
          .map((control) => control.index);
        let customEntries = [];
        try {
          if (customIndexes.length)
            customEntries = (${collectCustomComboboxStates.toString()})(
              matchedControls,
              customIndexes,
            );
        } catch {}
        let heldEntries = [];
        try {
          if (heldIndexes.length)
            heldEntries = (${collectHeldItems.toString()})(
              matchedControls,
              heldIndexes,
            );
        } catch {}
        let fileLabels = [];
        try {
          const fileInputs = matchedControls.filter((element) =>
            element.matches("input[type='file']"),
          );
          if (fileInputs.length)
            fileLabels = (${readFileFieldLabels.toString()})(fileInputs);
        } catch {}
        const rawMessages = window["__nestorPageMessages"];
        const mainPageMessages = Array.isArray(rawMessages) ? rawMessages : [];
        return {
          ...snapshot,
          stepLabel,
          summaryRows,
          customEntries,
          heldEntries,
          fileLabels,
          mainPageMessages,
        };
      }`,
    ) as () => (
      elements: Element[],
      arg: {
        selectors: typeof APPLY_PAGE_SELECTORS;
        stepLabelSelector: string;
      },
    ) => MainApplyDocumentBundle;
    cachedMainApplyBundleReader = compileMainApplyBundleReader();
  }
  return cachedMainApplyBundleReader;
}

export async function readRawApplyPageOnce(page: Page): Promise<{
  raw: RawApplyPage;
  mainPageMessages: RawApplyPageMessage[];
}> {
  // One DOM snapshot for all main-frame facts, preserving selector order and
  // open shadow-root access, while reading task-owned popups in parallel.
  const [bundle, openedTabs] = await Promise.all([
    controlSnapshot(page, page.locator(APPLY_MAIN_SNAPSHOT_SELECTOR), {
      c: APPLY_CONTROL_SELECTOR,
      a: APPLY_ACTION_SELECTOR,
      l: APPLY_LINK_SELECTOR,
      e: APPLY_CLICKABLE_SELECTOR,
    }).evaluateAll(getMainApplyBundleReader(), {
      selectors: APPLY_PAGE_SELECTORS,
      stepLabelSelector: APPLY_STEP_LABEL_SELECTOR,
    }),
    readOpenedTabs(page),
  ]);
  const {
    stepLabel,
    summaryRows,
    customEntries,
    heldEntries,
    fileLabels,
    mainPageMessages,
    ...snapshot
  } = bundle;

  const customStates = new Map<number, CustomComboboxState>();
  for (const [index, state] of customEntries) {
    if (state) customStates.set(index, state);
  }
  const held = new Map<number, string[]>(
    heldEntries.flatMap(([index, items]) =>
      items ? [[index, items] as [number, string[]]] : [],
    ),
  );
  const enrichedControls = applyObservedControlEnrichment(
    snapshot.controls,
    customStates,
    held,
  );
  if (fileLabels.length > 0) {
    let fileOrdinal = 0;
    for (const control of enrichedControls) {
      if (control.inputType !== "file") continue;
      const fileLabel = fileLabels[fileOrdinal++];
      if (fileLabel) control.label = fileLabel;
    }
  }

  return {
    raw: {
      ...snapshot,
      controls: enrichedControls,
      openedTabs,
      stepLabel,
      ...(summaryRows.length ? { summaryRows } : {}),
    },
    mainPageMessages,
  };
}

function readApplyStepLabelFromElements(elements: Element[]): string | null {
  const current = elements.find((element) =>
    element.matches("[aria-current='step']"),
  );
  const container = current?.closest("[role='list'], ol, ul");
  if (current && container) {
    const steps = Array.from(container.children).filter(
      (candidate) =>
        candidate.matches("li, [role='listitem']") &&
        (candidate.textContent ?? "").trim().length > 0,
    );
    const index = steps.findIndex(
      (candidate) => candidate === current || candidate.contains(current),
    );
    if (index >= 0 && steps.length >= 2) {
      const label = (
        (current as HTMLElement).innerText ??
        current.textContent ??
        ""
      ).trim();
      return `Step ${index + 1} of ${steps.length}${label ? `: ${label}` : ""}`;
    }
  }
  const progress = elements.find((element) =>
    element.matches("[role='progressbar'], [aria-label*='step' i]"),
  );
  return progress
    ? ((progress as HTMLElement).innerText ?? progress.textContent ?? "").trim()
    : null;
}
