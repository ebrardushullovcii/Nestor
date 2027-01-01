import { createHash } from "node:crypto";
import { questionPrompt } from "../form-state/question-text";
import type { ApplyFormControl } from "../../page/page-types";

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export const meaningHash = (value: unknown): string =>
  createHash("sha256").update(canonical(value)).digest("hex");

/** No DOM ref or current value: those change during a verified write. */
export function meaningTargetHash(
  control: ApplyFormControl,
  controls: readonly ApplyFormControl[] = [],
): string {
  return meaningHash({
    question: questionPrompt(control).replace(
      /\s*\(repeated question on [^)]*\)\s*$/u,
      "",
    ),
    kind: control.kind,
    answerControlType: control.answerControlType,
    options:
      control.choiceGroupKey &&
      ["radio", "checkbox"].includes(control.kind) &&
      controls.length
        ? controls
            .filter((entry) => entry.choiceGroupKey === control.choiceGroupKey)
            .map((entry) => entry.label || entry.value)
        : control.options,
    hint: control.hint ?? "",
    placeholder: control.placeholder,
    sectionPath: control.sectionPath ?? [],
    groupLabel: control.groupLabel,
    frame: control.frame ?? null,
    scopeKey: control.scopeKey ?? null,
    rowScopeKey: control.rowScopeKey ?? null,
    constraints: control.inputConstraints ?? null,
    telInput: control.telInput === true,
    urlInput: control.urlInput === true,
  });
}
