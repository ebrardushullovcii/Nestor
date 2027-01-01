import {
  controlValueFingerprint,
  describeControlAnswered,
  holdsAnswer,
} from "./field-answers";
import type { ApplyFormObservation } from "./page-types";
import { observedCommittedCallingCode } from "./phone-codes";

/** What a field holds now, so the model can see its own answers took. */
function describeAnswered(
  control: ApplyFormObservation["controls"][number],
): string {
  return describeControlAnswered(control);
}

function describeControl(
  control: ApplyFormObservation["controls"][number],
  asChoice = false,
  controlProvenance?: ReadonlyMap<string, "agent-set" | "page-prefilled">,
  writeChanges?: ReadonlyMap<string, FieldWriteChange>,
) {
  const question = [asChoice ? "" : control.groupLabel, control.label]
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .join(" — ");
  const parts = [
    `[${control.visible || control.kind === "file" ? control.kind : "hidden"}]`,
    question || control.placeholder || "(no label)",
    control.required ? "required" : "optional",
    ...(control.visible || control.kind === "file"
      ? [describeAnswered(control)]
      : []),
  ];
  const provenance = controlProvenance?.get(control.ref);
  if (
    provenance &&
    control.visible &&
    control.kind !== "file" &&
    control.credentialRole !== "password" &&
    control.credentialRole !== "one_time_code" &&
    control.valueReadability !== "opaque" &&
    control.valueReadability !== "unreadable" &&
    controlValueFingerprint(control) !== "" &&
    (holdsAnswer(control) ||
      (control.selectedItems !== undefined && control.selectedItems.length > 0))
  ) {
    parts.push(provenance);
  }
  const writeChange = writeChanges?.get(control.ref);
  if (writeChange)
    parts.push(
      `no longer holds your last write: you set ${writeChange.youSet ? JSON.stringify(writeChange.youSet) : "it empty"}${writeChange.times > 1 ? `; changed away from your writes ${writeChange.times} times` : ""}`,
    );
  if (control.frame) parts.push(`frame: ${control.frame.origin}`);
  if (control.nativePhoneCountry)
    parts.push(
      `native phone country: ${JSON.stringify(control.nativePhoneCountry)} · phone input: ${JSON.stringify(control.value)}`,
    );
  const callingCode = observedCommittedCallingCode(control);
  if (callingCode)
    parts.push(`committed calling code: ${JSON.stringify(callingCode)}`);
  if (!asChoice && control.sectionPath?.length)
    parts.push(`sections: ${control.sectionPath.join(" > ")}`);
  if (control.acceptedTypes?.length)
    parts.push(`accepted files: ${control.acceptedTypes.join(", ")}`);
  if (control.inputConstraints)
    parts.push(`format: ${JSON.stringify(control.inputConstraints)}`);
  if (!asChoice && control.options.length > 0) {
    if (control.options.length > 8) {
      const preview = control.options
        .slice(0, 3)
        .map((option) => JSON.stringify(option))
        .join(", ");
      parts.push(
        `option preview (${control.options.length} choices, e.g. ${preview})`,
      );
    } else {
      parts.push(`choices: ${control.options.join(" | ")}`);
    }
  }

  if (control.upload) {
    const { inputFiles, ...upload } = control.upload;
    const held =
      inputFiles ??
      (upload.fileName === undefined
        ? []
        : [
            {
              name: upload.fileName,
              ...(upload.fileSize === undefined
                ? {}
                : { size: upload.fileSize }),
            },
          ]);
    const count = held.length;
    const clearedConfirmed =
      count === 0 && Boolean(upload.selectedFileName) && holdsAnswer(control)
        ? " (cleared after selection; attachment confirmed on page/network)"
        : "";
    parts.push(
      `native file input: ${count} ${count === 1 ? "file" : "files"}${count ? ` ${JSON.stringify(held)}` : clearedConfirmed}`,
    );
    parts.push(`upload facts: ${JSON.stringify(upload)}`);
  }
  if (control.invalid) {
    parts.push(
      `the page says: ${control.validationMessage || "This control is invalid."}`,
    );
  }
  if (!control.visible) {
    parts.push("not on screen");
  }
  if (control.disabled || control.readOnly) {
    parts.push("cannot be edited");
  }
  return { ref: control.ref, description: parts.join(" · ") };
}

export interface ApplyFieldView {
  group: string | null;
  rows: readonly ReturnType<typeof describeControl>[];
}

/** One question per group, with the page's separate handles for its options. */
export function describeFields(
  controls: ApplyFormObservation["controls"],
  controlProvenance?: ReadonlyMap<string, "agent-set" | "page-prefilled">,
  writeChanges?: ReadonlyMap<string, FieldWriteChange>,
) {
  const groups = new Map<string, ApplyFormObservation["controls"]>();
  for (const control of controls) {
    if (!control.choiceGroupKey) continue;
    const key = `${control.kind}:${control.choiceGroupKey}`;
    const group = groups.get(key);
    if (group) group.push(control);
    else groups.set(key, [control]);
  }
  const fields = new Map<string, ApplyFieldView>();
  for (const control of controls) {
    const group = groups.get(`${control.kind}:${control.choiceGroupKey}`);
    if (!group || group.length < 2) {
      fields.set(control.ref, {
        group: null,
        rows: [
          describeControl(control, false, controlProvenance, writeChanges),
        ],
      });
    } else if (group[0] === control) {
      const question = group.find((option) => option.groupLabel)?.groupLabel;
      const sections = control.sectionPath?.filter(
        (part) => !` — ${question ?? ""} — `.includes(` — ${part} — `),
      );
      const header = `- [${control.kind} group] · ${
        question ||
        group
          .map((option) => option.label || option.value)
          .filter(Boolean)
          .join(" | ") ||
        "(no label)"
      }${group.some((option) => option.required) ? " · required" : ""}`;
      fields.set(control.ref, {
        group: sections?.length
          ? `${header} · sections: ${sections.join(" > ")}`
          : header,
        rows: group.map((option) =>
          describeControl(option, true, controlProvenance, writeChanges),
        ),
      });
    }
  }
  return fields;
}

export function renderField({ group, rows }: ApplyFieldView): string {
  const lines = rows.map(({ ref, description }) => `- ${ref} ${description}`);
  return group
    ? [group, ...lines.map((line) => `  ${line}`)].join("\n")
    : lines.join("\n");
}

/** Disambiguate repeated labels by section or nearby text. */
export function placesOfRepeatedLabels<
  T extends { label: string; section?: string; nearby?: string },
>(entries: readonly T[]): Map<T, string> {
  const byLabel = new Map<string, T[]>();
  for (const entry of entries) {
    const key = entry.label.trim().toLowerCase();
    byLabel.set(key, [...(byLabel.get(key) ?? []), entry]);
  }
  const places = new Map<T, string>();
  for (const group of byLabel.values()) {
    if (group.length < 2) continue;
    const sections = new Set(group.map((entry) => entry.section ?? ""));
    for (const entry of group) {
      const place =
        sections.size > 1 ? entry.section : (entry.nearby ?? entry.section);
      if (place) places.set(entry, ` (in: ${place})`);
    }
  }
  return places;
}

/** A field that no longer holds the model's last write to it. */
export interface FieldWriteChange {
  youSet: string;
  times: number;
}
