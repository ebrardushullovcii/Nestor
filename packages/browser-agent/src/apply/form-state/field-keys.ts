import { normalizeFormQuestionPrompt } from "@nestor/contracts";
import { reviewFieldKey, screenKey } from "../form-replay";
import { questionLabel } from "../question-text";
import type { ApplyFormControl, ApplyFormObservation } from "../types";
import type { ApplyRun } from "../run/apply-run";

export function reviewLabel(run: ApplyRun, control: ApplyFormControl) {
  const ownLabel = normalizeFormQuestionPrompt(
    control.label || control.placeholder,
  );
  return /^(?:start typing(?: to search)?|type to search|search)$/u.test(
    ownLabel,
  ) &&
    (control.kind === "combobox" ||
      ownLabel === normalizeFormQuestionPrompt(control.placeholder))
    ? ""
    : normalizeFormQuestionPrompt(questionLabel(control, ""));
}

export function missingChoiceQuestion(
  run: ApplyRun,
  control: ApplyFormControl,
) {
  return (
    (control.kind === "radio" ||
      control.answerControlType === "multi_choice") &&
    reviewLabel(run, control) === normalizeFormQuestionPrompt(control.label)
  );
}

export function reviewRefKey(
  run: ApplyRun,
  observation: ApplyFormObservation,
  control: ApplyFormControl,
) {
  return JSON.stringify([
    screenKey(observation),
    control.frame,
    control.scopeKey ?? control.formIndex,
    control.kind,
    control.ref,
    control.kind === "radio" || control.kind === "checkbox"
      ? control.label || control.value
      : null,
  ]);
}

export function stablePickerAlias(
  run: ApplyRun,
  control: ApplyFormControl,
): { kind: "state" | "value"; label: string } | null {
  if (control.kind !== "select" && control.kind !== "combobox") return null;
  const ownLabel = control.label.trim();
  const group = control.groupLabel.trim();
  const selected =
    control.selectedOptionLabel.trim() ||
    (control.selectedItems?.length
      ? control.selectedItems.join(", ").trim()
      : "") ||
    (control.readOnly ? control.value.trim() : "");
  const stateOnly = /^(?:expanded|minimized|\d+\s+items?\s+selected\b.*)$/iu;
  if (group && ownLabel) {
    if (
      selected &&
      normalizeFormQuestionPrompt(ownLabel) ===
        normalizeFormQuestionPrompt(selected)
    ) {
      const base = normalizeFormQuestionPrompt(group);
      return base ? { kind: "value", label: base } : null;
    }
    if (stateOnly.test(ownLabel)) {
      const base = normalizeFormQuestionPrompt(group);
      return base ? { kind: "state", label: base } : null;
    }
  }
  let stripped = ownLabel
    .replace(
      /\s*[—–-]\s*(?:expanded|minimized|\d+\s+items?\s+selected\b.*)$/iu,
      "",
    )
    .trim();
  const strippedState = stripped !== ownLabel;
  let strippedValue = false;
  if (selected.length >= 2 && stripped) {
    if (
      group &&
      normalizeFormQuestionPrompt(stripped) ===
        normalizeFormQuestionPrompt(selected)
    ) {
      const base = normalizeFormQuestionPrompt(group);
      return base ? { kind: "value", label: base } : null;
    }
    const escapedSelected = selected.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const withoutSelected = stripped
      .replace(
        new RegExp(`(?:\\s*[—–\\-:]\\s*|\\s+)${escapedSelected}$`, "iu"),
        "",
      )
      .trim();
    if (withoutSelected && withoutSelected !== stripped) {
      stripped = withoutSelected;
      strippedValue = true;
    }
  }
  if (!strippedState && !strippedValue) return null;
  if (!stripped) return null;
  const normalizedStripped = normalizeFormQuestionPrompt(stripped);
  const normalizedGroup = normalizeFormQuestionPrompt(group);
  const base = normalizeFormQuestionPrompt(
    normalizedGroup && !normalizedStripped.includes(normalizedGroup)
      ? `${group} — ${stripped}`
      : stripped,
  );
  return base ? { kind: strippedValue ? "value" : "state", label: base } : null;
}

export function identitiesFor(
  run: ApplyRun,
  control: ApplyFormControl,
): string[] {
  const { kind, scopeKey, frame, formIndex } = control;
  const scope = JSON.stringify([kind, frame, scopeKey ?? formIndex]);
  const group = control.choiceGroupKey;
  const grouped =
    kind === "radio" || control.answerControlType === "multi_choice";
  const [id, name] = JSON.parse(control.nativeIdentity ?? "[]") as string[];
  const label = reviewLabel(run, control);
  const alias =
    !grouped && !name && !id ? stablePickerAlias(run, control) : null;
  return [
    ...(grouped && group && label
      ? [`${scope}|group:${group}|label:${label}`]
      : []),
    ...(!grouped && name ? [`${scope}|name:${name}`] : []),
    ...(!grouped && id ? [`${scope}|id:${id}`] : []),
    ...(label ? [`${scope}|label:${label}`] : []),
    ...(alias && alias.kind === "state" && alias.label !== label
      ? [`${scope}|label:${alias.label}`]
      : []),
    ...(alias && alias.kind === "value"
      ? [`${scope}|picker-value-label:${alias.label}`]
      : []),
  ];
}

export function getObservationIdentities(
  run: ApplyRun,
  observation: ApplyFormObservation,
) {
  let cached = run.observationIdentityCache.get(observation);
  if (cached) return cached;
  const byControl = new Map<ApplyFormControl, string[]>();
  const ownersByIdentity = new Map<string, Set<string>>();
  for (const [index, candidate] of observation.controls.entries()) {
    const ids = identitiesFor(run, candidate);
    byControl.set(candidate, ids);
    const bucket =
      candidate.choiceGroupKey &&
      (candidate.kind === "radio" ||
        candidate.answerControlType === "multi_choice")
        ? `group:${candidate.kind}:${candidate.choiceGroupKey}`
        : `ctrl:${index}`;
    for (const identity of ids) {
      let owners = ownersByIdentity.get(identity);
      if (!owners) {
        owners = new Set<string>();
        ownersByIdentity.set(identity, owners);
      }
      owners.add(bucket);
    }
  }
  cached = { byControl, ownersByIdentity };
  run.observationIdentityCache.set(observation, cached);
  return cached;
}

export function fieldKeyFor(
  run: ApplyRun,
  observation: ApplyFormObservation,
  control: ApplyFormControl,
) {
  const refKey = reviewRefKey(run, observation, control);
  const hasQuestion =
    !!reviewLabel(run, control) && !missingChoiceQuestion(run, control);
  const prior = run.refFieldKeys.get(refKey);
  if (!hasQuestion && prior) return prior;
  const { byControl, ownersByIdentity } = getObservationIdentities(
    run,
    observation,
  );
  const rawIdentities = byControl.get(control) ?? identitiesFor(run, control);
  const identities = rawIdentities
    .filter((identity) => (ownersByIdentity.get(identity)?.size ?? 0) <= 1)
    .map((identity) => `${screenKey(observation)}|${identity}`);
  const matched = identities
    .map((identity) => run.fieldKeys.get(identity))
    .find((entry) => entry !== undefined);
  const key = matched ?? reviewFieldKey(observation, control);
  if (hasQuestion || matched)
    for (const identity of identities) run.fieldKeys.set(identity, key);
  if (hasQuestion) run.refFieldKeys.set(refKey, key);
  return key;
}
