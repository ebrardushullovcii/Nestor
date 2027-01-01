import type { ApplyFormObservation, ApplyPlacement } from "../types";
import { type ApplyFieldView, renderField } from "./describe-fields";
import {
  type ApplyObservationView,
  applyObservationView,
  describeVisibility,
} from "./page-view";

/** A field that no longer holds the model's last write to it. */
export interface FieldWriteChange {
  youSet: string;
  times: number;
}

export function describeObservation(observation: ApplyFormObservation): string {
  return formatApplyObservationView(applyObservationView(observation));
}

/** Exact equality only: no interpretation or selection of what a field means. */
export function describeObservationUpdate(
  observation: ApplyFormObservation,
  previous: ApplyFormObservation | null,
): string {
  return formatApplyObservationView(
    applyObservationView(observation),
    previous ? applyObservationView(previous) : undefined,
  );
}

/** Unchanged lines keep their exact words and position in the current page text. */
function pageTextUpdate(current: string, previous: string): string {
  const before = previous.split("\n").slice(1);
  const after = current.split("\n").slice(1);
  let start = 0;
  while (start < before.length && before[start] === after[start]) start += 1;
  let end = 0;
  while (
    end < Math.min(before.length, after.length) - start &&
    before.at(-1 - end) === after.at(-1 - end)
  )
    end += 1;
  const middle = after.slice(start, after.length - end);
  const update = `Page text update: keep the first ${start} and last ${end} lines of the previous page text. ${middle.length ? `Replace the lines between them with these ${middle.length} lines:\n${middle.join("\n")}` : "Remove the lines between them."}`;
  return update.length < current.length ? update : current;
}

function changedSections(
  current: ReadonlyMap<string, string>,
  previous: ReadonlyMap<string, string>,
): string[] {
  return [
    ...[...current].flatMap(([key, section]) => {
      const before = previous.get(key);
      if (before === section) return [];
      return [
        key === "Page text:" && before
          ? pageTextUpdate(section, before)
          : section,
      ];
    }),
    ...[...previous.keys()]
      .filter((key) => !current.has(key))
      .map((key) => `${key} (no longer shown).`),
  ];
}

function fieldDescriptionKey({ group, rows }: ApplyFieldView): string {
  return JSON.stringify([group, rows.map(({ description }) => description)]);
}

/** Render a full view or an exact update against the last view sent to the model. */
export function formatApplyObservationView(
  view: ApplyObservationView,
  previous?: ApplyObservationView,
): string {
  if (!previous || view.pageKey !== previous.pageKey) {
    return [
      ...view.beforeFields.values(),
      view.fields.size
        ? `Fields:\n${[...view.fields.values()].map(renderField).join("\n")}`
        : "There are no fields on this page.",
      ...describeVisibility(view),
      ...view.afterFields.values(),
    ].join("\n\n");
  }
  const refs = new Set(view.fieldRefs);
  const removed = previous.fieldRefs.filter((ref) => !refs.has(ref));
  const pastFields = new Map(
    [...previous.fields.values()]
      .filter(({ rows }) => rows.every(({ ref }) => !refs.has(ref)))
      .map((field) => [fieldDescriptionKey(field), field]),
  );
  const previousRefs = new Set(previous.fieldRefs);
  const changed: string[] = [];
  const redrawn: string[] = [];
  const reusedHandles = new Map<string, string>();
  for (const [ref, field] of view.fields) {
    const full = renderField(field);
    const prior = previous.fields.get(ref);
    if (prior && renderField(prior) === full) continue;
    const descriptionKey = fieldDescriptionKey(field);
    const past = field.rows.every(({ ref }) => !previousRefs.has(ref))
      ? pastFields.get(descriptionKey)
      : undefined;
    const handles = field.rows.flatMap(({ ref }, index) => {
      const earlier = past?.rows[index];
      return earlier ? [{ from: earlier.ref, to: ref }] : [];
    });
    if (handles.length !== field.rows.length) {
      changed.push(full);
      continue;
    }
    pastFields.delete(descriptionKey);
    for (const { from, to } of handles) reusedHandles.set(to, from);
    redrawn.push(
      `- ${handles.map(({ from, to }) => `${from} → ${to}`).join(", ")}`,
    );
  }
  const beforeUpdates = changedSections(
    view.beforeFields,
    previous.beforeFields,
  );
  const afterUpdates = changedSections(view.afterFields, previous.afterFields);
  const visibilityUpdates = describeVisibility(view, previous, reusedHandles);
  return [
    `Page update: ${view.fieldRefs.length} field handles; still empty: ${view.emptyCounts.requiredVisible} required visible, ${view.emptyCounts.optionalVisible} optional visible, ${view.emptyCounts.hidden} hidden or off-screen. Unchanged fields and page text remain as last shown.`,
    `Use updated sections and field descriptions in place of the earlier ones.${visibilityUpdates.length ? " Visibility updates replace only the listed columns for each handle." : ""}`,
    ...beforeUpdates,
    redrawn.length
      ? `Field descriptions and visibility reused (previous → current handles; use only the current handles):\n${redrawn.join("\n")}`
      : null,
    changed.length ? `New or changed fields:\n${changed.join("\n")}` : null,
    !changed.length && !redrawn.length && !removed.length
      ? "No field changes."
      : null,
    removed.length
      ? `Removed fields (do not use these handles): ${removed.join(", ")}.`
      : null,
    ...visibilityUpdates,
    ...afterUpdates,
  ]
    .filter((section): section is string => section !== null)
    .join("\n\n");
}

function withoutPlacement<T extends ApplyPlacement>(
  entry: T,
): Omit<T, "section" | "inForm"> {
  const copy: T = { ...entry };
  delete copy.section;
  delete copy.inForm;
  return copy;
}

/** Only structural changes stop a batch; an ordinary entered value does not. */
export function applyStepShape(
  observation: ApplyFormObservation | null,
): string {
  if (!observation) return "";
  return JSON.stringify({
    url: observation.url,
    step: observation.step,
    blocker: observation.blocker,
    loading: observation.loading,
    tabs: observation.openedTabs,
    controls: observation.controls.map((control) => ({
      ...control,
      // Local verification and inferred group requirements do not replace
      // the site's field handles or native structure after a successful write.
      required: control.requiredOnPage ?? control.required,
      requiredOnPage: undefined,
      answerUnverified: undefined,
      value: "",
      checked: false,
      answered: false,
      selectedOptionLabel: "",
      selectedItems: undefined,
      valueReadability: undefined,
      invalid: false,
      validationMessage: "",
    })),
    // Where a button sits can name text the page changes as it is typed in.
    actions: observation.actions.map(withoutPlacement),
    links: observation.links,
    clickables: observation.clickables.map(withoutPlacement),
  });
}
