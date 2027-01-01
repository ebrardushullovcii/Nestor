import { normalizeFormQuestionPrompt } from "@nestor/contracts";
import { questionLabel } from "../form-state/question-text";
import { type ApplyExecutionOutcome } from "../actions/execution";
import { questionPrompt } from "../form-state/question-text";
import {
  isApplicantAnswerControl,
  isBackingChoiceControl,
} from "../form-state/step-receipts";
import type { ApplyRun } from "../run/apply-run";
import { fieldKeyFor } from "../form-state/field-keys";
import type { ApplyFormObservation } from "../../page/page-types";
import type { AuxiliaryTabFormState } from "../tabs/review-form";
import { pressControls } from "./send-evidence";

/** Which remembered fields belong to the form this control sends, and which sit in another form or on another site. */
export function describeSendForm(
  run: ApplyRun,
  input: {
    trackedAuxTabState: AuxiliaryTabFormState | null;
    prePress: ApplyFormObservation;
    outcome: Extract<ApplyExecutionOutcome, { kind: "ready_to_send" }>;
    isPostVerificationSubmit: boolean;
  },
) {
  const { trackedAuxTabState, prePress, outcome, isPostVerificationSubmit } =
    input;
  const activeFieldOwners = trackedAuxTabState?.fieldOwners ?? run.fieldOwners;
  const sendPage = prePress.url?.split(/[?#]/u)[0];
  const sendOrigin =
    prePress.origin || (sendPage ? URL.parse(sendPage)?.origin : undefined);
  const sendControl = pressControls(prePress).find(
    (c) => c.ref === outcome.finalActionRef,
  );
  const sendEffectiveOrigin = sendControl?.frame?.origin ?? sendOrigin;
  const onSendPage = (key: string) => key.startsWith(`${sendPage}|`);
  const fieldKeyOrigin = (key: string): string | null => {
    const rawUrl = key.split("|")[0];
    return rawUrl ? (URL.parse(rawUrl)?.origin ?? null) : null;
  };
  const fieldEffectiveOrigin = (key: string): string | null =>
    activeFieldOwners.get(key)?.frameOrigin ?? fieldKeyOrigin(key);
  const prePressBackingRefs = new Set(
    prePress.controls
      .filter((control) => isBackingChoiceControl(control, prePress.controls))
      .map((control) => control.ref),
  );
  const prePressApplicantControls = prePress.controls
    .filter(
      (control) =>
        isApplicantAnswerControl(control) &&
        !prePressBackingRefs.has(control.ref) &&
        !control.visibility?.ariaHidden &&
        (control.visible || !!questionLabel(control, "")),
    )
    .map((control) => ({
      control,
      fieldKey: fieldKeyFor(run, prePress, control),
    }));
  const currentScreenFields = new Set(
    prePressApplicantControls.map(({ fieldKey }) => fieldKey),
  );
  const sendFrame = JSON.stringify(sendControl?.frame);
  const matchesSendOwner = (key: string) => {
    const owner = activeFieldOwners.get(key);
    return (
      owner !== undefined &&
      (!sendControl?.scopeKey || owner.scopeKey === sendControl.scopeKey) &&
      (sendControl?.formIndex === undefined ||
        (owner.formIndex === sendControl.formIndex &&
          owner.frame === sendFrame))
    );
  };
  const matchesSendOrigin = (key: string): boolean => {
    if (!sendEffectiveOrigin) return true;
    const ownerOrigin = fieldEffectiveOrigin(key);
    return !ownerOrigin || ownerOrigin === sendEffectiveOrigin;
  };
  // A send control can sit outside the actual fields' form or group.
  const hasMatchingField = [...currentScreenFields].some(
    (key) => onSendPage(key) && matchesSendOrigin(key) && matchesSendOwner(key),
  );
  const inSendingForm = (key: string) =>
    onSendPage(key) &&
    matchesSendOrigin(key) &&
    (!hasMatchingField ||
      matchesSendOwner(key) ||
      (!sendControl?.scopeKey && !activeFieldOwners.has(key)));
  const excludedSiblingControls = prePressApplicantControls
    .filter(({ fieldKey }) => !inSendingForm(fieldKey))
    .map(({ control }) => ({
      nativeIdentity: control.nativeIdentity,
      frame: JSON.stringify(control.frame),
      formIndex: control.formIndex,
      scopeKey: control.scopeKey,
      label: normalizeFormQuestionPrompt(questionPrompt(control)),
      kind: control.kind,
    }));
  const matchesExcludedSiblingControl = (key: string): boolean => {
    if (!excludedSiblingControls.length) return false;
    const owner = activeFieldOwners.get(key);
    if (!owner) return false;
    return excludedSiblingControls.some((excluded) =>
      owner.nativeIdentity && excluded.nativeIdentity
        ? owner.nativeIdentity === excluded.nativeIdentity
        : owner.frame === excluded.frame &&
          owner.kind === excluded.kind &&
          Boolean(owner.label) &&
          owner.label === excluded.label &&
          owner.formIndex === excluded.formIndex &&
          owner.scopeKey === excluded.scopeKey,
    );
  };
  // Earlier steps of a multi-step application can record answers on an
  // earlier route or unmounted step form on the same origin without
  // rendering those inputs on the final Submit screen. Retain off-screen
  // same-origin fields while excluding co-located sibling widgets (even
  // across step labels) and fields from other origins or iframes.
  const retainedOffScreenField = (key: string) =>
    Boolean(sendEffectiveOrigin) &&
    fieldEffectiveOrigin(key) === sendEffectiveOrigin &&
    !currentScreenFields.has(key) &&
    !matchesExcludedSiblingControl(key);
  const includeInSendForm = (key: string) =>
    (isPostVerificationSubmit && matchesSendOrigin(key)) ||
    retainedOffScreenField(key) ||
    inSendingForm(key);
  return {
    activeFieldOwners,
    sendPage,
    sendOrigin,
    sendControl,
    sendEffectiveOrigin,
    prePressBackingRefs,
    sendFrame,
    hasMatchingField,
    inSendingForm,
    matchesExcludedSiblingControl,
    includeInSendForm,
  };
}
