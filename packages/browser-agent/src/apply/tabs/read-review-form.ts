import { normalizeFormQuestionPrompt } from "@nestor/contracts";
import { screenKey } from "../form-state/form-replay";
import { questionPrompt, questionLabel } from "../form-state/question-text";
import {
  isApplicantAnswerControl,
  isBackingChoiceControl,
  observedControlValue,
} from "../form-state/step-receipts";
import type { ApplyAgentResult } from "../types";
import {
  type ReviewFieldOwner,
  type ReviewFormBucket,
  collapsedPanelField,
  mountedControl,
} from "./review-form";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";

type FilledEntry = ApplyAgentResult["filled"][number];

interface ReviewFormInput {
  bucket: ReviewFormBucket;
  next: ApplyFormObservation;
  sendingForm?: {
    url: string | undefined;
    formIndex: number | undefined;
    frame: string;
    scopeKey?: string | undefined;
  } | null;
  fieldKeyFor: (
    observation: ApplyFormObservation,
    control: ApplyFormControl,
  ) => string;
  reviewLabel: (control: ApplyFormControl) => string;
  missingChoiceQuestion: (control: ApplyFormControl) => boolean;
  isPrivateReviewValue: (
    value: string,
    fieldLabel?: string,
    isCodeField?: boolean,
  ) => boolean;
  safePageUrl: (url: string | null | undefined) => string | null;
  nowIso: () => string;
}

interface FormField {
  control: ApplyFormControl;
  fieldKey: string;
}

/** Brings the review card up to date with what the form shows now. */
export function reconcileReviewFormBucket(input: ReviewFormInput): void {
  const { bucket, next } = input;
  const belongsToForm = applicantFields(input);
  for (const control of next.controls) {
    if (control.kind !== "file" || !belongsToForm(control)) continue;
    const fieldKey = input.fieldKeyFor(next, control);
    if (!bucket.fieldOwners.has(fieldKey)) {
      bucket.fieldOwners.set(fieldKey, fieldOwner(control));
    }
  }
  const fields = displayedFields(input, belongsToForm);
  moveEarlyWrites(input, fields);
  for (const { control, fieldKey } of fields) {
    bucket.fieldOwners.set(fieldKey, fieldOwner(control));
    bucket.observedFields.add(fieldKey);
  }
  const onThisStep: FieldsOnStep = {
    prefix: `${screenKey(next)}|`,
    keys: new Set(fields.map(({ fieldKey }) => fieldKey)),
    checked: new Set(
      fields
        .filter(({ control }) => control.checked)
        .map(({ fieldKey }) => fieldKey),
    ),
  };
  for (const field of fields) recordShownValue(input, field, onThisStep);
  if (!input.sendingForm && showsSummary(next)) recordSummaryRows(input);
}

/** Drops hidden inputs behind a visible choice, and says which fields are the applicant's own. */
function applicantFields({
  bucket,
  next,
  sendingForm,
}: ReviewFormInput): (control: ApplyFormControl) => boolean {
  const backingRefs = new Set(
    next.controls
      .filter((control) => isBackingChoiceControl(control, next.controls))
      .map((control) => control.ref),
  );
  if (backingRefs.size) {
    const screen = `${screenKey(next)}|`;
    for (const [key, entry] of bucket.reviewFilled) {
      if (key.startsWith(screen) && backingRefs.has(entry.ref)) {
        bucket.reviewFilled.delete(key);
      }
    }
  }
  const inSendingForm = (control: ApplyFormControl) =>
    !sendingForm ||
    (next.url?.split(/[?#]/u)[0] === sendingForm.url &&
      (!sendingForm.scopeKey || control.scopeKey === sendingForm.scopeKey) &&
      (sendingForm.formIndex === undefined ||
        (control.formIndex === sendingForm.formIndex &&
          JSON.stringify(control.frame) === sendingForm.frame)));
  return (control) =>
    isApplicantAnswerControl(control) &&
    !backingRefs.has(control.ref) &&
    inSendingForm(control);
}

function fieldOwner(control: ApplyFormControl): ReviewFieldOwner {
  return {
    formIndex: control.formIndex,
    scopeKey: control.scopeKey,
    frame: JSON.stringify(control.frame),
    frameOrigin: control.frame?.origin ?? null,
    nativeIdentity: control.nativeIdentity,
    label: normalizeFormQuestionPrompt(questionPrompt(control)),
    kind: control.kind,
  };
}

function displayedFields(
  { bucket, next, fieldKeyFor, reviewLabel }: ReviewFormInput,
  belongsToForm: (control: ApplyFormControl) => boolean,
): FormField[] {
  return next.controls
    .filter(
      (control) =>
        belongsToForm(control) &&
        !control.visibility?.ariaHidden &&
        (control.visible || !!questionLabel(control, "")),
    )
    .map((control) => ({ control, fieldKey: fieldKeyFor(next, control) }))
    .filter(({ control, fieldKey }) => {
      // A wizard can keep every panel mounted. A collapsed panel's values
      // belong to its own step. Keep readback for fields already seen here,
      // including controls the employer collapses after a choice.
      if (
        collapsedPanelField(next, control) &&
        !bucket.fieldOwners.has(fieldKey)
      )
        return false;
      return !!reviewLabel(control) || bucket.reviewLabels.has(fieldKey);
    });
}

/**
 * A batch can reach a later panel before navigation. Move that write to
 * its displayed step, retaining its original source. Forget the association
 * on unmount so a later form reusing a ref gets a separate record.
 */
function moveEarlyWrites(
  { bucket, next }: ReviewFormInput,
  fields: readonly FormField[],
): void {
  const early = bucket.collapsedWrites;
  if (!early?.size) return;
  const mounted = new Set(next.controls.map((c) => mountedControl(next, c)));
  for (const id of early.keys()) if (!mounted.has(id)) early.delete(id);
  for (const { control, fieldKey } of fields) {
    if (!control.visible) continue;
    const id = mountedControl(next, control);
    const from = early.get(id);
    if (!from) continue;
    early.delete(id);
    const write = bucket.reviewFilled.get(from);
    if (!write || from === fieldKey) continue;
    bucket.reviewFilled.delete(from);
    bucket.reviewFilled.set(fieldKey, { ...write, fieldKey });
  }
}

interface FieldsOnStep {
  prefix: string;
  keys: ReadonlySet<string>;
  /** Choice questions with at least one option ticked. */
  checked: ReadonlySet<string>;
}

/** What one field holds now, when it holds something a review may show. */
function recordShownValue(
  input: ReviewFormInput,
  { control, fieldKey }: FormField,
  onThisStep: FieldsOnStep,
): void {
  const { bucket, next } = input;
  if (control.kind === "file") return;
  if (
    input.reviewLabel(control) &&
    !(input.missingChoiceQuestion(control) && bucket.reviewLabels.has(fieldKey))
  ) {
    bucket.reviewLabels.set(fieldKey, questionPrompt(control));
  }
  if (control.kind === "checkbox" || control.kind === "radio") {
    if (!control.checked) {
      const wasUnticked =
        control.visible &&
        !onThisStep.checked.has(fieldKey) &&
        bucket.reviewFilled.get(fieldKey)?.answer.value !== "No";
      if (wasUnticked) bucket.reviewFilled.delete(fieldKey);
      return;
    }
  } else if (
    !control.answered ||
    control.valueReadability === "opaque" ||
    control.valueReadability === "unreadable"
  ) {
    if (control.visible) bucket.reviewFilled.delete(fieldKey);
    return;
  }
  const value = observedControlValue(control, next.controls);
  const label = bucket.reviewLabels.get(fieldKey) ?? questionPrompt(control);
  const isCodeField =
    control.credentialRole === "one_time_code" ||
    control.credentialRole === "password";
  if (input.isPrivateReviewValue(value, label, isCodeField)) {
    bucket.reviewFilled.delete(fieldKey);
    return;
  }
  const existing = bucket.reviewFilled.get(fieldKey);
  dropEarlierKeys(bucket, onThisStep, fieldKey, label);
  const { ref } = control;
  bucket.reviewFilled.set(
    fieldKey,
    existing?.answer.value === value
      ? { ...existing, ref, label }
      : {
          fieldKey,
          ref,
          label,
          control: control.kind,
          questionKind: control.questionKind,
          at: input.nowIso(),
          answer: {
            value,
            kind: control.questionKind,
            sourceId: `observed.${ref}`,
            sourceKind: "observed",
            provenanceLabel: "shown on the form",
            groundedIn: [],
          },
        },
  );
}

/** The same question on this step under a key that is no longer on the page. */
function dropEarlierKeys(
  bucket: ReviewFormBucket,
  onThisStep: FieldsOnStep,
  fieldKey: string,
  label: string,
): void {
  const normalized = normalizeFormQuestionPrompt(label);
  if (!normalized) return;
  for (const [key, entry] of bucket.reviewFilled) {
    if (
      key !== fieldKey &&
      key.startsWith(onThisStep.prefix) &&
      !onThisStep.keys.has(key) &&
      normalizeFormQuestionPrompt(entry.label) === normalized
    ) {
      bucket.reviewFilled.delete(key);
    }
  }
}

const REVIEW_SUMMARY_STEP_RE =
  /\b(?:review(?:\s+(?:and|&)\s+submit|\s+your\s+application|\s+application)?|summary|confirm(?:ation)?)\b/iu;

function showsSummary(next: ApplyFormObservation): boolean {
  return (
    (next.step.index ?? 0) >= 2 ||
    [
      next.step.label,
      next.title,
      ...next.headings.map(({ text }) => text),
    ].some((text) => Boolean(text && REVIEW_SUMMARY_STEP_RE.test(text)))
  );
}

/** Answers the form repeats on its own summary page. */
function recordSummaryRows(input: ReviewFormInput): void {
  const { bucket, next } = input;
  for (const [index, row] of (next.summaryRows ?? []).entries()) {
    if (input.isPrivateReviewValue(row.value, row.label)) continue;
    const label = normalizeFormQuestionPrompt(row.label);
    const names = (entry: FilledEntry) =>
      normalizeFormQuestionPrompt(entry.label) === label ||
      normalizeFormQuestionPrompt(entry.label.split(" — ").at(-1) ?? "") ===
        label;
    const peers = [...bucket.reviewFilled.values()].filter(names);
    const matched = peers.length === 1 ? peers[0] : undefined;
    if (matched?.answer.value === row.value) continue;
    const fieldKey =
      matched?.fieldKey ?? `${input.safePageUrl(next.url)}|summary:${label}`;
    bucket.reviewFilled.set(fieldKey, {
      fieldKey,
      ref: `summary_${index}`,
      label: row.label,
      questionKind: "other",
      at: input.nowIso(),
      answer: {
        value: row.value,
        kind: "other",
        sourceId: `observed.summary_${index}`,
        sourceKind: "observed",
        provenanceLabel: "shown in the form summary",
        groundedIn: [],
      },
    });
  }
}
