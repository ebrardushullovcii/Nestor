import {
  type ApplyControlValueReadability,
  type RawApplyControl,
  type RawApplyPage,
  isOpaqueControlValue,
  isVerificationCodeControl,
} from "@nestor/contracts";
import {
  inferQuestionKind,
  isControlAnswered,
  toAnswerControlType,
} from "./control-classification";
import type { ApplyControlKind, ApplyFormControl } from "./page-types";

/**
 * Turning a raw page read into something the loop can reason about.
 *
 * The browser layer says what is on the page. This file says what it means:
 * which control asks which question, which of them the person has to answer
 * themselves, which button sends the application, and whether the page is
 * showing something that needs a person.
 */

function toControlKind(raw: RawApplyControl): ApplyControlKind {
  const type = raw.inputType.toLowerCase();
  if (raw.tagName === "select" || type === "select") {
    return "select";
  }
  if (raw.tagName === "textarea") {
    return "long_text";
  }
  // A div with a checkbox, radio or combobox role reads as "contenteditable";
  // its role says what it is.
  if (raw.role === "combobox") {
    return "combobox";
  }
  if (raw.role === "checkbox" || type === "checkbox") {
    return "checkbox";
  }
  if (raw.role === "radio" || type === "radio") {
    return "radio";
  }
  if (raw.tagName === "contenteditable") {
    return "long_text";
  }
  if (type === "file") {
    return "file";
  }
  if (type === "date" || type === "month") {
    return "date";
  }
  if (
    type === "text" ||
    type === "email" ||
    type === "tel" ||
    type === "url" ||
    type === "number" ||
    type === "search" ||
    type === ""
  ) {
    return "text";
  }
  return "other";
}

function radioOptionLabel(control: RawApplyControl): string {
  const label = control.label.trim();
  for (const question of [
    control.groupLabel.trim(),
    control.groupLabel.split(" — ").at(-1)?.trim() ?? "",
  ]) {
    if (question && label.startsWith(question)) {
      const option = label.slice(question.length).trim();
      if (option) return option;
    }
  }
  return label;
}

function unnamedRadioIdentity(entry: RawApplyControl): string {
  return JSON.stringify([
    entry.frame ?? null,
    entry.scopeKey ?? "root",
    entry.rowScopeKey ?? null,
    entry.groupLabel.trim(),
    entry.sectionPath ?? [],
  ]);
}

/** Nameless ARIA options still belong to their observed question group. */
function radioGroupKey(
  control: RawApplyControl,
  unnamedRadioPeers: ReadonlyMap<string, readonly RawApplyControl[]>,
): string {
  if (control.name.trim())
    return `${control.scopeKey ?? "root"}:name:${control.name.trim()}`;
  const key = unnamedRadioIdentity(control);
  const peers = unnamedRadioPeers.get(key) ?? [];
  const labels = peers.map(radioOptionLabel);
  // Equal labels can be separate, equally worded questions. Wording alone
  // must not collapse them into a choice the page never established.
  return control.groupLabel.trim() &&
    peers.length > 1 &&
    labels.every(Boolean) &&
    new Set(labels).size === labels.length
    ? `group:${key}`
    : `ref:${control.ref ?? `c${control.index}`}`;
}

/** Every field on the page, with choices that answer one question tied together. */
export function readControls(raw: RawApplyPage): ApplyFormControl[] {
  const signInContext =
    raw.controls.some(
      (control) =>
        control.visible &&
        !control.disabled &&
        control.inputType.toLowerCase() === "password",
    ) || /\b(?:sign[ -]?in|log[ -]?in)\b/iu.test(`${raw.title} ${raw.url}`);
  const unnamedRadioPeers = new Map<string, RawApplyControl[]>();
  for (const entry of raw.controls) {
    if (toControlKind(entry) !== "radio" || entry.name.trim()) continue;
    const key = unnamedRadioIdentity(entry);
    const list = unnamedRadioPeers.get(key);
    if (list) list.push(entry);
    else unnamedRadioPeers.set(key, [entry]);
  }
  const controls = raw.controls.map((control) =>
    readControl(control, signInContext, unnamedRadioPeers),
  );
  shareChoiceAnswers(controls);
  return controls;
}

/** What a field asks for when it is part of a sign-in. */
function credentialRoleOf(
  rawControl: RawApplyControl,
  signInContext: boolean,
): NonNullable<ApplyFormControl["credentialRole"]> | null {
  const inputType = rawControl.inputType.toLowerCase();
  const oneTimeCode = isVerificationCodeControl(rawControl);
  const password =
    inputType === "password" ||
    /(?:^|\s)(?:current-password|new-password)(?:\s|$)/iu.test(
      rawControl.autocomplete,
    ) ||
    /\b(?:password|passwd)\b/iu.test(
      `${rawControl.label} ${rawControl.placeholder} ${rawControl.name} ${rawControl.id}`,
    );
  return oneTimeCode
    ? ("one_time_code" as const)
    : password
      ? ("password" as const)
      : signInContext &&
          (inputType === "email" ||
            /\b(?:email|e-mail|username|user name|user id)\b/iu.test(
              `${rawControl.label} ${rawControl.placeholder} ${rawControl.autocomplete}`,
            ))
        ? ("identifier" as const)
        : null;
}

/** Set when the field shows something the browser could not read as words. */
function readabilityOf(
  rawControl: RawApplyControl,
  kind: ApplyControlKind,
  credentialRole: ApplyFormControl["credentialRole"],
): ApplyControlValueReadability | undefined {
  const hasReadableItems =
    rawControl.selectedItems?.some((item) => item.trim().length > 0) ?? false;
  return credentialRole === "password" || credentialRole === "one_time_code"
    ? undefined
    : rawControl.valueReadability && rawControl.valueReadability !== "readable"
      ? rawControl.valueReadability
      : (kind === "select" || kind === "combobox") &&
          !rawControl.selectedOptionLabel.trim() &&
          !hasReadableItems &&
          isOpaqueControlValue(rawControl.value)
        ? "opaque"
        : undefined;
}

function readControl(
  rawControl: RawApplyControl,
  signInContext: boolean,
  unnamedRadioPeers: Map<string, RawApplyControl[]>,
): ApplyFormControl {
  const kind = toControlKind(rawControl);
  const inputType = rawControl.inputType.toLowerCase();
  const credentialRole = credentialRoleOf(rawControl, signInContext);
  const selectedOptionLabel = rawControl.selectedOptionLabel.trim();
  const valueReadability = readabilityOf(rawControl, kind, credentialRole);
  const base: Omit<
    ApplyFormControl,
    "questionKind" | "answerControlType" | "answered"
  > = {
    ref: rawControl.ref ?? `c${rawControl.index}`,
    ...(rawControl.interaction ? { interaction: rawControl.interaction } : {}),
    ...(rawControl.frame ? { frame: { ...rawControl.frame } } : {}),
    kind,
    ...(kind === "file" && (rawControl.id || rawControl.name)
      ? {
          fileControlKey: JSON.stringify([
            rawControl.frame ?? null,
            rawControl.scopeKey ?? "",
            rawControl.name ? ["name", rawControl.name] : ["id", rawControl.id],
          ]),
        }
      : {}),
    nativeIdentity: JSON.stringify([
      rawControl.id,
      rawControl.name,
      rawControl.scopeKey ?? null,
      rawControl.frame ?? null,
    ]),
    ...(rawControl.visibility ? { visibility: rawControl.visibility } : {}),
    ...(rawControl.scopeKey ? { scopeKey: rawControl.scopeKey } : {}),
    ...(rawControl.formIndex !== undefined
      ? { formIndex: rawControl.formIndex }
      : {}),
    ...(rawControl.rowScopeKey ? { rowScopeKey: rawControl.rowScopeKey } : {}),
    ...(inputType === "tel" ? { telInput: true } : {}),
    ...(inputType === "tel" && rawControl.phoneCallingCode
      ? { phoneCallingCode: rawControl.phoneCallingCode }
      : {}),
    ...(rawControl.nativePhoneCountry
      ? { nativePhoneCountry: rawControl.nativePhoneCountry }
      : {}),
    ...(inputType === "url" ? { urlInput: true } : {}),
    ...(inputType === "month" || inputType === "date"
      ? { dateInputType: inputType }
      : {}),
    ...(inputType === "number" || inputType === "date" || inputType === "month"
      ? {
          inputConstraints: {
            type: inputType,
            ...(rawControl.min ? { min: rawControl.min } : {}),
            ...(rawControl.max ? { max: rawControl.max } : {}),
            ...(rawControl.step ? { step: rawControl.step } : {}),
          },
        }
      : {}),
    ...(inputType === "file" && rawControl.accept
      ? {
          acceptedTypes: rawControl.accept
            .split(",")
            .map((entry) => entry.trim().toLowerCase())
            .filter(Boolean),
        }
      : {}),
    label:
      kind === "radio" ? radioOptionLabel(rawControl) : rawControl.label.trim(),
    ...(rawControl.maxLength === 1 ? { maxLength: 1 } : {}),
    ...(rawControl.hint?.trim() ? { hint: rawControl.hint.trim() } : {}),
    groupLabel: rawControl.groupLabel.trim(),
    sectionPath:
      rawControl.sectionPath ??
      rawControl.groupLabel
        .split(" — ")
        .map((part) => part.trim())
        .filter(Boolean),
    ...(rawControl.pageChrome ||
    ((inputType === "search" ||
      rawControl.role.toLowerCase() === "searchbox") &&
      kind === "text" &&
      !rawControl.required &&
      !rawControl.selectedItems &&
      rawControl.options.length === 0)
      ? { pageChrome: true }
      : {}),
    ...(kind === "radio" ||
    (kind === "checkbox" && (rawControl.choiceGroupKey || !rawControl.required))
      ? {
          choiceGroupKey:
            rawControl.choiceGroupKey ??
            (kind === "radio"
              ? radioGroupKey(rawControl, unnamedRadioPeers)
              : rawControl.name.trim()
                ? `${rawControl.scopeKey ?? "root"}:name:${rawControl.name.trim()}`
                : `ref:${rawControl.ref ?? `c${rawControl.index}`}`),
        }
      : {}),
    placeholder: rawControl.placeholder.trim(),
    required: rawControl.required,
    requiredOnPage: rawControl.required,
    disabled: rawControl.disabled,
    readOnly: rawControl.readOnly,
    visible: rawControl.visible,
    // A task-local password can be present long enough to submit a sign-in
    // form, but it must never enter the observation/model/tool trace.
    value:
      credentialRole === "password" || credentialRole === "one_time_code"
        ? ""
        : rawControl.value,
    credentialRole,
    ...(rawControl.verificationCodeBox ? { verificationCodeBox: true } : {}),
    checked: rawControl.checked,
    options: rawControl.options,
    selectedOptionLabel,
    ...(rawControl.selectedItems
      ? { selectedItems: [...rawControl.selectedItems] }
      : {}),
    ...(valueReadability ? { valueReadability } : {}),
    invalid: rawControl.invalid,
    validationMessage: rawControl.validationMessage,
    ...(rawControl.upload ? { upload: rawControl.upload } : {}),
  };
  const control: ApplyFormControl = {
    ...base,
    questionKind: inferQuestionKind(base),
    answerControlType: toAnswerControlType(kind, rawControl.multiple),
    answered: false,
  };
  return {
    ...control,
    answered:
      credentialRole === "password" || credentialRole === "one_time_code"
        ? rawControl.secretValuePresent === true || rawControl.value.length > 0
        : isControlAnswered(control),
  };
}

/**
 * A radio group is one question. Once one option is selected, every option
 * in that group belongs to an answered question; `checked` still identifies
 * the chosen value. Treating each unselected option as a separate empty
 * required field makes an agent overwrite a valid Yes with No (and vice
 * versa) while trying to satisfy an impossible form state.
 */
function shareChoiceAnswers(controls: readonly ApplyFormControl[]): void {
  const choiceGroups = new Map<string, ApplyFormControl[]>();
  for (const control of controls) {
    if (
      (control.kind !== "radio" && control.kind !== "checkbox") ||
      !control.choiceGroupKey
    )
      continue;
    const key = `${control.kind}:${control.choiceGroupKey}`;
    const group = choiceGroups.get(key);
    if (group) group.push(control);
    else choiceGroups.set(key, [control]);
  }
  for (const group of choiceGroups.values()) {
    const first = group[0];
    if (!first) continue;
    const kind = first.kind;
    if (kind === "checkbox" && group.length < 2) continue;
    const anyChecked = group.some((candidate) => candidate.checked);
    const visibleGroup = group.some((candidate) => candidate.visible)
      ? group.filter((candidate) => candidate.visible)
      : group;
    const options = visibleGroup.map(
      (candidate) => candidate.label || candidate.value,
    );
    for (const control of group) {
      if (kind === "radio" || !control.required) control.answered = anyChecked;
      // Radio choices must pass through the same saved-answer matching as a
      // select. Otherwise a saved prose answer appears usable until every
      // individual radio is refused, without a question for the person.
      if (kind === "checkbox") control.answerControlType = "multi_choice";
      control.options = [...options];
    }
  }
}
