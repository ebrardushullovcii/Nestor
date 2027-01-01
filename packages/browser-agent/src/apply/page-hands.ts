import type {
  ApplyControlValueReadability,
  ApplyRawPageHands,
  RawApplyControl,
  RawApplyPage,
  RawApplyPlacement,
} from "@nestor/contracts";
import {
  isOpaqueControlValue,
  isVerificationCodeControl,
} from "@nestor/contracts";

import {
  inferActionKind,
  inferQuestionKind,
  isControlAnswered,
  normalizeSignal,
  toAnswerControlType,
} from "./control-classification";
import type {
  ApplyControlKind,
  ApplyFormAction,
  ApplyFormControl,
  ApplyFormObservation,
  ApplyLinkDestination,
  ApplyPageHands,
  ApplyPageLink,
  ApplyPlacement,
  ApplyStepPosition,
} from "./types";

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

/** Reads "Step 2 of 4" style progress out of whatever the page happens to call it. */
export function readStepPosition(
  stepLabel: string | null,
  bodyText: string,
): ApplyStepPosition {
  const label = stepLabel?.trim() || null;
  const haystack = label ?? bodyText.slice(0, 4_000);
  // A progress bar that lists every step says which one is current
  // ("completed step 1 of 5 … current step 2 of 5 … step 3 of 5", as
  // Workday's does); the first step it lists is not where the form is.
  const steps = [
    ...haystack.matchAll(
      /\b(?:step|page|section)\s+(\d{1,2})\s*(?:of|\/|from)\s*(\d{1,2})\b/giu,
    ),
  ];
  const before = (match: RegExpMatchArray) =>
    haystack.slice(Math.max(0, (match.index ?? 0) - 24), match.index ?? 0);
  const numbered =
    steps.find((match) => /\bcurrent\W*$/iu.test(before(match))) ??
    steps.find((match) => !/\bcomplete(?:d)?\W*$/iu.test(before(match))) ??
    steps[0];
  if (numbered?.[1] && numbered[2]) {
    return {
      label,
      index: Number.parseInt(numbered[1], 10),
      total: Number.parseInt(numbered[2], 10),
    };
  }
  const bare = /\b(\d{1,2})\s*\/\s*(\d{1,2})\b/u.exec(haystack);
  if (label && bare?.[1] && bare[2]) {
    return {
      label,
      index: Number.parseInt(bare[1], 10),
      total: Number.parseInt(bare[2], 10),
    };
  }
  return { label, index: null, total: null };
}

/** What a link opens, judged only by its own address. */
function readLinkDestination(resolved: URL | null): ApplyLinkDestination {
  if (!resolved) {
    return "other";
  }
  if (resolved.protocol === "mailto:") {
    return "email";
  }
  if (resolved.protocol !== "https:" && resolved.protocol !== "http:") {
    return "other";
  }
  return /\.(?:pdf|docx?|rtf|odt)$/iu.test(resolved.pathname)
    ? "document"
    : "page";
}

function hashSignature(parts: readonly string[]): string {
  let hash = 2166136261;
  const joined = parts.join(" ");
  for (let index = 0; index < joined.length; index += 1) {
    hash ^= joined.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function placementOf(raw: RawApplyPlacement): ApplyPlacement {
  return {
    ...(raw.scopeKey ? { scopeKey: raw.scopeKey } : {}),
    ...(raw.formIndex !== undefined ? { formIndex: raw.formIndex } : {}),
    ...(raw.section?.trim() ? { section: raw.section.trim() } : {}),
    ...(raw.nearby?.trim() ? { nearby: raw.nearby.trim() } : {}),
    ...(raw.inForm ? { inForm: true } : {}),
  };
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

/**
 * Toggle buttons that answer one question read as that question's choices.
 * Ashby's Yes/No is two `aria-pressed` buttons inside the question's field:
 * as buttons, Fill handed them to the person; as a radio group named after
 * the question, they go through the answer path like any other choice. The
 * control keeps the button's own handle, so pressing it is the same press.
 */
function withToggleChoices(raw: RawApplyPage): RawApplyPage {
  const groups = new Map<string, RawApplyPage["actions"]>();
  for (const action of raw.actions) {
    const question = action.section?.trim();
    if (action.pressed === undefined || !question) continue;
    groups.set(question, [...(groups.get(question) ?? []), action]);
  }
  const toggles = [...groups].filter(([, group]) => group.length >= 2);
  if (!toggles.length) return raw;
  const taken = new Set(toggles.flatMap(([, group]) => group));
  return {
    ...raw,
    actions: raw.actions.filter((action) => !taken.has(action)),
    controls: [
      ...raw.controls,
      ...toggles.flatMap(([question, group]) =>
        group.map(
          (action): RawApplyControl => ({
            ref: action.ref ?? `a${action.index}`,
            index: -1 - action.index,
            tagName: "button",
            inputType: "radio",
            role: "radio",
            id: "",
            name: `pressed:${question}`,
            scopeKey: "pressed",
            label: action.label.trim(),
            groupLabel: question,
            placeholder: "",
            autocomplete: "",
            // Only the question's own label says so (its required mark, or
            // a trailing *); a button has no required attribute.
            required:
              action.sectionRequired === true || /\*\s*$/u.test(question),
            invalid: false,
            validationMessage: "",
            disabled: action.disabled,
            readOnly: false,
            visible: action.visible,
            value: action.label.trim(),
            checked: action.pressed === true,
            multiple: false,
            options: [],
            selectedOptionLabel: "",
          }),
        ),
      ),
    ],
  };
}

export function buildApplyFormObservation(
  page: RawApplyPage,
  observedAt: string,
): ApplyFormObservation {
  const raw = withToggleChoices(page);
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
  const controls: ApplyFormControl[] = raw.controls.map((rawControl) => {
    const kind = toControlKind(rawControl);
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
    const credentialRole = oneTimeCode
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
    const selectedOptionLabel = rawControl.selectedOptionLabel.trim();
    const hasReadableItems =
      rawControl.selectedItems?.some((item) => item.trim().length > 0) ?? false;
    const valueReadability: ApplyControlValueReadability | undefined =
      credentialRole === "password" || credentialRole === "one_time_code"
        ? undefined
        : rawControl.valueReadability &&
            rawControl.valueReadability !== "readable"
          ? rawControl.valueReadability
          : (kind === "select" || kind === "combobox") &&
              !selectedOptionLabel &&
              !hasReadableItems &&
              isOpaqueControlValue(rawControl.value)
            ? "opaque"
            : undefined;
    const base: Omit<
      ApplyFormControl,
      "questionKind" | "answerControlType" | "answered"
    > = {
      ref: rawControl.ref ?? `c${rawControl.index}`,
      ...(rawControl.interaction
        ? { interaction: rawControl.interaction }
        : {}),
      ...(rawControl.frame ? { frame: { ...rawControl.frame } } : {}),
      kind,
      ...(kind === "file" && (rawControl.id || rawControl.name)
        ? {
            fileControlKey: JSON.stringify([
              rawControl.frame ?? null,
              rawControl.scopeKey ?? "",
              rawControl.name
                ? ["name", rawControl.name]
                : ["id", rawControl.id],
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
      ...(rawControl.rowScopeKey
        ? { rowScopeKey: rawControl.rowScopeKey }
        : {}),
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
      ...(inputType === "number" ||
      inputType === "date" ||
      inputType === "month"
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
        kind === "radio"
          ? radioOptionLabel(rawControl)
          : rawControl.label.trim(),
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
      (kind === "checkbox" &&
        (rawControl.choiceGroupKey || !rawControl.required))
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
          ? rawControl.secretValuePresent === true ||
            rawControl.value.length > 0
          : isControlAnswered(control),
    };
  });

  // A radio group is one question. Once one option is selected, every option
  // in that group belongs to an answered question; `checked` still identifies
  // the chosen value. Treating each unselected option as a separate empty
  // required field makes an agent overwrite a valid Yes with No (and vice
  // versa) while trying to satisfy an impossible form state.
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

  const actions: ApplyFormAction[] = raw.actions.map((rawAction) => ({
    ref: rawAction.ref ?? `a${rawAction.index}`,
    ...(rawAction.frame ? { frame: { ...rawAction.frame } } : {}),
    label: rawAction.label.trim(),
    ...(rawAction.role ? { role: rawAction.role } : {}),
    // Tabs select a panel. Their native submit status remains separate.
    kind: rawAction.role === "tab" ? "other" : inferActionKind(rawAction.label),
    visible: rawAction.visible,
    disabled: rawAction.disabled,
    ...(rawAction.formAction ? { formAction: rawAction.formAction } : {}),
    ...(rawAction.formMethod ? { formMethod: rawAction.formMethod } : {}),
    ...(rawAction.submitsForm !== undefined
      ? { submitsForm: rawAction.submitsForm }
      : {}),
    ...placementOf(rawAction),
  }));

  const links: ApplyPageLink[] = raw.links.map((rawLink) => {
    let resolved: URL | null = null;
    try {
      resolved = new URL(rawLink.href, raw.url ?? undefined);
    } catch {
      resolved = null;
    }
    return {
      ref: rawLink.ref ?? `l${rawLink.index}`,
      ...(rawLink.frame ? { frame: { ...rawLink.frame } } : {}),
      label: rawLink.label.trim(),
      href: resolved ? resolved.toString() : rawLink.href,
      origin:
        resolved &&
        (resolved.protocol === "https:" || resolved.protocol === "http:")
          ? resolved.origin
          : null,
      destination: readLinkDestination(resolved),
      opensNewWindow: /^_blank$/iu.test(rawLink.target.trim()),
      visible: rawLink.visible,
      topOffset: rawLink.topOffset,
    };
  });

  let origin: string | null = null;
  try {
    origin = raw.url ? new URL(raw.url).origin : null;
  } catch {
    origin = null;
  }

  return {
    ...(raw.tabs ? { tabs: raw.tabs } : {}),
    ...(raw.navigationNote ? { navigationNote: raw.navigationNote } : {}),
    observedAt,
    signature: hashSignature([
      raw.url ?? "",
      raw.stepLabel ?? "",
      JSON.stringify(raw.accountWindow ?? null),
      ...controls.map(
        (control) =>
          `${control.ref}|${control.kind}|${normalizeSignal(control.label)}|${control.required}|${control.answered}|${control.valueReadability ?? ""}`,
      ),
      ...actions.map(
        (action) =>
          `${action.ref}|${action.kind}|${action.role ?? ""}|${action.submitsForm ?? ""}|${normalizeSignal(action.label)}`,
      ),
      ...links.map((link) => `${link.ref}|${normalizeSignal(link.label)}`),
    ]),
    url: raw.url,
    ...(raw.networkMutationCount !== undefined
      ? { networkMutationCount: raw.networkMutationCount }
      : {}),
    ...(raw.accountWindow ? { accountWindow: raw.accountWindow } : {}),
    ...(raw.summaryRows?.length
      ? {
          summaryRows: raw.summaryRows.map((row) => ({
            label: row.label,
            value: row.value,
            ...(row.frame ? { frame: row.frame } : {}),
          })),
        }
      : {}),
    ...(raw.embeddedFrames?.length
      ? {
          embeddedFrames: raw.embeddedFrames.map((frame) => ({ ...frame })),
        }
      : {}),
    origin,
    title: raw.title,
    step: readStepPosition(raw.stepLabel, raw.bodyText),
    bodyTextExcerpt: raw.bodyText,
    ...(raw.bodyText.length > 6_000
      ? { bodyTextForQuestions: raw.bodyText }
      : {}),
    headings: raw.headings.map((heading) => ({
      level: heading.level,
      text: heading.text,
    })),
    controls,
    actions,
    links,
    clickables: raw.clickables.map((clickable) => ({
      ref: clickable.ref ?? `e${clickable.index}`,
      label: clickable.label,
      role: clickable.role,
      tagName: clickable.tagName,
      visible: clickable.visible,
      disabled: clickable.disabled,
      ...(clickable.frame ? { frame: { ...clickable.frame } } : {}),
      ...placementOf(clickable),
    })),
    openedTabs: raw.openedTabs.map((tab) => ({
      index: tab.index,
      url: tab.url,
      title: tab.title,
    })),
    loading: raw.loading,
    ...(raw.uploads ? { uploads: raw.uploads } : {}),
    validationErrors: raw.validationErrors,
    blocker: null,
  };
}

/**
 * Wraps the browser layer's mechanics into the hands the loop uses.
 *
 * The only thing added here is meaning: writes pass straight through.
 */
export function createApplyPageHands(
  mechanics: ApplyRawPageHands,
  now: () => Date = () => new Date(),
): ApplyPageHands {
  const readLinkedText = mechanics.readLinkedText;
  return {
    ...(mechanics.watchFormMutations
      ? { watchFormMutations: mechanics.watchFormMutations }
      : {}),
    ...(mechanics.screenshot ? { screenshot: mechanics.screenshot } : {}),
    ...(mechanics.pointer ? { pointer: mechanics.pointer } : {}),
    ...(mechanics.generateAccountCredential
      ? { generateAccountCredential: mechanics.generateAccountCredential }
      : {}),
    ...(mechanics.resolveAccountCredential
      ? { resolveAccountCredential: mechanics.resolveAccountCredential }
      : {}),
    ...(mechanics.listAccountDrafts
      ? { listAccountDrafts: mechanics.listAccountDrafts }
      : {}),
    ...(mechanics.fillAccountDraft
      ? { fillAccountDraft: mechanics.fillAccountDraft }
      : {}),
    ...(mechanics.openTab ? { openTab: mechanics.openTab } : {}),
    ...(mechanics.switchTab ? { switchTab: mechanics.switchTab } : {}),
    ...(mechanics.closeTab ? { closeTab: mechanics.closeTab } : {}),
    ...(mechanics.closeAuxiliaryTabs
      ? { closeAuxiliaryTabs: mechanics.closeAuxiliaryTabs }
      : {}),
    ...(mechanics.readMailboxSession
      ? { readMailboxSession: mechanics.readMailboxSession }
      : {}),
    ...(mechanics.readProviderSessions
      ? { readProviderSessions: mechanics.readProviderSessions }
      : {}),
    observe: async () =>
      buildApplyFormObservation(
        await mechanics.readPage(),
        now().toISOString(),
      ),
    ...(mechanics.prepareBrowserCredentials
      ? { prepareBrowserCredentials: mechanics.prepareBrowserCredentials }
      : {}),
    ...(mechanics.listSavedCredentials
      ? { listSavedCredentials: mechanics.listSavedCredentials }
      : {}),
    ...(mechanics.fillSavedCredential
      ? { fillSavedCredential: mechanics.fillSavedCredential }
      : {}),
    navigate: (...args) => mechanics.navigate(...args),
    clickElement: (ref, options) =>
      options
        ? mechanics.clickElement(ref, options)
        : mechanics.clickElement(ref),
    ...(mechanics.clickAuthorizedLoginAction
      ? { clickAuthorizedLoginAction: mechanics.clickAuthorizedLoginAction }
      : {}),
    ...(mechanics.clickAuthorizedFormAction
      ? { clickAuthorizedFormAction: mechanics.clickAuthorizedFormAction }
      : {}),
    ...(mechanics.clickWithoutWrites
      ? { clickWithoutWrites: mechanics.clickWithoutWrites }
      : {}),
    ...(mechanics.clickBoundAction
      ? { clickBoundAction: mechanics.clickBoundAction }
      : {}),
    pressKey: (ref, key) => mechanics.pressKey(ref, key),
    scroll: (direction) => mechanics.scroll(direction),
    wait: (milliseconds) => mechanics.wait(milliseconds),
    goBack: () => mechanics.goBack(),
    readText: (ref) => mechanics.readText(ref),
    ...(readLinkedText ? { readLinkedText: () => readLinkedText() } : {}),
    fillText: (ref, value) => mechanics.fillText(ref, value),
    ...(mechanics.typeKeys
      ? {
          typeKeys: (
            ref: string,
            text: string,
            options?: { replace?: boolean },
          ) => mechanics.typeKeys!(ref, text, options),
        }
      : {}),
    chooseOption: (ref, optionLabel) =>
      mechanics.chooseOption(ref, optionLabel),
    ...(mechanics.selectOption
      ? {
          selectOption: (ref, optionLabel, options) =>
            mechanics.selectOption!(ref, optionLabel, options),
        }
      : {}),
    ...(mechanics.readOptions
      ? { readOptions: (ref: string) => mechanics.readOptions!(ref) }
      : {}),
    ...(mechanics.inspectPicker
      ? {
          inspectPicker: (ref, options) =>
            mechanics.inspectPicker!(ref, options),
        }
      : {}),
    setToggle: (ref, checked) => mechanics.setToggle(ref, checked),
    uploadFile: (ref, file) => mechanics.uploadFile(ref, file),
    clickAction: (ref) => mechanics.clickAction(ref),
    ...(mechanics.checkAction
      ? { checkAction: (ref: string) => mechanics.checkAction!(ref) }
      : {}),
    followLink: (ref) => mechanics.followLink(ref),
    ...(mechanics.adoptOpenedTab
      ? { adoptOpenedTab: (index) => mechanics.adoptOpenedTab!(index) }
      : {}),
    ...(mechanics.readAccountFlowEntry
      ? {
          readAccountFlowEntry: (origins: readonly string[]) =>
            mechanics.readAccountFlowEntry!(origins),
        }
      : {}),
    ...(mechanics.clickOpeningAccountWindow
      ? {
          clickOpeningAccountWindow: (grant) =>
            mechanics.clickOpeningAccountWindow!(grant),
        }
      : {}),
    ...(mechanics.renewAccountWindow
      ? {
          renewAccountWindow: (expected) =>
            mechanics.renewAccountWindow!(expected),
        }
      : {}),
  };
}
