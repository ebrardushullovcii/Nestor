import type {
  RawApplyControl,
  RawApplyPage,
  RawApplyPlacement,
} from "@nestor/contracts";
import { inferActionKind, normalizeSignal } from "./control-classification";
import { readControls } from "./read-controls";
import type {
  ApplyFormAction,
  ApplyFormObservation,
  ApplyLinkDestination,
  ApplyPageLink,
  ApplyPlacement,
  ApplyStepPosition,
} from "./page-types";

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

/** The page as the model works with it, from what the browser read. */
export function buildApplyFormObservation(
  page: RawApplyPage,
  observedAt: string,
): ApplyFormObservation {
  const raw = withToggleChoices(page);
  const controls = readControls(raw);
  const actions = raw.actions.map(readAction);
  const links = raw.links.map((link) => readLink(link, raw.url));
  return {
    ...(raw.tabs ? { tabs: raw.tabs } : {}),
    ...(raw.navigationNote ? { navigationNote: raw.navigationNote } : {}),
    observedAt,
    signature: pageSignature(raw, { controls, actions, links }),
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
    origin: URL.parse(raw.url ?? "")?.origin ?? null,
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

function pageSignature(
  raw: RawApplyPage,
  {
    controls,
    actions,
    links,
  }: Pick<ApplyFormObservation, "controls" | "actions" | "links">,
): string {
  return hashSignature([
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
  ]);
}

function readAction(
  rawAction: RawApplyPage["actions"][number],
): ApplyFormAction {
  return {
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
  };
}

function readLink(
  rawLink: RawApplyPage["links"][number],
  pageUrl: string | null | undefined,
): ApplyPageLink {
  let resolved: URL | null = null;
  try {
    resolved = new URL(rawLink.href, pageUrl ?? undefined);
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
}
