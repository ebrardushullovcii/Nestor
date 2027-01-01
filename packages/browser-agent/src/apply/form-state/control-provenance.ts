import { normalizeFormQuestionPrompt } from "@nestor/contracts";
import { controlValueFingerprint } from "../../page/field-answers";
import type { ApplyRun } from "../run/apply-run";
import { reviewLabel, stablePickerAlias, fieldKeyFor } from "./field-keys";
import { isTrackedEmployerAuxTab, tabScreenKey } from "../tabs/helper-tabs";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";
import { auxiliaryTab } from "../../page/page-view";

export function provenanceKeyFor(
  run: ApplyRun,
  observation: ApplyFormObservation,
  control: ApplyFormControl,
) {
  const base = fieldKeyFor(run, observation, control);
  if (
    (control.kind === "checkbox" || control.kind === "radio") &&
    control.choiceGroupKey
  ) {
    const optionId =
      normalizeFormQuestionPrompt(control.label || control.value) ||
      control.ref;
    return `${base}|opt:${optionId}`;
  }
  return base;
}

export function countProvenanceKeys(
  run: ApplyRun,
  observation: ApplyFormObservation,
) {
  const counts = new Map<string, number>();
  for (const c of observation.controls) {
    const k = provenanceKeyFor(run, observation, c);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

export function sameControlAfterRedraw(
  a: ApplyFormControl,
  b: ApplyFormControl,
) {
  if (a.kind !== b.kind) return false;
  if (a.nativeIdentity && a.nativeIdentity === b.nativeIdentity) return true;
  if (a.fileControlKey && a.fileControlKey === b.fileControlKey) return true;
  if (
    a.choiceGroupKey &&
    a.choiceGroupKey === b.choiceGroupKey &&
    normalizeFormQuestionPrompt(a.label || a.value) ===
      normalizeFormQuestionPrompt(b.label || b.value)
  )
    return true;
  if (a.nativeIdentity || b.nativeIdentity) return false;
  const aliasA = stablePickerAlias(a);
  const aliasB = stablePickerAlias(b);
  if (aliasA?.kind === "value" || aliasB?.kind === "value") {
    return (
      aliasA?.kind === "value" &&
      aliasB?.kind === "value" &&
      aliasA.label === aliasB.label
    );
  }
  const labelA = aliasA?.label || reviewLabel(a);
  const labelB = aliasB?.label || reviewLabel(b);
  return Boolean(labelA) && labelA === labelB;
}

export function setAgentProvenance(
  run: ApplyRun,
  screen: string,
  key: string,
  fp: string,
) {
  run.ambiguousControlValues.delete(key);
  if (fp) {
    run.agentSetControlValues.set(key, fp);
    const set = run.agentSetKeysByScreen.get(screen) ?? new Set<string>();
    set.add(key);
    run.agentSetKeysByScreen.set(screen, set);
  } else {
    run.agentSetControlValues.delete(key);
    run.agentSetKeysByScreen.get(screen)?.delete(key);
  }
}

export function computeControlProvenance(
  run: ApplyRun,
  observation: ApplyFormObservation,
): ReadonlyMap<string, "agent-set" | "page-prefilled"> | undefined {
  const activeAux = auxiliaryTab(observation);
  if (activeAux && !isTrackedEmployerAuxTab(run, observation, activeAux.id))
    return undefined;
  const screen = tabScreenKey(observation);
  const seenKeys = run.seenScreenControlKeys.get(screen) ?? new Set<string>();
  const keyCounts = countProvenanceKeys(run, observation);
  const screenAgentKeys = run.agentSetKeysByScreen.get(screen);
  const redrawAmbiguous =
    run.unmatchedWriteOnScreen.has(screen) ||
    Boolean(
      screenAgentKeys && [...screenAgentKeys].some((k) => !keyCounts.has(k)),
    );
  run.unmatchedWriteOnScreen.delete(screen);
  const provenance = new Map<string, "agent-set" | "page-prefilled">();
  for (const control of observation.controls) {
    const key = provenanceKeyFor(run, observation, control);
    const fp = controlValueFingerprint(control);
    const recorded = run.agentSetControlValues.get(key);
    if (recorded !== undefined && recorded !== fp) {
      run.agentSetControlValues.delete(key);
      screenAgentKeys?.delete(key);
    }
    if (
      run.ambiguousControlValues.get(key) !== undefined &&
      run.ambiguousControlValues.get(key) !== fp
    )
      run.ambiguousControlValues.delete(key);
    const alreadySeen = seenKeys.has(key);
    seenKeys.add(key);
    if (keyCounts.get(key) !== 1 || !fp) continue;
    if (recorded === fp) provenance.set(control.ref, "agent-set");
    else if (run.ambiguousControlValues.get(key) === fp) continue;
    else if (redrawAmbiguous && !alreadySeen)
      run.ambiguousControlValues.set(key, fp);
    else provenance.set(control.ref, "page-prefilled");
  }
  run.seenScreenControlKeys.set(screen, seenKeys);
  return provenance;
}
