import { controlValueFingerprint } from "../../page/field-answers";
import { questionPrompt } from "./question-text";
import {
  isApplicantAnswerControl,
  isBackingChoiceControl,
  observedControlValue,
} from "./step-receipts";
import type { ApplyRun } from "../run/apply-run";
import { isPrivateReviewValue } from "../sends/send-outcome-state";
import { reviewLabel, fieldKeyFor } from "./field-keys";
import {
  provenanceKeyFor,
  countProvenanceKeys,
  sameControlAfterRedraw,
  setAgentProvenance,
} from "./control-provenance";
import {
  getOrCreateAuxTabForm,
  isPrivateAuxTab,
  isTrackedEmployerAuxTab,
  tabScreenKey,
} from "../tabs/helper-tabs";
import { saveProgress } from "../observing/save-progress";
import { recordBucketFilledWrite } from "../tabs/review-form";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";
import { auxiliaryTab } from "../../page/page-view";

export function recordAgentControlWrite(
  run: ApplyRun,
  beforeObs: ApplyFormObservation | null,
  afterObs: ApplyFormObservation,
  targetRef: string,
  options?: { requireChange?: boolean; fromClick?: boolean },
) {
  const afterAux = auxiliaryTab(afterObs);
  const beforeAux = beforeObs ? auxiliaryTab(beforeObs) : undefined;
  if (
    (afterAux && !isTrackedEmployerAuxTab(run, afterObs, afterAux.id)) ||
    (beforeObs &&
      beforeAux &&
      !isTrackedEmployerAuxTab(run, beforeObs, beforeAux.id)) ||
    (beforeObs && beforeAux?.id !== afterAux?.id)
  )
    return;
  const screen = tabScreenKey(afterObs);
  const afterCounts = countProvenanceKeys(run, afterObs);
  const beforeControl = beforeObs?.controls.find((c) => c.ref === targetRef);
  if (beforeControl?.kind === "file") return;
  let afterControl: ApplyFormControl | undefined;
  if (beforeObs && beforeControl) {
    const beforeKey = provenanceKeyFor(run, beforeObs, beforeControl);
    const matches = afterObs.controls.filter(
      (c) => provenanceKeyFor(run, afterObs, c) === beforeKey,
    );
    if (matches.length === 1) afterControl = matches[0];
    else if (matches.length > 1) {
      run.unmatchedWriteOnScreen.add(screen);
      return;
    } else {
      const refMatch = afterObs.controls.find((c) => c.ref === targetRef);
      if (
        refMatch &&
        sameControlAfterRedraw(beforeControl, refMatch) &&
        afterCounts.get(provenanceKeyFor(run, afterObs, refMatch)) === 1
      )
        afterControl = refMatch;
      else {
        if (tabScreenKey(beforeObs) === screen)
          run.unmatchedWriteOnScreen.add(screen);
        return;
      }
    }
  } else if (
    options?.fromClick &&
    beforeObs &&
    tabScreenKey(beforeObs) === screen
  ) {
    const beforeCounts = countProvenanceKeys(run, beforeObs);
    const beforeByKey = new Map(
      beforeObs.controls
        .map((c) => [provenanceKeyFor(run, beforeObs, c), c] as const)
        .filter(([k]) => beforeCounts.get(k) === 1),
    );
    const changed = afterObs.controls
      .map((control) => {
        const key = provenanceKeyFor(run, afterObs, control);
        const prev = afterCounts.get(key) === 1 ? beforeByKey.get(key) : null;
        const fp = controlValueFingerprint(control);
        return prev &&
          fp &&
          fp !== controlValueFingerprint(prev) &&
          // The page restoring the value from before the model's last
          // write is not this click writing one.
          !run.fieldWrites.restoresEarlierValue(screen, key, fp)
          ? { control, key, fp, prev }
          : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    const singleGroup =
      changed.length > 0 &&
      changed.every(
        (e) =>
          e.control.choiceGroupKey &&
          e.control.choiceGroupKey === changed[0]?.control.choiceGroupKey,
      );
    for (const e of changed) {
      if (changed.length === 1 || singleGroup) {
        setAgentProvenance(run, screen, e.key, e.fp);
        run.fieldWrites.remember(screen, e.key, e.control, e.prev);
      } else {
        run.agentSetControlValues.delete(e.key);
        run.agentSetKeysByScreen.get(screen)?.delete(e.key);
        run.ambiguousControlValues.set(e.key, e.fp);
      }
    }
    return;
  } else {
    const refMatch = afterObs.controls.find((c) => c.ref === targetRef);
    if (
      refMatch &&
      afterCounts.get(provenanceKeyFor(run, afterObs, refMatch)) === 1
    )
      afterControl = refMatch;
  }
  if (!afterControl || afterControl.kind === "file") return;
  const key = provenanceKeyFor(run, afterObs, afterControl);
  if (afterCounts.get(key) !== 1) return;
  const beforeFp = beforeControl ? controlValueFingerprint(beforeControl) : "";
  const fp = controlValueFingerprint(afterControl);
  if (options?.requireChange && fp === beforeFp) return;
  // A key press that only sends the field back to its value from before
  // the model's last write (a revert on blur) is the page's doing.
  if (
    options?.requireChange &&
    run.fieldWrites.restoresEarlierValue(screen, key, fp)
  )
    return;
  setAgentProvenance(run, screen, key, fp);
  // A write that left the field as it was is not the field's new value
  // from the model; its own result already says it changed nothing.
  if (!beforeControl || fp !== beforeFp)
    run.fieldWrites.remember(screen, key, afterControl, beforeControl);
}

export function recordFormWrite(
  run: ApplyRun,
  write: Omit<
    Parameters<typeof recordBucketFilledWrite>[0],
    "bucket" | "filledLog" | "onWriteAccepted"
  >,
) {
  const activeAux = auxiliaryTab(write.observation);
  if (activeAux && isPrivateAuxTab(run, write.observation, activeAux.id))
    return;
  const aux = activeAux ? getOrCreateAuxTabForm(run, activeAux.id) : null;
  recordBucketFilledWrite({
    ...write,
    bucket: aux ?? run.primaryBucket,
    filledLog: aux?.filled ?? run.filled,
    onWriteAccepted: () => {
      if (!aux) {
        run.sendingForm = null;
        run.lastClosedAuxPreActionSnapshot = null;
        run.receipts.wrote(write.observation, write.entry.ref);
      } else {
        if (run.sendingAuxiliaryTab?.tabId === aux.tabId)
          run.sendingAuxiliaryTab = null;
        aux.hasFormWork = true;
        aux.lastWorkOrder = ++run.auxWorkOrder;
      }
    },
  });
}

// Low-level gestures have no proposed answer. Keep only committed values on
// the bound controls that received edits, never the key, query or coordinates.
export function recordInteractionWrites(
  run: ApplyRun,
  before: ApplyFormObservation,
  after: ApplyFormObservation,
  targetRef?: string,
  typedNonEmpty?: boolean,
) {
  const activeAux = auxiliaryTab(after);
  if (
    tabScreenKey(before) !== tabScreenKey(after) ||
    (activeAux &&
      (isPrivateAuxTab(run, before, activeAux.id) ||
        isPrivateAuxTab(run, after, activeAux.id)))
  )
    return false;
  const prior = new Map(before.controls.map((c) => [c.ref, c]));
  const written = new Set<string>();
  for (const control of after.controls) {
    const prev = prior.get(control.ref);
    if (
      !prev ||
      prev.kind !== control.kind ||
      prev.nativeIdentity !== control.nativeIdentity ||
      control.kind === "file" ||
      !control.visible ||
      control.visibility?.ariaHidden ||
      !isApplicantAnswerControl(prev) ||
      !isApplicantAnswerControl(control) ||
      control.valueReadability === "opaque" ||
      control.valueReadability === "unreadable" ||
      isBackingChoiceControl(control, after.controls)
    )
      continue;
    const event =
      prev.interaction &&
      control.interaction &&
      control.interaction.editRevision > prev.interaction.editRevision;
    const targeted = control.ref === targetRef;
    // Enter can replace a search with a single choice or a chip without
    // firing input on the editor. The picker may also move focus away.
    const selection =
      prev.selectedItems !== undefined ||
      control.selectedItems !== undefined ||
      control.selectedOptionLabel !== prev.selectedOptionLabel;
    if (
      !event &&
      !(
        targeted &&
        (typedNonEmpty !== undefined || selection || !prev.interaction)
      )
    )
      continue;
    if (controlValueFingerprint(prev) === controlValueFingerprint(control))
      continue;
    const fieldKey = fieldKeyFor(run, after, control);
    if (written.has(fieldKey)) continue;
    const multi =
      control.kind === "checkbox" &&
      control.answerControlType === "multi_choice";
    if (control.kind === "radio" && !control.checked) continue;
    const unchecked = control.kind === "checkbox" && !control.checked;
    const value =
      multi || control.answered
        ? observedControlValue(control, after.controls)
        : unchecked
          ? "No"
          : "";
    const cleared = multi ? value === "[]" : unchecked || !value.trim();
    const label = questionPrompt(control);
    if (!reviewLabel(control) || isPrivateReviewValue(run, value, label))
      continue;
    // A rejected non-empty write is not an intentional clear. Preserve
    // the pre-send answer for handoff just as the form tools do.
    if (cleared && (typedNonEmpty || !controlValueFingerprint(prev))) continue;
    written.add(fieldKey);
    recordAgentControlWrite(run, before, after, control.ref);
    recordFormWrite(run, {
      observation: after,
      control,
      fieldKey,
      nonReadable: false,
      deliberatelyCleared: cleared,
      entry: {
        fieldKey,
        ref: control.ref,
        label,
        control: control.kind,
        questionKind: control.questionKind,
        at: run.now().toISOString(),
        answer: {
          value: multi && cleared ? "" : value,
          kind: control.questionKind,
          sourceId: `chosen.${control.ref}`,
          sourceKind: "generated",
          provenanceLabel: "chosen for this application",
          groundedIn: [],
        },
      },
    });
  }
  if (written.size) saveProgress(run, after);
  return written.size > 0;
}
