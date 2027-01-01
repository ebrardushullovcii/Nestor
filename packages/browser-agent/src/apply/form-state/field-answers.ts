import type { ApplyFormObservation } from "../types";
import { textShowsFileNamePositively } from "../attachments/file-names-in-text";

export type UploadEvidenceOptions = {
  confirmedByPerson?: (
    control: ApplyFormObservation["controls"][number],
  ) => boolean;
};
export const UPLOAD_REPAIR_QUESTION_ID = "upload_repair";
export const STEP_HANDOVER_QUESTION_ID = "step_handover";
export type FileControl = ApplyFormObservation["controls"][number];

/**
 * Whether a field holds its answer. Some widgets (Greenhouse) empty their
 * file input once they have the file; the storage's receipt for the file
 * Nestor gave it still makes the field attached.
 */
export function holdsAnswer(control: FileControl): boolean {
  return (
    (control.answered && !control.answerUnverified) ||
    (control.kind === "file" &&
      control.upload?.network !== "rejected" &&
      !control.upload?.error &&
      !control.upload?.ariaInvalid &&
      (control.upload?.network === "accepted" ||
        (!!control.upload?.selectedFileName &&
          textShowsFileNamePositively(
            `${control.upload.described}\n${control.upload.nearby}`,
            control.upload.selectedFileName,
            {
              allowTruncated: true,
              allowServerRenamed: true,
              excludeInProgress: true,
            },
          ))))
  );
}

export function unresolvedRequiredControls(observation: ApplyFormObservation) {
  return observation.controls.filter((control, _index, controls) => {
    if (control.disabled || (!control.visible && control.kind !== "file"))
      return false;
    if (
      control.kind === "radio" ||
      (control.kind === "checkbox" && control.choiceGroupKey)
    ) {
      const group = controls.filter(
        (candidate) =>
          candidate.kind === control.kind &&
          !candidate.disabled &&
          candidate.visible &&
          (control.choiceGroupKey
            ? candidate.choiceGroupKey === control.choiceGroupKey
            : candidate.ref === control.ref),
      );
      return (
        group.some((candidate) => candidate.required) &&
        (!group.some((candidate) => candidate.checked) ||
          group.some((candidate) => candidate.answerUnverified)) &&
        group[0] === control
      );
    }
    return control.required && (!holdsAnswer(control) || control.invalid);
  });
}

export function hasRemainingApplicationStep(
  observation: ApplyFormObservation,
): boolean {
  const { index, total } = observation.step;
  return index !== null && total !== null
    ? index < total
    : observation.actions.some(
        (action) => action.kind === "advance" && action.visible,
      );
}

/** What a field holds now, so the model can see its own answers took. */
export function describeControlAnswered(
  control: ApplyFormObservation["controls"][number],
): string {
  if (control.selectedItems && control.selectedItems.length > 0) {
    const held = `${control.selectedItems.length} selected: ${control.selectedItems.map((item) => JSON.stringify(item)).join(", ")}`;
    const typed = control.kind === "select" ? "" : control.value.trim();
    return typed
      ? `${held} · search text in the box: ${JSON.stringify(typed)}`
      : held;
  }
  if (control.valueReadability === "opaque") {
    const raw = control.value.trim();
    return raw
      ? `opaque internal value (${JSON.stringify(raw)}; visible label unreadable — not confirmed empty)`
      : "opaque internal value (visible label unreadable — not confirmed empty)";
  }
  if (control.valueReadability === "unreadable") {
    return "selection unreadable (custom control state could not be read from DOM; not confirmed empty)";
  }
  if (control.selectedItems) {
    const typed = control.value.trim();
    return typed
      ? `nothing selected · search text in the box: ${JSON.stringify(typed)}`
      : "nothing selected";
  }
  if (
    control.kind === "file" &&
    !control.upload?.error &&
    !control.upload?.ariaInvalid &&
    control.upload?.network !== "rejected" &&
    (control.upload?.network === "pending" ||
      (Boolean(control.upload?.selectedFileName) &&
        !holdsAnswer(control) &&
        textShowsFileNamePositively(
          `${control.upload?.described ?? ""}\n${control.upload?.nearby ?? ""}`,
          control.upload!.selectedFileName!,
          {
            allowTruncated: true,
            allowServerRenamed: true,
            excludeInProgress: false,
          },
        )))
  ) {
    return "upload in progress";
  }
  if (!holdsAnswer(control)) return "empty";
  if (
    control.credentialRole === "password" ||
    control.credentialRole === "one_time_code" ||
    control.kind === "file"
  ) {
    return "already answered";
  }
  const shown =
    control.kind === "checkbox"
      ? control.checked
        ? "ticked"
        : ""
      : control.kind === "radio"
        ? control.checked
          ? "chosen"
          : ""
        : (control.selectedOptionLabel || control.value).trim();
  return shown ? `answered: ${JSON.stringify(shown)}` : "already answered";
}

/** Canonical fingerprint of the control's current committed observed value, or "" when empty. */
export function controlValueFingerprint(
  control: ApplyFormObservation["controls"][number],
): string {
  if (
    control.credentialRole === "password" ||
    control.credentialRole === "one_time_code" ||
    control.valueReadability === "opaque" ||
    control.valueReadability === "unreadable"
  ) {
    return "";
  }
  if (control.selectedItems !== undefined) {
    const items = control.selectedItems
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    return items.length > 0 ? JSON.stringify(["items", items]) : "";
  }
  if (control.kind === "radio") {
    return control.checked
      ? JSON.stringify(["radio", (control.label || control.value).trim()])
      : "";
  }
  if (control.kind === "checkbox") {
    return control.checked ? "checked" : "";
  }
  if (control.kind === "file") {
    const fileName = (control.upload?.fileName || control.value).trim();
    return fileName ? JSON.stringify(["file", fileName]) : "";
  }
  if (control.kind === "select") {
    if (!control.value.trim() && !control.answered) return "";
    const selected = (control.selectedOptionLabel || control.value).trim();
    return selected ? JSON.stringify(["value", selected]) : "";
  }
  const shown = (control.selectedOptionLabel || control.value).trim();
  return shown ? JSON.stringify(["value", shown]) : "";
}
