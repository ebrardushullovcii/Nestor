import {
  type ApplyFieldView,
  describeFields,
  placesOfRepeatedLabels,
  type FieldWriteChange,
} from "./describe-fields";
import type { ApplyFormObservation } from "./page-types";

/** Collapse blank runs in page text into single spaces or line breaks. */
export function collapseBlankRuns(text: string): string {
  return text
    .replace(/[^\S\n]+/gu, " ")
    .replace(/ ?\n\s*/gu, "\n")
    .trim();
}

type FieldVisibility = NonNullable<
  ApplyFormObservation["controls"][number]["visibility"]
>;

export interface ApplyObservationView {
  pageKey: string;
  beforeFields: ReadonlyMap<string, string>;
  afterFields: ReadonlyMap<string, string>;
  fields: ReadonlyMap<string, ApplyFieldView>;
  fieldRefs: readonly string[];
  emptyFields: number;
  /** emptyFields split by where they are, so hidden backing inputs are not read as missing answers. */
  emptyCounts: {
    requiredVisible: number;
    optionalVisible: number;
    hidden: number;
  };
  visibility: ReadonlyMap<string, FieldVisibility>;
}

const LARGE_INLINE_OPTIONS_LIMIT = 8;

function normalizeListboxLine(value: string): string {
  return value.replace(/\s+/gu, " ").trim().toLowerCase();
}

function largeComboboxOptionSets(
  controls: ApplyFormObservation["controls"],
): ReadonlyArray<ReadonlySet<string>> {
  const smallControlLabels = new Set<string>();
  for (const control of controls) {
    if (
      control.options.length === 0 ||
      control.options.length > LARGE_INLINE_OPTIONS_LIMIT
    )
      continue;
    for (const option of control.options) {
      const normalized = normalizeListboxLine(option);
      if (normalized) smallControlLabels.add(normalized);
    }
  }
  const sets: Set<string>[] = [];
  for (const control of controls) {
    if (
      control.kind !== "combobox" ||
      control.options.length <= LARGE_INLINE_OPTIONS_LIMIT
    )
      continue;
    const labels = new Set<string>();
    for (const option of control.options) {
      const normalized = normalizeListboxLine(option);
      if (normalized && !smallControlLabels.has(normalized))
        labels.add(normalized);
    }
    if (labels.size > LARGE_INLINE_OPTIONS_LIMIT) sets.push(labels);
  }
  return sets;
}

function stripOpenComboboxOptionDumps(
  pageText: string,
  optionSets: ReadonlyArray<ReadonlySet<string>>,
): string {
  if (!pageText || optionSets.length === 0) return pageText;
  let text = pageText;
  for (const optionLabels of optionSets) {
    const lines = text.split("\n");
    const kept: string[] = [];
    let run: string[] = [];
    const flush = () => {
      if (run.length <= LARGE_INLINE_OPTIONS_LIMIT) {
        kept.push(...run);
      }
      run = [];
    };
    for (const line of lines) {
      const normalized = normalizeListboxLine(line);
      if (normalized && optionLabels.has(normalized)) {
        run.push(line);
      } else {
        flush();
        kept.push(line);
      }
    }
    flush();
    text = kept.join("\n").trim();
  }
  return text;
}

export function applyObservationView(
  observation: ApplyFormObservation,
  options?: {
    controlProvenance?:
      | ReadonlyMap<string, "agent-set" | "page-prefilled">
      | undefined;
    writeChanges?: ReadonlyMap<string, FieldWriteChange> | undefined;
  },
): ApplyObservationView {
  const step =
    observation.step.index !== null && observation.step.total !== null
      ? `Step ${observation.step.index} of ${observation.step.total}.`
      : observation.step.label
        ? `Step: ${observation.step.label}.`
        : null;

  const controls = observation.controls;
  const actions = observation.actions.filter((action) => action.visible);
  const links = observation.links.filter((link) => link.visible);
  const clickables = observation.clickables.filter((entry) => entry.visible);
  const openComboboxOptionSets = largeComboboxOptionSets(controls);
  const actionPlaces = placesOfRepeatedLabels(actions);
  const clickablePlaces = placesOfRepeatedLabels(clickables);

  const pageText = stripOpenComboboxOptionDumps(
    collapseBlankRuns(
      [observation.navigationNote, observation.bodyTextExcerpt].join("\n"),
    ),
    openComboboxOptionSets,
  );
  const beforeFields: Array<[string, string | null]> = [
    [
      "Task tabs:",
      observation.tabs
        ? `Task tabs: ${JSON.stringify(observation.tabs)}`
        : null,
    ],
    ["Page:", observation.url ? `Page: ${observation.url}` : null],
    ["Title:", observation.title ? `Title: ${observation.title}` : null],
    [
      "The page is still loading.",
      observation.loading ? "The page is still loading." : null,
    ],
    ["Step", step],
    [
      "Worth knowing:",
      observation.blocker
        ? `Worth knowing: ${observation.blocker.summary} ${observation.blocker.detail}`
        : null,
    ],
    [
      "The page opened tabs",
      observation.openedTabs.length > 0
        ? `The page opened ${observation.openedTabs.length === 1 ? "a tab" : "tabs"}:\n${observation.openedTabs
            .map((tab) => `- ${tab.title || "untitled"} — ${tab.url}`)
            .join("\n")}`
        : null,
    ],
    [
      "Embedded frames:",
      observation.embeddedFrames && observation.embeddedFrames.length > 0
        ? `Embedded frames:\n${observation.embeddedFrames
            .map((frame) => {
              const origin =
                frame.origin && frame.origin !== "null"
                  ? frame.origin
                  : "opaque-origin";
              const namePart = frame.name ? ` "${frame.name}"` : "";
              const readability = !frame.readable
                ? "unreadable from DOM"
                : `${frame.controlCount} readable ${frame.controlCount === 1 ? "control" : "controls"}, ${frame.actionCount} readable ${frame.actionCount === 1 ? "action" : "actions"}`;
              return `- ${origin}${namePart} (${frame.crossOrigin ? "cross-origin, " : ""}${frame.width}x${frame.height}, ${readability})`;
            })
            .join("\n")}`
        : null,
    ],
    [
      "Headings:",
      observation.headings.length > 0
        ? `Headings:\n${observation.headings
            .map((heading) => `- ${heading.text}`)
            .join("\n")}`
        : null,
    ],
    [
      "The page announces (its alert regions, word for word):",
      observation.validationErrors.length > 0
        ? `The page announces (its alert regions, word for word):\n${observation.validationErrors
            .map((error) => `- ${error}`)
            .join("\n")}`
        : null,
    ],
  ];
  const afterFields: Array<[string, string | null]> = [
    [
      "Buttons:",
      actions.length > 0
        ? `Buttons:\n${actions
            .map(
              (action) =>
                `- ${action.ref}: ${action.label}${actionPlaces.get(action) ?? ""}${action.disabled ? " (disabled)" : ""}${action.frame ? ` (frame: ${action.frame.origin})` : ""}`,
            )
            .join("\n")}`
        : null,
    ],
    [
      "Links:",
      links.length > 0
        ? `Links:\n${links
            .map(
              (link) =>
                `- ${link.ref}: ${link.label} → ${link.href}${link.opensNewWindow ? " (opens a new tab; follow_link opens it here)" : ""}${link.frame ? ` (frame: ${link.frame.origin})` : ""}`,
            )
            .join("\n")}`
        : null,
    ],
    [
      "Other clickable things:",
      clickables.length > 0
        ? `Other clickable things:\n${clickables
            .map(
              (entry) =>
                `- ${entry.ref}: ${entry.label}${clickablePlaces.get(entry) ?? ""}${entry.disabled ? " (disabled)" : ""}${entry.frame ? ` (frame: ${entry.frame.origin})` : ""}`,
            )
            .join("\n")}`
        : null,
    ],
    ["Page text:", pageText ? `Page text:\n${pageText}` : null],
  ];
  const empty = controls.filter(
    (control) =>
      !control.answered &&
      !control.disabled &&
      control.valueReadability !== "opaque" &&
      control.valueReadability !== "unreadable",
  );
  // Shown the way describeControl shows it: a file input counts as visible.
  const shown = empty.filter(
    (control) => control.visible || control.kind === "file",
  );
  const present = (sections: Array<[string, string | null]>) =>
    new Map(
      sections.filter((entry): entry is [string, string] => entry[1] !== null),
    );
  return {
    pageKey: JSON.stringify([
      observation.url,
      observation.step,
      observation.tabs?.find((tab) => tab.active)?.id,
    ]),
    beforeFields: present(beforeFields),
    afterFields: present(afterFields),
    fields: describeFields(
      controls,
      options?.controlProvenance,
      options?.writeChanges,
    ),
    fieldRefs: controls.map((control) => control.ref),
    emptyFields: empty.length,
    emptyCounts: {
      requiredVisible: shown.filter((control) => control.required).length,
      optionalVisible: shown.filter((control) => !control.required).length,
      hidden: empty.length - shown.length,
    },
    visibility: new Map(
      controls.flatMap(({ ref, visibility }) =>
        visibility ? [[ref, visibility]] : [],
      ),
    ),
  };
}

export function describeVisibility(
  view: ApplyObservationView,
  previous?: ApplyObservationView,
  reusedHandles?: ReadonlyMap<string, string>,
): string[] {
  const previousVisibility = (ref: string) =>
    previous?.visibility.get(reusedHandles?.get(ref) ?? ref);
  const groups = new Map<string, string[]>();
  for (const [ref, visibility] of view.visibility) {
    const before = previousVisibility(ref);
    const keys = (
      Object.keys(visibility) as Array<keyof FieldVisibility>
    ).filter((key) => visibility[key] !== before?.[key]);
    if (!keys.length) continue;
    const columns = keys.join(", ");
    const rows = groups.get(columns) ?? [];
    rows.push(
      `- ${ref}: ${JSON.stringify(keys.map((key) => visibility[key]))}`,
    );
    groups.set(columns, rows);
  }
  const described = [...groups].map(
    ([columns, rows]) =>
      `${previous ? "Changed field visibility" : "Field visibility"} (columns after ref: ${columns}):\n${rows.join("\n")}`,
  );
  const removed = view.fieldRefs.filter(
    (ref) => previousVisibility(ref) && !view.visibility.has(ref),
  );
  if (removed.length)
    described.push(
      `Field visibility no longer reported for: ${removed.join(", ")}.`,
    );
  return described;
}

export function auxiliaryTab(observation: ApplyFormObservation | null) {
  return observation?.tabs?.find((tab) => tab.active && !tab.primary);
}
