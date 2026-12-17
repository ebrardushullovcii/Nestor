import {
  APPLY_CONTROL_SELECTOR,
  APPLY_LISTBOX_TRIGGER_SELECTOR,
  isOpaqueControlValue,
  isVerificationCodeControl,
} from "@nestor/contracts";
import {
  rememberVerificationSecret,
  setVerificationPagePrivate,
  wasObservedInPrivateMailbox,
} from "@nestor/core/run-trace";
import { screenshotPage, pointerPage } from "./page-image-input";
import { readPressability } from "./element-state";
import { watchFormMutations, watchPagePress } from "./page-press-facts";
import { waitForPageSettle } from "./wait-for-page-settle";
import { withBrowserReadLiveness } from "./browser-read-liveness";
import {
  isMainDocumentRequest,
  withNavigationLiveness,
  withPageConnectionLiveness,
} from "./browser-navigation";
import {
  tracePageHands,
  tracePage,
  setVerificationTracePage,
} from "./trace-page";
import {
  activeTaskPage,
  withTaskPageTabs,
  configureTaskPageOwner,
} from "./task-page-tabs";

import { watchPageSelfLimits } from "./self-limit-page";
import {
  trackAccountFlowEntry,
  readAccountFlowEntry,
  redactAccountUrl,
} from "./account-flow-entry";
import { clickPreparedLoginAction } from "./application-login-action";
import {
  executeUploadFileGesture,
  primeUploadTargetField,
  uploadTargetField,
} from "./upload-file-gesture";
import { withAccountWindowSession } from "./account-window-session";
import {
  choosePageOption,
  inspectPagePicker,
  openListsBefore,
  readPageOptions,
  settleFieldLookup,
} from "./choose-page-option";
import { watchControlRequests, type ControlRequests } from "./control-requests";
import { withListboxesReader, type ListsBefore } from "./listbox-relation";
import {
  collectCustomComboboxStates,
  type CustomComboboxState,
} from "./custom-combobox-state";
import {
  clickPresent,
  evaluatePresent,
  inspectPresentClickTarget,
  presentControl,
  setPresentToggle,
} from "./present-control";
import { controlResultState } from "./control-result-state";
import {
  inspectAndReplacePlainFieldText,
  replaceFieldText,
} from "./replace-field-text";
import { typeFieldKeys } from "./type-field-keys";
import type {
  ApplyBlockedAttempt,
  RawApplyClickable,
  RawApplyPlacement,
  RawApplyHeading,
  RawApplyOpenedTab,
  ApplyNavigationResult,
  ApplyPageSession,
  ApplyRawPageHands,
  ApplyServiceWorkerFinding,
  ApplyUploadFile,
  ApplyWriteResult,
  RawApplyAction,
  RawApplyControl,
  RawApplyUpload,
  RawApplyLink,
  RawApplyPage,
  RawApplyPageMessage,
} from "@nestor/contracts";
import { describeBrowserError, isPageReplacedError } from "@nestor/contracts";
import type { Frame, Locator, Page, Request } from "playwright";
import {
  readVisibleFrameMetadata,
  safeFrameOriginOf,
  summarizeEmbeddedFrames,
} from "./apply-embedded-frames";
import { readPageLinkedText } from "./page-linked-text";
import { isVisibleFrame, readVisibleText } from "./visible-page-text";
import {
  readClosedShadowControls,
  clickClosedShadowControl,
  setClosedShadowToggle,
} from "./closed-shadow-controls";
import {
  controlSnapshot,
  controlRefFrame,
  boundControlLocator,
  hasBoundControlRefs,
} from "./page-control-refs";
export {
  installPageMessageRecorderInPage,
  PAGE_MESSAGE_CONSOLE_PREFIX,
  pageMessageReadsAsFailure,
} from "./page-messages";
import {
  watchAttachmentUploads,
  withAttachmentUploadOutcomes,
} from "./attachment-upload-ledger";

import {
  closePrepareOnlyAuthorizedFormActionWindow,
  closePrepareOnlyIntermediateMutationWindow,
  ensurePrepareOnlyMutationGuard,
  getBlockedPrepareOnlyAttempts,
  openPrepareOnlyAuthorizedFormActionWindow,
  openPrepareOnlyIntermediateMutationWindow,
  closePrepareOnlyAttachmentUploadWindow,
  allowPrepareOnlyRunNavigation,
  markPrepareOnlyPickerChoice,
  openPrepareOnlyAttachmentUploadWindow,
  registerPrepareOnlyPreparedValue,
  readPrepareOnlyIntermediateWriteCount,
  drainPrepareOnlyIntermediateWrites,
  type ApplicationRunServiceWorkerSentinel,
  waitForPrepareOnlyAuthorizedFormAction,
  hasPrepareOnlyPreparedValues,
  isClaimedAccountWindow,
} from "./playwright-application-flow";
import { readChildFramePageMessages } from "./child-frame-messages";

/**
 * Reading and writing an application form, and nothing else.
 *
 * This is the browser half of the apply seam. It knows how to find the
 * controls on a page, report what they say about themselves, and change one of
 * them. It does not know what a resume field is, which control should be
 * touched next, or whether a write is allowed; that is workflow policy and
 * lives above this layer.
 */

export { APPLY_CONTROL_SELECTOR } from "@nestor/contracts";
export const APPLY_ACTION_SELECTOR = `:is(button, input[type='submit'], input[type='button'], [role='button'], [role='tab']):not(${APPLY_LISTBOX_TRIGGER_SELECTOR})`;

// A tab implemented as an anchor keeps its panel-navigation semantics and
// has one action handle, rather than a second ordinary-link handle.
export const APPLY_LINK_SELECTOR = `a[href]:not([role='tab'], ${APPLY_LISTBOX_TRIGGER_SELECTOR})`;

/**
 * Everything else a person could press.
 *
 * Sites are built out of divs with click handlers, cards, and tiles as often
 * as they are out of buttons. A harness that can only press a `<button>`
 * cannot use the web.
 */
export const APPLY_CLICKABLE_SELECTOR =
  "[onclick], [role='link'], [role='menuitem'], [role='tab'], [role='option'], [data-testid], [class*='card'], [class*='tile'], summary, label[for], [data-dropzone], [data-drop], [aria-dropeffect], [ondrop], [class*='dropzone' i]";

/**
 * Lets a page that is mid-navigation finish before it is read.
 * Network activity keeps the existing idle clock alive.
 */
async function settlePage(page: Page): Promise<void> {
  await page
    .waitForLoadState("domcontentloaded", { timeout: 0 })
    .catch(() => undefined);
}

const mutationCounts = new WeakMap<Page, { count: number }>();

function mutationCounter(page: Page): { count: number } {
  let counter = mutationCounts.get(page);
  if (!counter) {
    counter = { count: 0 };
    mutationCounts.set(page, counter);
    const current = counter;
    page.on("request", (request) => {
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method()))
        current.count += 1;
    });
  }
  return counter;
}

const APPLY_STEP_LABEL_SELECTOR =
  "[aria-current='step'], [role='progressbar'], [aria-label*='step' i]";
const CLOSED_SHADOW_SELECTOR = `${APPLY_CONTROL_SELECTOR}, ${APPLY_ACTION_SELECTOR}, ${APPLY_LINK_SELECTOR}, ${APPLY_CLICKABLE_SELECTOR}`;

async function collectRawApplyPage(page: Page): Promise<RawApplyPage> {
  watchPageSelfLimits(page);
  const counter = mutationCounter(page);
  watchAttachmentUploads(page);
  await settlePage(page);

  const readOnce = async (): Promise<{
    raw: RawApplyPage;
    mainPageMessages: RawApplyPageMessage[];
    closed: Awaited<ReturnType<typeof readClosedShadowControls>>;
  }> => {
    const [mainAndChildren, closed] = await Promise.all([
      (async () => {
        const { raw: mainRaw, mainPageMessages } =
          await readRawApplyPageOnce(page);
        const raw = withAttachmentUploadOutcomes(
          page,
          await includeChildFrameContent(page, mainRaw),
        );
        return { raw, mainPageMessages };
      })(),
      readClosedShadowControls(page, CLOSED_SHADOW_SELECTOR),
    ]);
    return { ...mainAndChildren, closed };
  };

  let collected: Awaited<ReturnType<typeof readOnce>>;
  try {
    collected = await readOnce();
  } catch (error) {
    if (!isPageReplacedError(error)) {
      throw new Error(
        describeBrowserError(error, "The page could not be read."),
      );
    }
    // The page moved on while it was being read. Wait for where it went and
    // read that: a second failure is genuinely the page's, and is said plainly.
    await settlePage(page);
    try {
      collected = await readOnce();
    } catch (retryError) {
      throw new Error(
        describeBrowserError(retryError, "The page could not be read."),
      );
    }
  }

  const { raw, mainPageMessages, closed } = collected;
  raw.clickables.push(...closed.clickables);
  raw.validationErrors.push(...closed.validationErrors);
  if (closed.bodyText)
    raw.bodyText = [raw.bodyText, closed.bodyText].filter(Boolean).join("\n\n");
  // Main-frame file field labels were already collected in the single main
  // snapshot evaluation; only child frames need a separate pass when present.
  const frames = page.frames();
  if (frames.length > 1) {
    await Promise.all(
      frames.slice(1).map(async (frame, childIdx) => {
        const fields = raw.controls.filter(
          (control) =>
            control.inputType === "file" &&
            (controlRefFrame(page, control.ref) === frame ||
              (!hasBoundControlRefs(page) &&
                control.ref?.startsWith(`f${childIdx}c`))),
        );
        if (!fields.length) return;
        const labels = await frame
          .locator("input[type='file']")
          .evaluateAll(readFileFieldLabels)
          .catch(() => []);
        fields.forEach((control, ordinal) => {
          if (labels[ordinal]) control.label = labels[ordinal]!;
        });
      }),
    );
  }
  const pageMessages = await readChildFramePageMessages(page, mainPageMessages);
  return {
    ...raw,
    ...(pageMessages.length ? { pageMessages } : {}),
    networkMutationCount: counter.count,
  };
}

/** Self-contained for evaluation in each frame, including open shadow roots. */
function readFileFieldLabels(inputs: Element[]): string[] {
  const headings = (root: Element | ShadowRoot): Element[] => {
    const result = [
      ...root.querySelectorAll("h1,h2,h3,h4,legend,[role='heading']"),
    ];
    for (const node of root.querySelectorAll("*"))
      if (node.shadowRoot) result.push(...headings(node.shadowRoot));
    return result;
  };
  const parent = (node: Element): Element | null =>
    node.parentElement ??
    (node.getRootNode() instanceof ShadowRoot
      ? (node.getRootNode() as ShadowRoot).host
      : null);
  return inputs.map((input) => {
    const own =
      input.getAttribute("aria-label")?.trim() ||
      Array.from((input as HTMLInputElement).labels ?? [])
        .map((label) => label.textContent?.trim())
        .join(" ");
    if (
      own &&
      !/^(?:choose|select|attach|upload|drop)\b.*\b(?:file|document)\b/iu.test(
        own,
      )
    )
      return "";
    for (
      let node = parent(input), depth = 0;
      node && depth < 12;
      node = parent(node), depth++
    ) {
      if (node.matches("form,body,main")) break;
      if (
        Array.from(node.querySelectorAll("input,textarea,select")).some(
          (other) => other !== input && !other.matches("input[type='hidden']"),
        )
      )
        break;
      const names = headings(node)
        .filter((heading) => heading.getClientRects().length > 0)
        .map(
          (heading) => heading.textContent?.replace(/\s+/gu, " ").trim() ?? "",
        )
        .filter((name) => name.length > 0 && name.length < 120);
      if (names.length === 1) return names[0]!;
    }
    return "";
  });
}

/**
 * Reads same-origin and cross-origin child frames through Playwright's frame
 * handles. Frame elements get explicit refs (`f0c1`, `f0a2`, …), so a later
 * tool call reaches the same frame instead of accidentally addressing a
 * similarly positioned element in the top document. Also records factual
 * geometry and DOM readability metadata for visible embedded frames so
 * cross-origin / zero-control iframes are never invisible in observations.
 */
async function includeChildFrameContent(
  page: Page,
  root: RawApplyPage,
): Promise<RawApplyPage> {
  const frames = page.frames().filter((frame) => frame !== page.mainFrame());
  if (frames.length === 0) return root;

  const rootOrigin = safeFrameOriginOf(root.url);
  const results = await Promise.all(
    frames.map(async (frame, index) => {
      const [meta, snapshot] = await Promise.all([
        readVisibleFrameMetadata(frame, rootOrigin),
        readApplyFrame(frame, index),
      ]);
      return { meta, snapshot };
    }),
  );
  const readable = results
    .map((item) => item.snapshot)
    .filter(
      (snapshot): snapshot is NonNullable<typeof snapshot> => snapshot !== null,
    );
  const embeddedFrames = summarizeEmbeddedFrames(results);
  if (readable.length === 0 && embeddedFrames.length === 0) return root;

  return {
    ...root,
    ...(embeddedFrames.length > 0 ? { embeddedFrames } : {}),
    bodyText: [root.bodyText, ...readable.map((item) => item.bodyText)]
      .filter(Boolean)
      .join("\n\n"),
    controls: [...root.controls, ...readable.flatMap((item) => item.controls)],
    actions: [...root.actions, ...readable.flatMap((item) => item.actions)],
    links: [...root.links, ...readable.flatMap((item) => item.links)],
    clickables: [
      ...root.clickables,
      ...readable.flatMap((item) => item.clickables),
    ],
    headings: [...root.headings, ...readable.flatMap((item) => item.headings)],
    validationErrors: [
      ...root.validationErrors,
      ...readable.flatMap((item) => item.validationErrors),
    ],
    ...(root.summaryRows?.length ||
    readable.some((item) => item.summaryRows.length)
      ? {
          summaryRows: [
            ...(root.summaryRows ?? []),
            ...readable.flatMap((item) => item.summaryRows),
          ],
        }
      : {}),
  };
}

async function readApplyFrame(frame: Frame, frameIndex: number) {
  try {
    if (!(await isVisibleFrame(frame))) return null;
    const owner = () => {
      try {
        const url = new URL(frame.url());
        return url.origin === "null" || url.username || url.password
          ? { origin: "null", pathname: "" }
          : { origin: url.origin, pathname: url.pathname };
      } catch {
        return { origin: "null", pathname: "" };
      }
    };
    const frameOwner = owner();
    const snapshot = {
      locator: (selector: string, kind: "c" | "a" | "l" | "e") =>
        controlSnapshot(frame, frame.locator(selector), { [kind]: selector }),
    };
    const [
      { controls, headings, validationErrors, bodyText },
      unplacedActions,
      links,
      unplacedClickables,
      actionPlacements,
      clickablePlacements,
      summaryRows,
    ] = await Promise.all([
      controlSnapshot(
        frame,
        frame.locator(
          [
            APPLY_CONTROL_SELECTOR,
            APPLY_PAGE_SELECTORS.headings,
            APPLY_PAGE_SELECTORS.validationErrors,
          ].join(", "),
        ),
        { c: APPLY_CONTROL_SELECTOR },
      ).evaluateAll(collectApplyDocumentSnapshot, {
        ...APPLY_PAGE_SELECTORS,
        controlRefPrefix: `f${frameIndex}`,
      }),
      snapshot.locator(APPLY_ACTION_SELECTOR, "a").evaluateAll(
        (elements, prefix): RawApplyAction[] =>
          elements.map((element, index) => {
            const html = element as HTMLElement;
            const input = element instanceof HTMLInputElement ? element : null;
            const button =
              element instanceof HTMLButtonElement ? element : null;
            const actionElement = input ?? button;
            const form = actionElement?.form ?? null;
            const style = window.getComputedStyle(html);
            return {
              ref: `${prefix}a${index}`,
              index,
              role: element.getAttribute("role")?.toLowerCase() ?? "",
              ...(element.hasAttribute("aria-pressed")
                ? { pressed: element.getAttribute("aria-pressed") === "true" }
                : {}),
              label:
                element.getAttribute("aria-label")?.trim() ||
                input?.value.trim() ||
                (html.innerText ?? html.textContent ?? "").trim(),
              visible:
                style.display !== "none" &&
                style.visibility !== "hidden" &&
                style.opacity !== "0" &&
                html.getClientRects().length > 0,
              disabled:
                Boolean(input?.disabled ?? button?.disabled) ||
                element.getAttribute("aria-disabled") === "true",
              ...(form
                ? {
                    formAction: (() => {
                      const declared = actionElement?.hasAttribute("formaction")
                        ? actionElement.formAction
                        : form.getAttribute("action");
                      const fallback =
                        window.location.protocol === "http:" ||
                        window.location.protocol === "https:"
                          ? `${window.location.origin}${window.location.pathname}${window.location.search}`
                          : window.location.href;
                      try {
                        return new URL(
                          declared || fallback,
                          document.baseURI,
                        ).toString();
                      } catch {
                        return form.action || fallback;
                      }
                    })(),
                    formMethod: (
                      (actionElement?.hasAttribute("formmethod")
                        ? actionElement.formMethod
                        : form.getAttribute("method")) || "GET"
                    ).toUpperCase(),
                    submitsForm:
                      button?.type === "submit" ||
                      input?.type === "submit" ||
                      input?.type === "image",
                  }
                : {}),
            };
          }),
        `f${frameIndex}`,
      ),
      // Links and other pressables are read as the top page reads them: one
      // that cannot be read leaves the frame's fields and buttons in place.
      snapshot
        .locator(APPLY_LINK_SELECTOR, "l")
        .evaluateAll((elements, prefix): RawApplyLink[] => {
          return elements.map((element, index) => {
            const html = element as HTMLElement;
            const anchor =
              element instanceof HTMLAnchorElement ? element : null;
            const style = window.getComputedStyle(html);
            const rect = html.getBoundingClientRect();
            return {
              ref: `${prefix}l${index}`,
              index,
              label:
                element.getAttribute("aria-label")?.trim() ||
                (html.innerText ?? html.textContent ?? "").trim() ||
                element.getAttribute("title")?.trim() ||
                "",
              href: anchor?.href || element.getAttribute("href") || "",
              target: anchor?.target.trim() ?? "",
              visible:
                style.display !== "none" &&
                style.visibility !== "hidden" &&
                style.opacity !== "0" &&
                html.getClientRects().length > 0,
              topOffset: Math.round(rect.top + window.scrollY),
            };
          });
        }, `f${frameIndex}`)
        .catch(() => [] as RawApplyLink[]),
      snapshot
        .locator(APPLY_CLICKABLE_SELECTOR, "e")
        .evaluateAll(
          (elements, [prefix, owned, controlSelector]): RawApplyClickable[] => {
            return elements.flatMap((element, index) => {
              // A button already has its own ref, with its form's action:
              // neither it nor anything inside it (a label span, an icon),
              // across shadow roots, is a second name to press it under.
              for (
                let node: Element | null = element;
                node;
                node =
                  node.parentElement ??
                  (node.getRootNode() instanceof ShadowRoot
                    ? (node.getRootNode() as ShadowRoot).host
                    : null)
              )
                if (node.matches(owned)) return [];
              const html = element as HTMLElement;
              const style = window.getComputedStyle(html);
              // A plain <label for="..."> pointing to an already-visible
              // non-toggle, non-file control only focuses that control, which
              // already has its own cN handle. Keep labels for checkboxes,
              // radios, file inputs, hidden controls, and interactive labels.
              if (
                element instanceof HTMLLabelElement &&
                !element.hasAttribute("onclick") &&
                !element.hasAttribute("role") &&
                !element.hasAttribute("tabindex") &&
                !element.hasAttribute("data-testid") &&
                !element.matches(
                  "[data-dropzone], [data-drop], [aria-dropeffect], [ondrop], [class*='dropzone' i], [class*='card'], [class*='tile']",
                )
              ) {
                const control = element.control;
                if (
                  control instanceof HTMLElement &&
                  !(
                    control instanceof HTMLInputElement &&
                    (control.type === "checkbox" ||
                      control.type === "radio" ||
                      control.type === "file" ||
                      control.type === "hidden")
                  ) &&
                  control.matches(controlSelector)
                ) {
                  const controlStyle = window.getComputedStyle(control);
                  if (
                    controlStyle.display !== "none" &&
                    controlStyle.visibility !== "hidden" &&
                    controlStyle.opacity !== "0" &&
                    control.getClientRects().length > 0
                  ) {
                    return [];
                  }
                }
              }
              const label =
                element.getAttribute("aria-label")?.trim() ||
                (html.innerText ?? html.textContent ?? "").trim() ||
                element.getAttribute("title")?.trim() ||
                "";
              if (!label) return [];
              return [
                {
                  ref: `${prefix}e${index}`,
                  index,
                  label,
                  role: element.getAttribute("role")?.toLowerCase() ?? "",
                  tagName: element.tagName.toLowerCase(),
                  disabled:
                    (element instanceof HTMLButtonElement &&
                      element.disabled) ||
                    element.getAttribute("aria-disabled") === "true",
                  visible:
                    style.display !== "none" &&
                    style.visibility !== "hidden" &&
                    style.opacity !== "0" &&
                    html.getClientRects().length > 0,
                  topOffset: 0,
                },
              ];
            });
          },
          [
            `f${frameIndex}`,
            `${APPLY_ACTION_SELECTOR}, ${APPLY_LISTBOX_TRIGGER_SELECTOR}`,
            APPLY_CONTROL_SELECTOR,
          ] as const,
        )
        .catch(() => [] as RawApplyClickable[]),
      // Where each sits is extra: a frame that will not say still reads.
      frame
        .locator(APPLY_ACTION_SELECTOR)
        .evaluateAll(readApplyPlacements)
        .catch(() => [] as RawApplyPlacement[]),
      frame
        .locator(APPLY_CLICKABLE_SELECTOR)
        .evaluateAll(readApplyPlacements)
        .catch(() => [] as RawApplyPlacement[]),
      frame
        .locator("dl")
        .evaluateAll(readApplySummaryRows)
        .catch(() => [] as { label: string; value: string }[]),
    ]);
    const currentOwner = owner();
    if (
      currentOwner.origin !== frameOwner.origin ||
      currentOwner.pathname !== frameOwner.pathname
    )
      return null;
    const enrichedControls = await enrichObservedControls(frame, controls);
    const actions = unplacedActions.map((action) => ({
      ...action,
      frame: frameOwner,
      ...actionPlacements[action.index],
    }));
    const clickables = unplacedClickables.map((clickable) => ({
      ...clickable,
      frame: frameOwner,
      ...clickablePlacements[clickable.index],
    }));
    return {
      controls: enrichedControls.map((control) => ({
        ...control,
        frame: frameOwner,
      })),
      actions,
      links: links.map((link) => ({ ...link, frame: frameOwner })),
      clickables,
      headings,
      bodyText,
      validationErrors,
      summaryRows: summaryRows.map((row) => ({ ...row, frame: frameOwner })),
    };
  } catch {
    return null;
  }
}

function readApplyStepLabelFromElements(elements: Element[]): string | null {
  const current = elements.find((element) =>
    element.matches("[aria-current='step']"),
  );
  const container = current?.closest("[role='list'], ol, ul");
  if (current && container) {
    const steps = Array.from(container.children).filter(
      (candidate) =>
        candidate.matches("li, [role='listitem']") &&
        (candidate.textContent ?? "").trim().length > 0,
    );
    const index = steps.findIndex(
      (candidate) => candidate === current || candidate.contains(current),
    );
    if (index >= 0 && steps.length >= 2) {
      const label = (
        (current as HTMLElement).innerText ??
        current.textContent ??
        ""
      ).trim();
      return `Step ${index + 1} of ${steps.length}${label ? `: ${label}` : ""}`;
    }
  }
  const progress = elements.find((element) =>
    element.matches("[role='progressbar'], [aria-label*='step' i]"),
  );
  return progress
    ? (
        (progress as HTMLElement).innerText ??
        progress.textContent ??
        ""
      ).trim()
    : null;
}

/** Reads present progress markers without waiting for an optional element. */
export async function readApplyStepLabel(
  page: Pick<Page, "locator">,
): Promise<string | null> {
  return page
    .locator(APPLY_STEP_LABEL_SELECTOR)
    .evaluateAll(readApplyStepLabelFromElements)
    .catch(() => null);
}

/**
 * Visible description-list rows: each `dt` with exactly one following `dd`
 * (also inside the `div` groups HTML allows). Generic page mechanics only;
 * nothing here interprets a row. Self-contained: Playwright serializes it.
 */
export function readApplySummaryRows(
  elements: Element[],
): { label: string; value: string }[] {
  const shown = (element: Element) => {
    const style = getComputedStyle(element);
    return (
      element.getClientRects().length > 0 &&
      style.visibility !== "hidden" &&
      style.display !== "none"
    );
  };
  const text = (element: Element) =>
    ((element as HTMLElement).innerText ?? element.textContent ?? "")
      .replace(/\s+/gu, " ")
      .trim();
  const doc = elements[0]?.ownerDocument;
  const activeModalDialogs = doc
    ? Array.from(
        doc.querySelectorAll(
          "dialog[open], [role='dialog'][aria-modal='true']",
        ),
      ).filter(
        (dialog) =>
          shown(dialog) &&
          Boolean(
            dialog.querySelector("input, select, textarea") &&
            dialog.querySelector("button, [role='button']"),
          ),
      )
    : [];
  const rows: { label: string; value: string }[] = [];
  for (const list of elements) {
    if (!shown(list)) continue;
    // Skip page navigation/header/footer chrome and page-level sidebars
    // outside a form (preserving review summaries inside a form layout).
    if (
      list.closest(
        "nav, header, footer, [role='navigation'], [role='banner'], [role='contentinfo']",
      )
    ) {
      continue;
    }
    const sidebar = list.closest("aside, [role='complementary']");
    if (sidebar && !sidebar.closest("form") && !list.closest("form")) {
      continue;
    }
    // When an interactive modal dialog is open, ignore background page lists.
    if (
      activeModalDialogs.length > 0 &&
      !activeModalDialogs.some((dialog) => dialog.contains(list))
    ) {
      continue;
    }
    const children = Array.from(list.children).flatMap((child) =>
      child.tagName === "DIV" ? Array.from(child.children) : [child],
    );
    const firstTermOrValue = children.find(
      (child) => child.tagName === "DT" || child.tagName === "DD",
    );
    // Reject inverted/malformed `<dl>` structures that lead with `<dd>` before
    // `<dt>`, which otherwise shift every term/value pair off by one.
    if (!firstTermOrValue || firstTermOrValue.tagName !== "DT") continue;
    for (let index = 0; index < children.length; index++) {
      const term = children[index]!;
      if (term.tagName !== "DT") continue;
      const values: Element[] = [];
      for (
        let next = index + 1;
        next < children.length && children[next]!.tagName !== "DT";
        next++
      )
        if (children[next]!.tagName === "DD") values.push(children[next]!);
      const [value] = values;
      if (values.length !== 1 || !value || !shown(term) || !shown(value))
        continue;
      const label = text(term);
      if (!label) continue;
      rows.push({
        label,
        value: text(value),
      });
    }
  }
  return rows;
}

export { readVisibleVerificationInputs } from "./trace-page";

export const APPLY_PAGE_SELECTORS = {
  controls: APPLY_CONTROL_SELECTOR,
  listboxTriggers: APPLY_LISTBOX_TRIGGER_SELECTOR,
  actions: APPLY_ACTION_SELECTOR,
  links: APPLY_LINK_SELECTOR,
  validationErrors: "[role='alert'], [aria-live='assertive']",
  headings: "h1, h2, h3, [role='heading']",
  clickables: APPLY_CLICKABLE_SELECTOR,
};

/**
 * Where each element sits: the part of the page holding it and whether that
 * part is a form. Self-contained: Playwright serializes it into each frame.
 * `collectApplyDocumentSnapshot` keeps the same reading for the top page.
 */
export function readApplyPlacements(elements: Element[]): RawApplyPlacement[] {
  const hasFieldsCache = new Map<Element | ShadowRoot, boolean>();
  const hasFields = (root: Element | ShadowRoot): boolean => {
    const cached = hasFieldsCache.get(root);
    if (cached !== undefined) return cached;
    const found =
      Boolean(
        root.querySelector(
          "input:not([type='hidden']):not([type='button']):not([type='submit']), select, textarea",
        ),
      ) ||
      Array.from(root.querySelectorAll("*")).some(
        (node) => node.shadowRoot && hasFields(node.shadowRoot),
      );
    hasFieldsCache.set(root, found);
    return found;
  };
  return elements.map((element) => {
    const words = (node: Element | null | undefined): string =>
      (node?.textContent ?? "").replace(/\s+/gu, " ").trim();
    const legends: string[] = [];
    for (
      let set = element.closest("fieldset");
      set;
      set = set.parentElement?.closest("fieldset") ?? null
    ) {
      const legend = words(set.querySelector(":scope > legend"));
      if (legend && !legends.includes(legend)) legends.unshift(legend);
    }
    let section = legends.join(" — ");
    let sectionBox: Element | null = section
      ? element.closest("fieldset")
      : null;
    if (!section) {
      const part = element.closest(
        "dialog, [role='dialog'], [role='alertdialog'], [role='region'], [role='group'], section, aside, form",
      );
      section = part
        ? part.getAttribute("aria-label")?.trim() ||
          words(
            document.getElementById(
              part.getAttribute("aria-labelledby")?.split(/\s+/u)[0] ?? "",
            ),
          ) ||
          words(part.querySelector("h1, h2, h3, h4, legend"))
        : "";
      if (section) sectionBox = part;
    }
    // The words beside it: the nearest box whose own text, without its
    // buttons and fields, says something short. Several buttons with one
    // label in one section (Workday's "Add" per history block) are told
    // apart by these words even when the section has a name.
    let nearby = "";
    let nearbyBox: Element | null = null;
    for (
      let box = element.parentElement, depth = 0;
      box && box !== document.body && depth < 5;
      box = box.parentElement, depth += 1
    ) {
      // Beyond a named section, look only as far as small boxes reach.
      if (section && box.getElementsByTagName("*").length > 400) break;
      const clone = box.cloneNode(true) as Element;
      clone
        .querySelectorAll(
          "button, a, input, select, textarea, svg, [role='button']",
        )
        .forEach((node) => node.remove());
      const text = words(clone);
      if (text.length > 300) break;
      if (text) {
        nearby = text;
        nearbyBox = box;
        break;
      }
    }
    if (!section && nearby) {
      section = nearby;
      sectionBox = nearbyBox;
    }
    // A field's menu may live inside several custom-element shadow roots.
    // Follow their hosts as well as DOM parents; do not treat the body as a
    // field group just because some other part of the page has an input.
    const parent = (node: Element): Element | null =>
      node.parentElement ??
      (node.getRootNode() instanceof ShadowRoot
        ? (node.getRootNode() as ShadowRoot).host
        : null);
    let inForm = Boolean(
      element.closest("form, fieldset, [role='form'], [role='group']"),
    );
    for (
      let box = parent(element), depth = 0;
      !inForm && box && box !== document.body && depth < 12;
      box = parent(box), depth += 1
    )
      inForm = Boolean(
        box.matches("form, fieldset, [role='form'], [role='group']") ||
        hasFields(box),
      );
    // A toggle button answers the question around it; whether that question
    // is required is said by its label (a "required" class, as Ashby's
    // title has, aria-required, or a trailing *).
    const sectionRequired =
      element.hasAttribute("aria-pressed") && sectionBox
        ? /\*\s*$/u.test(section) ||
          Boolean(
            sectionBox.querySelector(
              "[aria-required='true'], :is(label, legend, [class*='question-title'])[class*='required' i]",
            ),
          )
        : false;
    const owner =
      element instanceof HTMLButtonElement ||
      element instanceof HTMLInputElement
        ? element.form
        : element.closest("form");
    return {
      ...(owner && Array.from(document.forms).includes(owner)
        ? { formIndex: Array.from(document.forms).indexOf(owner) }
        : {}),
      section: section,
      ...(nearby && nearby !== section ? { nearby } : {}),
      inForm,
      ...(sectionRequired ? { sectionRequired } : {}),
    };
  });
}

export { personSubmissionObserverSource } from "./person-submission-observer";

/** Pure DOM snapshot, also usable after the person detaches the automation connection. */
export function collectApplyDocumentSnapshot(
  elements: Element[],
  selectors: typeof APPLY_PAGE_SELECTORS & { controlRefPrefix?: string },
  redactCredentials = false,
) {
  const matchingCache = new Map<string, Element[]>();
  const matching = (selector: string) => {
    let list = matchingCache.get(selector);
    if (!list) {
      list = elements.filter((element) => element.matches(selector));
      matchingCache.set(selector, list);
    }
    return list;
  };
  const styleCache = new Map<Element, CSSStyleDeclaration>();
  const computedStyle = (element: Element): CSSStyleDeclaration => {
    let style = styleCache.get(element);
    if (!style) {
      style = getComputedStyle(element);
      styleCache.set(element, style);
    }
    return style;
  };
  const rectCache = new Map<Element, DOMRect>();
  const boundingRect = (element: Element): DOMRect => {
    let rect = rectCache.get(element);
    if (!rect) {
      rect = element.getBoundingClientRect();
      rectCache.set(element, rect);
    }
    return rect;
  };
  const docScrollWidth = Math.max(
    innerWidth,
    document.documentElement.scrollWidth,
  );
  const docScrollHeight = Math.max(
    innerHeight,
    document.documentElement.scrollHeight,
  );
  const parentOf = (node: Element): Element | null => {
    const root = node.getRootNode();
    return (
      node.parentElement ?? (root instanceof ShadowRoot ? root.host : null)
    );
  };
  const visibilityByElement = new Map<
    Element,
    { ariaHidden: boolean; cssHidden: boolean }
  >();
  const inheritedVisibility = (
    element: Element,
  ): { ariaHidden: boolean; cssHidden: boolean } => {
    const existing = visibilityByElement.get(element);
    if (existing) return existing;
    const parent = parentOf(element);
    const ancestor = parent && inheritedVisibility(parent);
    const style = computedStyle(element);
    const visibility = {
      ariaHidden:
        ancestor?.ariaHidden === true ||
        element.getAttribute("aria-hidden") === "true",
      cssHidden:
        ancestor?.cssHidden === true ||
        element.hasAttribute("hidden") ||
        style.display === "none" ||
        style.contentVisibility === "hidden" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse" ||
        style.opacity === "0",
    };
    visibilityByElement.set(element, visibility);
    return visibility;
  };
  const fieldVisibility = (element: Element) => {
    const rect = boundingRect(element);
    return {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
      inViewport:
        rect.width > 0 &&
        rect.height > 0 &&
        rect.right > 0 &&
        rect.bottom > 0 &&
        rect.left < innerWidth &&
        rect.top < innerHeight,
      offCanvas:
        rect.right <= 0 ||
        rect.bottom <= 0 ||
        rect.left + scrollX >= docScrollWidth ||
        rect.top + scrollY >= docScrollHeight,
      zeroSize: rect.width === 0 || rect.height === 0,
      ...inheritedVisibility(element),
    };
  };
  const visibleCache = new Map<Element, boolean>();
  const painted = (facts: ReturnType<typeof fieldVisibility>) =>
    !facts.ariaHidden && !facts.cssHidden && !facts.zeroSize;
  const isElementVisible = (element: Element): boolean => {
    const cached = visibleCache.get(element);
    if (cached !== undefined) return cached;
    const result = painted(fieldVisibility(element));
    visibleCache.set(element, result);
    return result;
  };
  const chromeLandmark = (element: Element) =>
    element.matches(
      "footer, nav, search, [role='contentinfo'], [role='navigation'], [role='search'], [role='banner']",
    ) ||
    (element.tagName === "HEADER" &&
      !element.closest(
        "article, aside, main, nav, section, form, [role='main'], [role='form']",
      ));
  const isStandaloneSearchControl = (element: Element): boolean => {
    const input = element instanceof HTMLInputElement ? element : null;
    const type = input?.type.toLowerCase() ?? "";
    const role = (element.getAttribute("role") ?? "").toLowerCase();
    if (type !== "search" && role !== "searchbox") return false;
    if (
      role === "combobox" ||
      element.getAttribute("aria-autocomplete") ||
      element.getAttribute("aria-controls") ||
      element.getAttribute("aria-owns") ||
      element.hasAttribute("list") ||
      input?.required ||
      element.getAttribute("aria-required") === "true" ||
      element.closest("[role='combobox']")
    ) {
      return false;
    }
    return true;
  };
  const chromeCache = new Map<Element, boolean>();
  const inPageChrome = (element: Element): boolean => {
    if (isStandaloneSearchControl(element)) return true;
    const cached = chromeCache.get(element);
    if (cached !== undefined) return cached;
    const parent = parentOf(element);
    const result =
      chromeLandmark(element) || (parent !== null && inPageChrome(parent));
    chromeCache.set(element, result);
    return result;
  };
  const fieldDescriptions = matching(selectors.controls).flatMap((control) => {
    const root = control.getRootNode();
    // Live picker guidance can be aria-describedby too. Its text still stays
    // in the control's hint; only labels and explicit errors protect body text.
    const ids = ["aria-labelledby", "aria-errormessage"]
      .flatMap((attribute) =>
        (control.getAttribute(attribute) ?? "").split(/\s+/u),
      )
      .filter(Boolean);
    return [
      ...(control instanceof HTMLInputElement ||
      control instanceof HTMLSelectElement ||
      control instanceof HTMLTextAreaElement
        ? Array.from(control.labels ?? [])
        : []),
      ...ids.flatMap((id) => {
        const label =
          root instanceof Document || root instanceof ShadowRoot
            ? root.getElementById(id)
            : null;
        return label ? [label] : [];
      }),
    ];
  });
  const liveRegionRootCache = new Map<Node, boolean>();
  const rootHasLiveRegion = (node: Node): boolean => {
    const root = node.getRootNode();
    let has = liveRegionRootCache.get(root);
    if (has === undefined) {
      has =
        (root instanceof Document || root instanceof ShadowRoot) &&
        root.querySelector('[role="status"], [aria-live="polite"]') !== null;
      liveRegionRootCache.set(root, has);
    }
    return has;
  };
  const hiddenPickerAnnouncement = (node: HTMLElement): boolean => {
    if (!rootHasLiveRegion(node)) return false;
    const region = node.closest('[role="status"], [aria-live="polite"]');
    if (
      !region ||
      region.matches(selectors.controls) ||
      region.querySelector(selectors.controls) ||
      region.closest('[role="alert"], [aria-live="assertive"]') ||
      region.querySelector(
        '[role="alert"], [aria-live="assertive"], [aria-invalid="true"], input, select, textarea',
      ) ||
      fieldDescriptions.some(
        (description) =>
          description.contains(region) || region.contains(description),
      )
    )
      return false;
    const text = region.textContent ?? "";
    // Positive picker-navigation evidence only. Unknown live prose stays;
    // an error mixed with a picker announcement stays too.
    if (
      !/\b(?:\d+ (?:results?|options?) (?:are )?available|option .{1,100} selected|select is focused|use (?:up|down) and (?:up|down)|press (?:up|down|enter|escape))\b/iu.test(
        text,
      ) ||
      /\b(?:error|invalid|fail(?:ed|ure)?|missing|required|cannot|unable|denied|captcha|robot|must|try again)\b|\bplease (?:enter|choose|select|provide)\b/iu.test(
        text,
      )
    )
      return false;
    const navigationWords = new Set(
      "option options result results available selected select selection focused focus is are was currently current you your have has been a an the for of in on at by with can to and or use up down left right arrow arrows key keys enter escape esc tab space backspace home end press open close menu list choose choices type typing search term refine input value values edit clear remove exit move navigate item items".split(
        " ",
      ),
    );
    for (const control of matching(selectors.controls))
      for (const value of [
        control.getAttribute("placeholder"),
        "value" in control && typeof control.value === "string"
          ? control.value
          : "",
      ])
        for (const word of value?.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
          navigationWords.add(word);
    const announcement = text
      .replace(
        /\boption\s+[^.!?]{1,160}?\s*,?\s*(?:selected|focused)\b/giu,
        "option selected",
      )
      .replace(
        /(?:^|[.!?])\s*[^.!?]{1,160},\s*(?:selected|focused)\b/giu,
        ". selected",
      );
    if (
      (announcement.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).some(
        (word) => !/^\d+$/u.test(word) && !navigationWords.has(word),
      )
    )
      return false;
    for (
      let box: Element | null = region;
      box && box !== document.body;
      box = box.parentElement
    ) {
      const style = getComputedStyle(box);
      const rect = box.getBoundingClientRect();
      const clip = style.clip
        .match(/^rect\(([^)]+)\)$/u)?.[1]
        ?.split(/[,\s]+/u)
        .map(Number.parseFloat);
      const emptyClip =
        clip?.length === 4 &&
        clip.every(Number.isFinite) &&
        (clip[2]! <= clip[0]! || clip[1]! <= clip[3]!);
      const tiny =
        rect.width <= 1 &&
        rect.height <= 1 &&
        [style.overflow, style.overflowX, style.overflowY].includes("hidden");
      if (
        emptyClip ||
        tiny ||
        /^(?:inset\((?:50|100)%|circle\(0(?:px)?)/u.test(style.clipPath)
      )
        return true;
    }
    return false;
  };
  const largeListboxCache = new Map<Element, boolean>();
  const isOptionVisibleWithin = (
    option: Element,
    listbox: Element,
  ): boolean => {
    for (
      let el: Element | null = option;
      el && el !== listbox.parentElement;
      el = el.parentElement
    ) {
      if (
        el.hasAttribute("hidden") ||
        el.getAttribute("aria-hidden") === "true"
      )
        return false;
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden")
        return false;
      if (el === listbox) break;
    }
    return true;
  };
  const isLargeOpenListbox = (node: Element): boolean => {
    const cached = largeListboxCache.get(node);
    if (cached !== undefined) return cached;
    if (node.getAttribute("role")?.toLowerCase() !== "listbox") return false;
    let visibleOptions = 0;
    for (const option of node.querySelectorAll(
      "[role='option']:not([hidden]):not([aria-hidden='true'])",
    )) {
      if (!isOptionVisibleWithin(option, node)) continue;
      visibleOptions += 1;
      if (visibleOptions > 8) break;
    }
    const isLarge = visibleOptions > 8;
    largeListboxCache.set(node, isLarge);
    return isLarge;
  };
  const renderedText = (
    root: ParentNode,
    skipLargeListboxes = false,
    knownRootStyle?: CSSStyleDeclaration | null,
  ): string => {
    const parts: string[] = [];
    const rootStyle =
      knownRootStyle !== undefined
        ? knownRootStyle
        : root instanceof Element
          ? computedStyle(root)
          : null;
    if (
      rootStyle &&
      (rootStyle.display === "none" ||
        rootStyle.contentVisibility === "hidden" ||
        (root instanceof Element &&
          (root.hasAttribute("hidden") ||
            root.getAttribute("aria-hidden") === "true")) ||
        Number(rootStyle.opacity || "1") === 0)
    )
      return "";
    const assigned =
      root instanceof HTMLSlotElement
        ? root.assignedNodes({ flatten: true })
        : [];
    for (const node of assigned.length ? assigned : root.childNodes) {
      if (node instanceof Text) {
        if (
          !rootStyle ||
          !["hidden", "collapse"].includes(rootStyle.visibility)
        )
          parts.push(node.textContent ?? "");
        continue;
      }
      if (
        !(node instanceof HTMLElement) ||
        ["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT"].includes(node.tagName)
      )
        continue;
      const style = computedStyle(node);
      if (style.display !== "contents" && !isElementVisible(node)) continue;
      if (hiddenPickerAnnouncement(node)) continue;
      if (skipLargeListboxes && isLargeOpenListbox(node)) continue;
      const block = !["inline", "inline-block", "contents"].includes(
        style.display,
      );
      if (block) parts.push("\n");
      parts.push(
        renderedText(
          node.shadowRoot ?? node,
          skipLargeListboxes,
          node.shadowRoot ? null : style,
        ),
      );
      if (block) parts.push("\n");
    }
    return parts.join(" ");
  };
  // When the page's send was last pressed while sends were let through.
  const sendPressed = (): {
    sendPressedAt?: string;
    sendConfirmationBefore?: string[];
    sendOrigin?: string;
  } => {
    const send = (
      window as unknown as Record<
        string,
        | {
            sendPressedAt?: number;
            sendConfirmationBefore?: string[];
            sendOrigin?: string;
          }
        | undefined
      >
    )["__nestorPrepareOnlyMutationGuardV1"];
    return typeof send?.sendPressedAt === "number"
      ? {
          sendPressedAt: new Date(send.sendPressedAt).toISOString(),
          ...(send.sendConfirmationBefore
            ? { sendConfirmationBefore: send.sendConfirmationBefore }
            : {}),
          ...(send.sendOrigin ? { sendOrigin: send.sendOrigin } : {}),
        }
      : {};
  };
  const safe = <T>(read: () => T, fallback: T): T => {
    try {
      return read();
    } catch {
      return fallback;
    }
  };
  // The same reading as `readApplyPlacements`; this function is serialized
  // on its own and cannot call it.
  const nearbyBoxTextCache = new Map<Element, string>();
  const hasFieldsCache = new Map<Element | ShadowRoot, boolean>();
  const hasFields = (root: Element | ShadowRoot): boolean => {
    const cached = hasFieldsCache.get(root);
    if (cached !== undefined) return cached;
    const found =
      Boolean(
        root.querySelector(
          "input:not([type='hidden']):not([type='button']):not([type='submit']), select, textarea",
        ),
      ) ||
      Array.from(root.querySelectorAll("*")).some(
        (node) => node.shadowRoot && hasFields(node.shadowRoot),
      );
    hasFieldsCache.set(root, found);
    return found;
  };
  const documentForms = Array.from(document.forms);
  const placement = (element: Element): RawApplyPlacement => {
    const words = (node: Element | null | undefined): string =>
      (node?.textContent ?? "").replace(/\s+/gu, " ").trim();
    const legends: string[] = [];
    for (
      let set = element.closest("fieldset");
      set;
      set = set.parentElement?.closest("fieldset") ?? null
    ) {
      const legend = words(set.querySelector(":scope > legend"));
      if (legend && !legends.includes(legend)) legends.unshift(legend);
    }
    let section = legends.join(" — ");
    let sectionBox: Element | null = section
      ? element.closest("fieldset")
      : null;
    if (!section) {
      const part = element.closest(
        "dialog, [role='dialog'], [role='alertdialog'], [role='region'], [role='group'], section, aside, form",
      );
      section = part
        ? part.getAttribute("aria-label")?.trim() ||
          words(
            document.getElementById(
              part.getAttribute("aria-labelledby")?.split(/\s+/u)[0] ?? "",
            ),
          ) ||
          words(part.querySelector("h1, h2, h3, h4, legend"))
        : "";
      if (section) sectionBox = part;
    }
    // The words beside it: the nearest box whose own text, without its
    // buttons and fields, says something short. Several buttons with one
    // label in one section (Workday's "Add" per history block) are told
    // apart by these words even when the section has a name.
    let nearby = "";
    let nearbyBox: Element | null = null;
    for (
      let box = element.parentElement, depth = 0;
      box && box !== document.body && depth < 5;
      box = box.parentElement, depth += 1
    ) {
      // Beyond a named section, look only as far as small boxes reach.
      if (section && box.getElementsByTagName("*").length > 400) break;
      let text = nearbyBoxTextCache.get(box);
      if (text === undefined) {
        const clone = box.cloneNode(true) as Element;
        clone
          .querySelectorAll(
            "button, a, input, select, textarea, svg, [role='button']",
          )
          .forEach((node) => node.remove());
        text = words(clone);
        nearbyBoxTextCache.set(box, text);
      }
      if (text.length > 300) break;
      if (text) {
        nearby = text;
        nearbyBox = box;
        break;
      }
    }
    if (!section && nearby) {
      section = nearby;
      sectionBox = nearbyBox;
    }
    const parent = (node: Element): Element | null =>
      node.parentElement ??
      (node.getRootNode() instanceof ShadowRoot
        ? (node.getRootNode() as ShadowRoot).host
        : null);
    let inForm = Boolean(
      element.closest("form, fieldset, [role='form'], [role='group']"),
    );
    for (
      let box = parent(element), depth = 0;
      !inForm && box && box !== document.body && depth < 12;
      box = parent(box), depth += 1
    )
      inForm = Boolean(
        box.matches("form, fieldset, [role='form'], [role='group']") ||
        hasFields(box),
      );
    // A toggle button answers the question around it; whether that question
    // is required is said by its label (a "required" class, as Ashby's
    // title has, aria-required, or a trailing *).
    const sectionRequired =
      element.hasAttribute("aria-pressed") && sectionBox
        ? /\*\s*$/u.test(section) ||
          Boolean(
            sectionBox.querySelector(
              "[aria-required='true'], label[class*='required' i], [class*='question-title'][class*='required' i]",
            ),
          )
        : false;
    return {
      section: section,
      ...(nearby && nearby !== section ? { nearby } : {}),
      inForm,
      ...(sectionRequired ? { sectionRequired } : {}),
    };
  };
  const completedVerificationCodes = new Set<string>();
  const controls = ((elements: Element[]): RawApplyControl[] => {
    const isListboxPlaceholder = (text: string) =>
      /^[-–—\s.…]*(?:(?:please\s+)?(?:select|choose|pick)(?:\s+(?:one|an? (?:option|answer|value|item)))?)?[-–—\s.…]*$/iu.test(
        text,
      );
    const stripPickerPlaceholder = (text: string): string => {
      const suffix = /\s+[—–-]\s*([^—–]+)$/u.exec(text);
      return suffix && isListboxPlaceholder(suffix[1]!)
        ? text.slice(0, suffix.index).trimEnd()
        : text;
    };
    const cleanLabel = (text: string) =>
      text
        .trim()
        .replace(/^Question Body(?:[ \t]*\r?\n\s*|(?=[A-Z]))/u, "")
        .replace(/\s+/gu, " ")
        .trim();
    const labelNoise =
      "[hidden], [aria-hidden='true'], [role='status'], [aria-live]";
    const cloneLabel = (
      element: Element,
      omit?: (child: Element) => boolean,
    ): Element => {
      const clone = element.cloneNode(true) as Element;
      const originals = element.querySelectorAll("*");
      const copies = clone.querySelectorAll("*");
      // Avoid Array.prototype.entries() inside page evaluation: Prototype.js 1.7.3
      // overrides Array.prototype.entries to return elements rather than [i, el] pairs.
      for (let index = 0; index < originals.length; index += 1) {
        const child = originals[index]!;
        if (omit?.(child) || child.matches(labelNoise)) copies[index]?.remove();
        else {
          const { display, visibility } = computedStyle(child);
          if (display === "none" || visibility === "hidden")
            copies[index]?.remove();
        }
      }
      return clone;
    };
    const readLabelClone = (clone: Element): string => {
      // A template heading can be a separate node inside the actual label.
      // Remove it only when it stands on its own before the question.
      const raw = clone.textContent ?? "";
      if (raw.trimStart().startsWith("Question Body")) {
        const text = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
        let first = text.nextNode();
        while (first && !first.textContent?.trim()) first = text.nextNode();
        if (
          first?.textContent?.trim() === "Question Body" &&
          raw.trim() !== "Question Body"
        )
          first.textContent = "";
      }
      const textWithBoundaries = (node: Node): string => {
        if (node instanceof Text) return node.data;
        let text = "";
        let previous: ChildNode | undefined;
        for (const child of node.childNodes) {
          const part = textWithBoundaries(child);
          if (!part) continue;
          if (previous instanceof Element && child instanceof Element)
            text += " ";
          text += part;
          previous = child;
        }
        return text;
      };
      return cleanLabel(textWithBoundaries(clone));
    };
    const labelText = (
      element: Element | null,
      omit?: Element,
      allowReferencedContent = false,
    ): string => {
      if (!element || (!allowReferencedContent && element.matches(labelNoise)))
        return "";
      if (element.childElementCount === 0) {
        const raw = element.textContent ?? "";
        return cleanLabel(
          raw.trimStart().startsWith("Question Body") &&
            raw.trim() !== "Question Body"
            ? raw.replace(/^\s*Question Body/u, "")
            : raw,
        );
      }
      const clone = cloneLabel(element, (child) => child === omit);
      clone
        .querySelectorAll(
          `input, textarea, select, svg, script, style, noscript, template, [hidden], [aria-hidden='true'], [role='option'], [role='listbox'], [data-prompt] [role='list'], [data-automation-id*='selectedItem' i], [data-automation-id*='multiSelectSelected' i], ${selectors.listboxTriggers}`,
        )
        .forEach((control) => control.remove());
      return readLabelClone(clone);
    };
    const hintFor = (element: Element, label: string): string => {
      // Help text beside the field, such as "Please provide your GitHub
      // username": what the field's own block says besides its label.
      const described = (element.getAttribute("aria-describedby") ?? "")
        .split(/\s+/u)
        .filter(Boolean)
        .map((id) => labelText(document.getElementById(id), undefined, true))
        .join(" ")
        .trim();
      if (["checkbox", "radio"].includes(choiceKind(element))) return described;
      let block: Element | null = null;
      const opensList = element.matches(selectors.listboxTriggers);
      for (
        let ancestor = element.parentElement, depth = 0;
        ancestor && depth < 4;
        ancestor = ancestor.parentElement, depth += 1
      ) {
        const controls = ancestor.querySelectorAll(
          opensList
            ? selectors.controls
            : "input:not([type='hidden']), textarea, select, [role='combobox'], [role='checkbox'], [role='radio'], [contenteditable='true']",
        );
        const sharesBlock = opensList
          ? [...controls].some(
              (field) => field !== element && isElementVisible(field),
            )
          : controls.length > 1;
        if (sharesBlock) break;
        block = ancestor;
      }
      const hint =
        described ||
        labelText(block).replace(label, "").replace(/\s+/gu, " ").trim();

      return hint;
    };
    const referencedLabels = (element: Element): Element[] => {
      const root = element.getRootNode();
      if (!(root instanceof Document || root instanceof ShadowRoot)) return [];
      return (element.getAttribute("aria-labelledby") ?? "")
        .split(/\s+/u)
        .filter(Boolean)
        .map((id) => root.getElementById(id))
        .filter(
          (label): label is HTMLElement =>
            !!label &&
            (label !== element || !element.matches(selectors.listboxTriggers)),
        );
    };
    const referencedText = (element: Element): string =>
      referencedLabels(element)
        .map((label) => labelText(label))
        .join(" ")
        .trim();
    const directLabel = (element: Element, triggerText?: string): string => {
      const aria = cleanLabel(element.getAttribute("aria-label") ?? "");
      const kind = choiceKind(element);
      if (triggerText === undefined && aria && kind !== "radio") return aria;
      const labelled = element as HTMLInputElement;
      const labels =
        "labels" in labelled && labelled.labels
          ? Array.from(labelled.labels)
          : [];
      const nativeLabel = (visibleOnly: boolean) =>
        labels
          .filter((label) => !visibleOnly || isElementVisible(label))
          .map((label) =>
            labelText(
              label,
              kind === "radio" ? radioShortcut(labelled, label) : undefined,
            ),
          )
          .filter(Boolean)
          .join(" ");
      const text =
        (kind === "radio" && nativeLabel(true)) ||
        (kind === "radio"
          ? referencedLabels(element)
              .map((label) => labelText(label, radioShortcut(element, label)))
              .join(" ")
              .trim()
          : referencedText(element)) ||
        // A custom radio can expose the question through ARIA while its own
        // option lives on the host or in its shadow tree. A clone loses that
        // tree, leaving the checked option with an empty label.
        (triggerText === undefined &&
          kind === "radio" &&
          element.matches("[role='radio']") &&
          (labelText(element, radioShortcut(element, element)) ||
            cleanLabel(element.getAttribute("label") ?? "") ||
            (element.shadowRoot &&
              cleanLabel(renderedText(element.shadowRoot))))) ||
        (triggerText === undefined && aria) ||
        nativeLabel(false);
      if (text) return text;
      const wrapper = element.closest("label");
      const enclosing = labelText(
        wrapper instanceof HTMLLabelElement &&
          (!wrapper.control ||
            wrapper.control === element ||
            (element.matches("[role='checkbox'], [role='radio']") &&
              element.contains(wrapper.control)))
          ? wrapper
          : null,
      );
      if (enclosing) return enclosing;
      const preceding = element.previousElementSibling;
      if (preceding instanceof HTMLLabelElement && !preceding.control) {
        const caption = labelText(preceding);
        if (caption) return caption;
      }
      if (
        element instanceof HTMLInputElement &&
        (["date", "month"].includes(element.type) || datePicker(element))
      ) {
        // A date picker can draw its caption beside the widget, outside
        // the input's immediate wrapper. Stop at other fields in the row.
        for (
          let part: Element = element;
          part.parentElement &&
          !part.parentElement.matches("form, [role='form'], body");
          part = part.parentElement
        ) {
          if (
            fieldsIn(part).some(
              (field) =>
                field !== element && !field.matches("input[type='hidden']"),
            )
          )
            break;
          const caption = precedingQuestion(part, [element]);
          if (caption) return caption;
        }
      }
      // Some buttons name what they currently show ("Select One Required").
      // The question is next to the button, like the label of a native select.
      const ariaChoice = aria.replace(/\s+required$/iu, "").trim();
      const currentSuffix = triggerText ? ` ${triggerText}` : "";
      if (ariaChoice !== triggerText && !isListboxPlaceholder(ariaChoice))
        return currentSuffix && ariaChoice.endsWith(currentSuffix)
          ? ariaChoice.slice(0, -currentSuffix.length)
          : aria;
      if (element.matches("[role='radio'], [role='checkbox']")) {
        const ownText = labelText(element);
        if (ownText) return ownText;
      }
      if (kind === "checkbox" || kind === "radio")
        return cleanLabel(element.getAttribute("title") ?? "");
      for (
        let ancestor = element.parentElement, depth = 0;
        ancestor && depth < 5 && !ancestor.matches("form, [role='form'], body");
        ancestor = ancestor.parentElement, depth += 1
      ) {
        // Some pickers draw a button beside a concealed backing field.
        const ownsField = (field: HTMLElement) =>
          field === element ||
          element.contains(field) ||
          (triggerText !== undefined &&
            ancestor.contains(field) &&
            !isElementVisible(field));
        if (
          fieldsIn(ancestor).some((field) => !ownsField(field as HTMLElement))
        )
          break;
        // A label can sit in this box and still name a control outside it.
        const clone = cloneLabel(
          ancestor,
          (child) =>
            child instanceof HTMLLabelElement &&
            !!child.control &&
            !ownsField(child.control),
        );
        clone
          .querySelectorAll(
            `input, textarea, select, button, svg, [hidden], [aria-hidden='true'], [role='option'], [role='listbox'], [role='grid'], [role='dialog'], [class*='popper' i], [class*='calendar' i], [class*='datepicker__' i], ${selectors.listboxTriggers}`,
          )
          .forEach((candidate) => candidate.remove());
        const nearby = readLabelClone(clone);
        if (nearby.length > 0 && nearby.length <= 500) return nearby;
      }
      const placeholder = element.getAttribute("placeholder");
      const emptyOption =
        element instanceof HTMLSelectElement ? element.options[0] : undefined;
      return cleanLabel(
        element.getAttribute("title") ||
          placeholder ||
          (emptyOption?.value === "" ? emptyOption.label : ""),
      );
    };
    const groupLabel = (element: Element): string => {
      const legends: string[] = [];
      let fieldset = element.closest("fieldset");
      while (fieldset) {
        const legend = labelText(fieldset.querySelector(":scope > legend"));
        if (legend && !legends.includes(legend)) legends.unshift(legend);
        fieldset = fieldset.parentElement?.closest("fieldset") ?? null;
      }
      if (legends.length > 0) return legends.join(" — ");
      const group = element.closest("[role='group'], [role='radiogroup']");
      return group
        ? group.getAttribute("aria-label")?.trim() || referencedText(group)
        : "";
    };
    const sectionAction =
      "a[href], button, input, select, textarea, [role='button'], [role='link'], [role='status'], [role='alert'], [aria-live], [aria-busy='true']";
    const plainSectionTitle = (element: Element) =>
      !element.matches(sectionAction) && !element.querySelector(sectionAction);
    const sectionNameCache = new Map<Element, string>();
    const sectionNameOf = (parent: Element): string => {
      let cached = sectionNameCache.get(parent);
      if (cached !== undefined) return cached;
      cached = parent.matches("fieldset")
        ? labelText(parent.querySelector(":scope > legend"))
        : parent.matches(
              "section, form, [role='group'], [role='radiogroup'], [role='region']",
            )
          ? parent.getAttribute("aria-label")?.trim() ||
            referencedLabels(parent)
              .filter(plainSectionTitle)
              .map((label) => labelText(label))
              .join(" ")
              .trim() ||
            labelText(
              Array.from(
                parent.querySelectorAll(
                  ":scope > h1, :scope > h2, :scope > h3",
                ),
              ).find(
                (heading) =>
                  isElementVisible(heading) && plainSectionTitle(heading),
              ) ?? null,
            )
          : "";
      sectionNameCache.set(parent, cached);
      return cached;
    };
    const sectionPath = (element: Element): string[] => {
      const names: string[] = [];
      for (
        let parent = element.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        // Structural landmarks are page facts, including unnamed ones.
        // Consumers can distinguish footer/navigation/search controls from
        // the fields in the main document without guessing from their labels.
        const landmark = chromeLandmark(parent)
          ? parent.getAttribute("role") || parent.tagName.toLowerCase()
          : null;
        if (landmark && !names.includes(landmark)) names.unshift(landmark);
        const name = sectionNameOf(parent);
        if (name && !names.includes(name)) names.unshift(name);
      }
      return names;
    };
    const customOptions = (element: HTMLElement): string[] => {
      if (element.getAttribute("aria-expanded") === "false") return [];
      // Only a list this control says is its own. Reaching into the
      // nearest listbox in the DOM is how a phone number field ended up
      // carrying the 200 countries belonging to the picker beside it,
      // and then refusing the number as "not one of the choices".
      const owned =
        element.getAttribute("aria-controls") ??
        element.getAttribute("aria-owns");
      const listbox = owned ? document.getElementById(owned) : null;
      if (!listbox) return [];
      return Array.from(listbox.querySelectorAll("[role='option']"))
        .map((option) => option.textContent?.trim() ?? "")
        .filter(Boolean);
    };

    // Avoid Array.from(Set) inside page evaluation: Prototype.js 1.7.3 sets
    // Array.from = $A, which reads .length and returns [] for ES6 Sets.
    const roots = [
      ...new Set(elements.map((element) => element.getRootNode())),
    ];
    const formsByRoot = new Map<Node, Element[]>();
    const groupsByRoot = new Map<Node, Element[]>();
    // A rich-text editor or ARIA control belongs to the surrounding form.
    // Keep scope and numeric ownership consistent when taking the send
    // snapshot. Native controls can explicitly belong to a different form.
    const formFor = (element: Element) =>
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLSelectElement ||
      element instanceof HTMLButtonElement
        ? element.form
        : element.closest("form");
    const scopeKeyFor = (element: Element): string => {
      const root = element.getRootNode();
      const rootIndex = roots.indexOf(root);
      const form = formFor(element);
      let forms = formsByRoot.get(root);
      if (!forms) {
        forms =
          root instanceof Document || root instanceof ShadowRoot
            ? Array.from(root.querySelectorAll("form"))
            : [];
        formsByRoot.set(root, forms);
      }
      return `${selectors.controlRefPrefix ?? ""}r${rootIndex}${form ? `form${forms.indexOf(form)}` : "root"}`;
    };
    const rowScopeKeyFor = (element: Element): string | undefined => {
      const root = element.getRootNode();
      const row = element.closest("fieldset, [role='group'], section");
      if (!row || !(root instanceof Document || root instanceof ShadowRoot))
        return undefined;
      let groups = groupsByRoot.get(root);
      if (!groups) {
        groups = Array.from(
          root.querySelectorAll("fieldset, [role='group'], section"),
        );
        groupsByRoot.set(root, groups);
      }
      return `${scopeKeyFor(element)}:group:${groups.indexOf(row)}`;
    };
    const choiceKind = (element: Element): string =>
      element.getAttribute("role") ||
      (element instanceof HTMLInputElement ? element.type : "");
    const semanticGroup = "fieldset, [role='group'], [role='radiogroup']";
    const nativeName = (element: Element): string =>
      element instanceof HTMLInputElement ? element.name : "";
    const ownedChoices = new Map<
      Element,
      {
        label: string;
        key: string;
        peers: Element[];
      }
    >();
    const fieldsByBox = new Map<Element, Element[]>();
    const indexes = new Map(elements.map((element, index) => [element, index]));
    const namedRadios = new Map<string, HTMLInputElement[]>();
    const fieldsIn = (box: Element) => {
      let fields = fieldsByBox.get(box);
      if (!fields) {
        fields = Array.from(box.querySelectorAll(selectors.controls));
        fieldsByBox.set(box, fields);
      }
      return fields;
    };
    for (const element of elements) {
      if (
        !(element instanceof HTMLInputElement) ||
        element.type !== "radio" ||
        !element.name
      )
        continue;
      const key = `${scopeKeyFor(element)}:name:${element.name}`;
      const group = namedRadios.get(key) ?? [];
      group.push(element);
      namedRadios.set(key, group);
    }
    const leadingBadge = (label: Element) => {
      let wrapper = label;
      for (;;) {
        const [first, ...captions] = Array.from(wrapper.children).filter(
          (child) => !child.matches("input, svg, [hidden]"),
        );
        if (!first) return undefined;
        const text = Array.from(wrapper.childNodes).filter(
          (node) => node instanceof Text && node.textContent?.trim(),
        );
        if (
          text.some(
            (node) =>
              node.compareDocumentPosition(first) &
              Node.DOCUMENT_POSITION_FOLLOWING,
          )
        )
          return undefined;
        if (!captions.length && !text.length && first.matches("div, span")) {
          wrapper = first;
          continue;
        }
        return (captions.some((caption) => caption.textContent?.trim()) ||
          text.length) &&
          first.matches("span, div, kbd, b, strong, small")
          ? first
          : undefined;
      }
    };
    const optionLabels = (radio: Element) => [
      ...referencedLabels(radio),
      ...(radio instanceof HTMLInputElement
        ? Array.from(radio.labels ?? [])
        : [radio]),
    ];
    const radioShortcut = (radio: Element, label: Element) => {
      const badge = leadingBadge(label);
      const key = badge?.textContent?.trim();
      if (!badge || !key) return undefined;
      if (
        badge.matches("kbd") ||
        (
          radio.getAttribute("aria-keyshortcuts") ??
          label.getAttribute("aria-keyshortcuts")
        )
          ?.split(/\s+/u)
          .includes(key)
      )
        return badge;
      // Unmarked shortcut badges are also identifiable by their sequence
      // across every option, including controls with semantic native values.
      const peers =
        ownedChoiceGroup(radio)?.peers ??
        namedRadios.get(`${scopeKeyFor(radio)}:name:${nativeName(radio)}`);
      const numeric = /^[1-9]$/u.test(key);
      if (
        peers &&
        peers.includes(radio) &&
        peers.length > 1 &&
        peers.length <= (numeric ? 9 : 26) &&
        peers.every((peer, index) => {
          const shortcut = numeric
            ? String(index + 1)
            : String.fromCharCode(97 + index);
          return optionLabels(peer).some(
            (peerLabel) =>
              leadingBadge(peerLabel)?.textContent?.trim() === shortcut,
          );
        }) &&
        key ===
          (numeric
            ? String(peers.indexOf(radio) + 1)
            : String.fromCharCode(97 + peers.indexOf(radio)))
      )
        return badge;
      return undefined;
    };
    const precedingQuestionNode = (branch: Element, peers: Element[]) => {
      const background = inheritedVisibility(branch).ariaHidden;
      for (
        let node = branch.previousSibling;
        node;
        node = node.previousSibling
      ) {
        if (node instanceof Text) {
          const text = node.data.replace(/\s+/gu, " ").trim();
          if (text && text !== "*") return node;
        }
        if (!(node instanceof HTMLElement)) continue;
        // An option's separate label can precede its input. It still names
        // that option, even when the question is an unbound label above it.
        if (node instanceof HTMLLabelElement && node.control) {
          if (peers.includes(node.control)) continue;
          break;
        }
        if (
          node.matches(`${selectors.controls}, ${selectors.actions}`) ||
          node.querySelector(selectors.controls)
        )
          break;
        if (
          !plainSectionTitle(node) ||
          node.matches(
            "script, style, template, [aria-hidden='true'], [aria-live], [role='alert'], [role='status']",
          )
        )
          continue;
        if (getComputedStyle(node).display !== "contents") {
          const visibility = fieldVisibility(node);
          // A modal can hide the whole form from accessibility while its
          // question and control still belong together in the DOM.
          if (
            visibility.cssHidden ||
            visibility.zeroSize ||
            visibility.ariaHidden !== background
          )
            continue;
        }
        const text = node.innerText.replace(/\s+/gu, " ").trim();
        if (text && text !== "*") return node;
      }
      return null;
    };
    const precedingQuestion = (branch: Element, peers: Element[]) => {
      const node = precedingQuestionNode(branch, peers);
      return (
        node instanceof HTMLElement ? node.innerText : (node?.textContent ?? "")
      )
        .replace(/\s+/gu, " ")
        .trim();
    };
    const rowQuestion = (element: Element): string => {
      // Some forms put a shared title in an ordinary wrapper above several
      // individually named fields. Keep the smallest row's title and stop
      // when the wrapper starts including other fields.
      let rowFields: Element[] | undefined;
      for (
        let box = element.parentElement;
        box &&
        !box.matches(
          "form, [role='form'], fieldset, [role='group'], [role='radiogroup'], dialog, [role='dialog'], body",
        );
        box = box.parentElement
      ) {
        const fields = fieldsIn(box);
        if (fields.length < 2) continue;
        if (rowFields && fields.length !== rowFields.length) break;
        rowFields = fields;
        const first = Array.from(box.children).find((child) =>
          child.contains(fields[0]!),
        );
        if (!first) continue;
        const titleNode = precedingQuestionNode(first, fields);
        const title =
          titleNode instanceof HTMLElement
            ? titleNode.innerText.replace(/\s+/gu, " ").trim()
            : (titleNode?.textContent ?? "").replace(/\s+/gu, " ").trim();
        const startsWithOneField =
          first === fields[0] || fieldsIn(first).length === 1;
        // A caption for the first field does not name all its neighbors.
        if (startsWithOneField && cleanLabel(title) === directLabel(fields[0]!))
          continue;
        if (title) return title;
      }
      return "";
    };
    const codeBoxCandidate = (element: Element): element is HTMLInputElement =>
      element instanceof HTMLInputElement &&
      ["text", "tel", "number", "password"].includes(element.type) &&
      (element.maxLength === 1 ||
        /\b(?:character|digit)\s+\d+\s+of\s+\d+\b/iu.test(
          element.getAttribute("aria-label") ?? referencedText(element),
        ) ||
        ["numeric", "decimal"].includes(element.inputMode));
    const verificationPrompt =
      /\b(?:otp|(?:verification|authentication|security|email|emailed|one[ -]?time)[ -]+(?:code|password)|\d+[ -]character code|enter (?:the|your) code)\b/iu;
    const verificationBoxes = new Set<Element>();
    for (const element of elements.filter(codeBoxCandidate)) {
      if (verificationBoxes.has(element)) continue;
      for (
        let group = element.parentElement;
        group && group !== document.body;
        group = group.parentElement
      ) {
        const peers = fieldsIn(group).filter(
          (field) => !field.matches("input[type='hidden']"),
        );
        if (peers.length < 2) continue;
        if (
          !peers.every(codeBoxCandidate) ||
          Array.from(group.children).some((child) => {
            const count = peers.filter((peer) => child.contains(peer)).length;
            return count > 1 && count < peers.length;
          })
        )
          break;
        // Read the wrapper's own instructions without borrowing a different
        // input group's heading from inside a larger form.
        const wrapperPrompt = cloneLabel(group, (child) =>
          peers.some((peer) => child.contains(peer)),
        );
        const prompt = [
          group.getAttribute("aria-label"),
          referencedText(group),
          precedingQuestion(group, peers),
          readLabelClone(wrapperPrompt),
          ...peers.map(referencedText),
        ].join(" ");
        if (
          verificationPrompt.test(prompt) ||
          peers.some((peer) =>
            peer.autocomplete.split(/\s+/u).includes("one-time-code"),
          )
        ) {
          peers.forEach((peer) => verificationBoxes.add(peer));
          const characters = peers.map((peer) => peer.value);
          if (characters.every((character) => character.length === 1))
            completedVerificationCodes.add(characters.join(""));
          break;
        }
      }
    }
    const ownedChoiceGroup = (element: Element) => {
      const known = ownedChoices.get(element);
      if (known) return known;
      const kind = choiceKind(element);
      if (kind !== "radio" && kind !== "checkbox") return;
      const scope = scopeKeyFor(element);
      const name = nativeName(element);
      const nearestGroup = element.closest(semanticGroup);
      const semanticRadioGroup = nearestGroup?.matches("[role='radiogroup']");
      const radioKey =
        kind === "radio" && name && !semanticRadioGroup
          ? `${scope}:name:${name}`
          : "";
      const radioCount = namedRadios.get(radioKey)?.length ?? 0;
      const boundary = element.closest(
        "form, [role='form'], dialog, [role='dialog']",
      );
      let choiceList:
        | { box: Element; peers: Element[]; key: string; semantic: boolean }
        | undefined;
      for (
        let box = element.parentElement;
        box && box !== boundary?.parentElement && !box.matches("html, body");
        box = box.parentElement
      ) {
        const peers = fieldsIn(box);
        if (peers.length < Math.max(2, radioCount)) continue;
        if (
          peers.some(
            (peer) =>
              choiceKind(peer) !== kind ||
              scopeKeyFor(peer) !== scope ||
              peer.closest(semanticGroup) !== nearestGroup ||
              (kind === "radio" &&
                !semanticRadioGroup &&
                nativeName(peer) !== name),
          )
        )
          break;

        const first = peers[0]!;
        const branch = Array.from(box.children).find((child) =>
          child.contains(first),
        );
        if (!branch) continue;
        const semantic = box.matches(semanticGroup);
        const explicit =
          (semantic &&
            (referencedText(box) ||
              box.getAttribute("aria-label")?.trim() ||
              labelText(box.querySelector(":scope > legend")))) ||
          "";
        // Distinct checkbox names can belong to the same choice list. A
        // shared wrapper or semantic group establishes that relationship.
        const sharedName =
          name && peers.every((peer) => nativeName(peer) === name);
        const isChoiceList =
          semantic ||
          kind === "radio" ||
          sharedName ||
          peers.every((peer) => branch.contains(peer));
        const label =
          explicit || (isChoiceList ? precedingQuestion(branch, peers) : "");
        const key = radioKey || `${scope}:choice:${indexes.get(first)}`;
        if (!label) {
          choiceList = { box, peers, key, semantic };
          continue;
        }
        const group = { label, key, peers };
        for (const peer of peers) ownedChoices.set(peer, group);
        return group;
      }
      if (choiceList) {
        const { box, peers, key, semantic } = choiceList;
        const label = box === boundary ? "" : precedingQuestion(box, peers);
        if (!label && !semantic) return;
        const group = { label, key, peers };
        for (const peer of peers) ownedChoices.set(peer, group);
        return group;
      }
    };
    const phoneCallingCodeFor = (element: Element): string | undefined => {
      if (!(element instanceof HTMLInputElement) || element.type !== "tel")
        return undefined;
      const box = element.parentElement;
      if (
        !box ||
        box.querySelectorAll(
          "input:not([type='hidden']),textarea,select,[role='combobox']",
        ).length !== 1
      )
        return undefined;
      const buttons = Array.from(
        box.querySelectorAll(
          "button[aria-haspopup='dialog'][aria-expanded='false'][aria-controls]",
        ),
      );
      if (buttons.length !== 1) return undefined;
      const button = buttons[0];
      if (
        !(button instanceof HTMLButtonElement) ||
        button.disabled ||
        button.getAttribute("aria-disabled") === "true" ||
        button.getAttribute("aria-invalid") === "true" ||
        button.form !== element.form ||
        !button.checkVisibility({
          checkOpacity: true,
          checkVisibilityCSS: true,
        }) ||
        button.closest('[aria-hidden="true"]')
      )
        return undefined;
      const root = element.getRootNode();
      const owned = button.getAttribute("aria-controls");
      const dialog =
        (root instanceof Document || root instanceof ShadowRoot) && owned
          ? root.getElementById(owned)
          : null;
      if (
        !dialog ||
        !box.contains(dialog) ||
        dialog.getAttribute("role") !== "dialog" ||
        !dialog.querySelector("[role='listbox']") ||
        dialog.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      )
        return undefined;
      const shown = [...button.innerText.matchAll(/\+[1-9]\d{0,2}(?!\d)/gu)];
      const named = [
        ...(button.getAttribute("aria-label") ?? "").matchAll(
          /\+[1-9]\d{0,2}(?!\d)/gu,
        ),
      ];
      return shown.length === 1 &&
        named.length === 1 &&
        shown[0]?.[0] === named[0]?.[0]
        ? shown[0]?.[0]
        : undefined;
    };
    const nativePhoneCountryFor = (element: Element) => {
      if (!(element instanceof HTMLInputElement) || element.type !== "tel")
        return undefined;
      for (
        let box = element.parentElement, depth = 0;
        box && depth < 3 && !box.matches("form, body");
        box = box.parentElement, depth += 1
      ) {
        const controls = fieldsIn(box);
        const select = controls.find(
          (control): control is HTMLSelectElement =>
            control instanceof HTMLSelectElement,
        );
        if (!select) {
          if (controls.some((control) => control !== element)) break;
          continue;
        }
        const picker = select.closest(selectors.listboxTriggers);
        if (
          select.form !== element.form ||
          controls.some(
            (control) =>
              control !== element && control !== select && control !== picker,
          )
        )
          break;
        const selected = select.selectedOptions[0];
        const selectedText = selected
          ? selected.label.trim() || selected.text.trim()
          : "";
        if (
          selected &&
          (select.autocomplete === "tel-country-code" ||
            /(?:^|[\s(])\+[1-9]\d{0,2}(?!\d)/u.test(selectedText) ||
            /(?:calling|dial(?:ing|ling)?|country) code/iu.test(
              directLabel(select),
            ))
        ) {
          return { label: selectedText, value: select.value };
        }
        break;
      }
      return undefined;
    };

    // What a file input's own field shows about its upload: the site's
    // message for it, the chip with the chosen name, or the browser's
    // own widget. Help text further away is never read as a failure.
    const readUpload = (input: HTMLInputElement): RawApplyUpload => {
      const rendered = (node: Element | null): node is HTMLElement =>
        node instanceof HTMLElement && isElementVisible(node);
      const uploadDescription = (attribute: string) => {
        const root = input.getRootNode();
        if (!(root instanceof Document || root instanceof ShadowRoot))
          return "";
        return (input.getAttribute(attribute) ?? "")
          .split(/\s+/u)
          .filter(Boolean)
          .map((id) => root.getElementById(id))
          .filter(rendered)
          .map((node) => node.innerText.trim())
          .filter(Boolean)
          .join("\n");
      };
      const error =
        uploadDescription("aria-errormessage") ||
        (input.validity.customError ? input.validationMessage : "");
      const described = [uploadDescription("aria-describedby"), error]
        .filter(Boolean)
        .join("\n");
      const parentOf = (node: Element): Element | null =>
        node.parentElement ??
        (node.getRootNode() instanceof ShadowRoot
          ? (node.getRootNode() as ShadowRoot).host
          : null);
      const hasOtherVisibleField = (root: Element): boolean => {
        const stack: Array<Element | ShadowRoot> = [root];
        if (root.shadowRoot) stack.push(root.shadowRoot);
        const seen = new WeakSet<Node>();
        while (stack.length > 0) {
          const current = stack.pop()!;
          if (seen.has(current)) continue;
          seen.add(current);
          for (const field of Array.from(
            current.querySelectorAll("input, textarea, select"),
          )) {
            if (
              field !== input &&
              !(field instanceof HTMLInputElement && field.type === "hidden")
            ) {
              return true;
            }
          }
          for (const child of Array.from(current.querySelectorAll("*"))) {
            if (child.shadowRoot) stack.push(child.shadowRoot);
          }
        }
        return false;
      };
      let box: Element | null = null;
      for (
        let node = parentOf(input), depth = 0;
        node && depth < 8;
        node = parentOf(node), depth += 1
      ) {
        if (node.matches("form, body, main")) break;
        if (hasOtherVisibleField(node)) break;
        box = node;
      }
      const style = window.getComputedStyle(input);
      const rect = input.getBoundingClientRect();
      const inputFiles: Array<{ name: string; size: number }> = [];
      if (input.files) {
        for (let index = 0; index < input.files.length; index += 1) {
          const file = input.files[index];
          if (file) inputFiles.push({ name: file.name, size: file.size });
        }
      }
      const firstFile = inputFiles[0];
      return {
        described,
        ...(error ? { error } : {}),
        ariaInvalid: input.getAttribute("aria-invalid") === "true",
        nearby: (box
          ? [
              renderedText(box),
              box.shadowRoot ? renderedText(box.shadowRoot) : "",
            ]
              .filter(Boolean)
              .join("\n")
          : ""
        )
          .replace(/[ \t]+/gu, " ")
          .replace(/\s*\n\s*/gu, "\n")
          .trim(),
        shown:
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity) > 0.1 &&
          rect.width >= 40 &&
          rect.height >= 10,
        inputFiles,
        ...(firstFile
          ? { fileName: firstFile.name, fileSize: firstFile.size }
          : {}),
        // HTML form submission sends a named file input's file.
        ...(input.name &&
        input.form?.getAttribute("method")?.toLowerCase() === "post" &&
        input.form.enctype === "multipart/form-data"
          ? {
              formSubmits: true,
              formAction: new URL(
                input.form.getAttribute("action") || window.location.href,
                document.baseURI,
              ).href,
            }
          : {}),
      };
    };
    const requiredMarkCache = new Map<Element, boolean>();
    const generatedRequiredMark = (element: Element): boolean => {
      let cached = requiredMarkCache.get(element);
      if (cached !== undefined) return cached;
      cached = ["::before", "::after"].some((pseudo) =>
        getComputedStyle(element, pseudo)
          .content.trim()
          .replace(/^["']|["']$/gu, "")
          .includes("*"),
      );
      requiredMarkCache.set(element, cached);
      return cached;
    };
    const isRequiredAsterisk = (element: Element | null) =>
      !!element &&
      element.textContent?.trim() === "*" &&
      element.getClientRects().length > 0 &&
      element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const requiredTitle = (title: Element) =>
      title.getAttribute("aria-required") === "true" ||
      title.matches("[class*='required' i]") ||
      generatedRequiredMark(title) ||
      /\*\s*$/u.test(title.textContent ?? "") ||
      Array.from(title.children).some(isRequiredAsterisk) ||
      isRequiredAsterisk(title.nextElementSibling) ||
      isRequiredAsterisk(title.previousElementSibling);
    // Inspect the question's own wrappers, without inheriting a marker
    // from a neighboring field or another choice group.
    const titledRequired = (
      element: Element,
      choicePeers?: Element[],
    ): boolean => {
      const group = element.closest(semanticGroup);
      if (group?.getAttribute("aria-required") === "true") return true;
      const titles = [
        ...referencedLabels(element),
        ...(element instanceof HTMLInputElement ||
        element instanceof HTMLSelectElement ||
        element instanceof HTMLTextAreaElement
          ? Array.from(element.labels ?? [])
          : []),
      ];
      if (titles.some(requiredTitle)) return true;
      const peers = choicePeers ?? [element];
      const opensList =
        element.matches(selectors.listboxTriggers) ||
        element.matches("[role='combobox']");
      for (
        let box = element.parentElement, depth = 0;
        box && !box.matches("body, html, form, [role='form']") && depth < 5;
        box = box.parentElement, depth += 1
      ) {
        const otherField = fieldsIn(box).some(
          (field) =>
            !peers.includes(field) &&
            !field.matches("input[type='hidden']") &&
            !(opensList && !isElementVisible(field)),
        );
        if (otherField) break;
        if (
          box.getAttribute("aria-required") === "true" ||
          generatedRequiredMark(box) ||
          (box.matches("label") && requiredTitle(box))
        )
          return true;
        const first = Array.from(box.children).find((child) =>
          child.contains(peers[0]!),
        );
        const title = first ? precedingQuestionNode(first, peers) : null;
        if (title instanceof Element && requiredTitle(title)) return true;
        const labels = Array.from(
          box.querySelectorAll(
            ":scope > :is(label, legend, h1, h2, h3, h4, h5, h6, [role='heading'], [class*='question-title' i])",
          ),
        ).filter(
          (label) =>
            !(label instanceof HTMLLabelElement) ||
            !label.control ||
            label.control === element ||
            (opensList &&
              box.contains(label.control) &&
              !isElementVisible(label.control)),
        );
        if (
          labels.some(requiredTitle) ||
          Array.from(box.children).some(isRequiredAsterisk) ||
          referencedLabels(box).some(requiredTitle)
        )
          return true;
      }
      return false;
    };
    // What a rich-text editor holds, one line per paragraph or line break,
    // so the model reads the paragraphs it wrote.
    const editorText = (root: Element): string => {
      let text = "";
      const walk = (node: Node): void => {
        for (const child of Array.from(node.childNodes)) {
          if (child.nodeType === 3) {
            const data = (child as Text).data;
            // Source indentation between blocks is not text.
            if (!/^\s*\n\s*$/u.test(data))
              text += data.replace(/[\t\n\r]+/gu, " ");
          } else if (child.nodeName === "BR") {
            text += "\n";
          } else if (child.nodeType === 1) {
            const display = getComputedStyle(child as Element).display;
            if (display === "none") continue;
            const block = !display.startsWith("inline");
            if (block && text && !text.endsWith("\n")) text += "\n";
            walk(child);
            if (block && text && !text.endsWith("\n")) text += "\n";
          }
        }
      };
      walk(root);
      return text
        .replace(/\u00a0/gu, " ")
        .replace(/[ \t]+$/gmu, "")
        .trim();
    };
    // The words a person sees in an element: no icons, nothing hidden from
    // assistive technology, no scripts or styles.
    const shownText = (element: HTMLElement): string => {
      const clone = element.cloneNode(true) as HTMLElement;
      for (const hidden of clone.querySelectorAll(
        "svg, [aria-hidden='true'], script, style, noscript, template",
      ))
        hidden.remove();
      return (clone.textContent ?? "").replace(/\s+/gu, " ").trim();
    };
    // A text box that is a calendar's (a date picker): its class or its
    // picker's says date, or it asks for a date. It takes a date, read as
    // one, never words like "Immediately". (An open calendar beside a field
    // is also left out of the field's question, above and below.)
    const datePicker = (element: Element): boolean =>
      element instanceof HTMLInputElement &&
      element.type === "text" &&
      (/(?:^|[\s_-])date(?:picker)?(?:$|[\s_-])|datepicker/iu.test(
        element.className,
      ) ||
        Boolean(
          element.closest("[class*='datepicker' i], [class*='date-picker' i]"),
        ) ||
        /pick (?:a )?date|select (?:a )?date|\b(?:dd|mm)\s*[/.-]\s*(?:dd|mm)\s*[/.-]\s*(?:yy)?yy\b/iu.test(
          element.placeholder,
        ));
    return elements.map((element, index) => {
      const html = element as HTMLElement;
      const input = element instanceof HTMLInputElement ? element : null;
      const verificationCodeBox = verificationBoxes.has(element);
      const phoneCallingCode = phoneCallingCodeFor(element);
      const nativePhoneCountry = nativePhoneCountryFor(element);
      const rowScopeKey = rowScopeKeyFor(element);
      const textarea = element instanceof HTMLTextAreaElement ? element : null;
      // These textareas carry the widget's verification token, not a form answer.
      const challengeResponse =
        textarea &&
        [
          "g-recaptcha-response",
          "h-captcha-response",
          "cf-turnstile-response",
        ].includes(textarea.name);
      const select = element instanceof HTMLSelectElement ? element : null;
      const selectedNativeLabels = select
        ? Array.from(select.selectedOptions)
            .map((option) =>
              (option.label.trim() || option.text.trim())
                .replace(/\s+/gu, " ")
                .trim(),
            )
            .filter(Boolean)
        : [];
      const selectedNativeOption =
        select && !select.multiple && select.selectedOptions.length === 1
          ? select.selectedOptions[0]!
          : null;
      const listboxTrigger = element.matches(selectors.listboxTriggers);
      const button = element instanceof HTMLButtonElement ? element : null;
      const owner = formFor(element);
      const triggerText = listboxTrigger
        ? (input?.value ?? shownText(html))
        : undefined;
      const triggerValue =
        element.getAttribute("aria-valuetext")?.trim() || triggerText || "";
      const selectedTriggerValue = listboxTrigger
        ? isListboxPlaceholder(triggerValue)
          ? ""
          : triggerValue
        : undefined;
      const role = element.getAttribute("role")?.toLowerCase() ?? "";
      const emptyPicker = listboxTrigger
        ? !selectedTriggerValue
        : role === "combobox" &&
          !input?.value &&
          !element.getAttribute("aria-valuetext");
      const labelPart = (text: string) =>
        emptyPicker ? stripPickerPlaceholder(text) : text;
      const choice = ownedChoiceGroup(element);
      const ancestors = sectionPath(element).map(labelPart);
      const rowLabel = ["checkbox", "radio"].includes(choiceKind(element))
        ? ""
        : rowQuestion(element);
      const enclosingLabel = [...new Set([groupLabel(element), rowLabel])]
        .map(labelPart)
        .filter(Boolean)
        .join(" — ");
      const label = challengeResponse
        ? "Site verification response"
        : labelPart(directLabel(element, triggerText)) ||
          (["radio", "checkbox"].includes(choiceKind(element))
            ? labelText(element)
            : "");
      const hint = hintFor(element, label);
      const tagName = select
        ? "select"
        : textarea
          ? "textarea"
          : input
            ? "input"
            : listboxTrigger
              ? element.tagName.toLowerCase()
              : "contenteditable";
      const nativeVisibility = fieldVisibility(element);
      const customToggle = input?.parentElement?.closest(
        "[role='checkbox'], [role='radio']",
      );
      // A label associated by HTML activates its input even when the input
      // is visually concealed. A visible ARIA control around a native
      // input already has its own handle, so keep that mirror hidden.
      const labelVisibility =
        input &&
        ["checkbox", "radio"].includes(input.type) &&
        !painted(nativeVisibility) &&
        !(customToggle && painted(fieldVisibility(customToggle)))
          ? Array.from(input.labels ?? [])
              .filter(
                (label) => getComputedStyle(label).pointerEvents !== "none",
              )
              .map(fieldVisibility)
              .find(painted)
          : undefined;
      const visibility = labelVisibility ?? nativeVisibility;
      const nativeSelectPlaceholder = Boolean(
        select &&
          !select.multiple &&
          selectedNativeOption &&
          (selectedNativeOption.value === "" ||
            selectedNativeOption.disabled ||
            (!painted(visibility) &&
              selectedNativeOption.value.trim().toLowerCase() === "blank")),
      );
      return {
        index,
        ...(selectors.controlRefPrefix
          ? { ref: `${selectors.controlRefPrefix}c${index}` }
          : {}),
        visibility,
        tagName,
        inputType: listboxTrigger
          ? "select"
          : datePicker(element)
            ? "date"
            : (input?.type.toLowerCase() ?? (role || tagName)),
        accept: input?.accept ?? "",
        min: input?.min ?? "",
        max: input?.max ?? "",
        step: input?.step ?? "",
        maxLength: input?.maxLength ?? textarea?.maxLength ?? -1,
        role,
        id: html.id ?? "",
        name:
          input?.name ?? textarea?.name ?? select?.name ?? button?.name ?? "",
        scopeKey: scopeKeyFor(element),
        ...(owner
          ? { formIndex: documentForms.indexOf(owner) }
          : {}),
        ...(phoneCallingCode ? { phoneCallingCode } : {}),
        ...(nativePhoneCountry ? { nativePhoneCountry } : {}),
        label,
        ...(inPageChrome(element) ? { pageChrome: true } : {}),
        hint:
          emptyPicker && isListboxPlaceholder(hint.replace(/^[—–-]\s*/u, ""))
            ? ""
            : labelPart(hint),
        groupLabel:
          choice?.label &&
          !` — ${enclosingLabel} — `.includes(` — ${choice.label} — `)
            ? [enclosingLabel, choice.label].filter(Boolean).join(" — ")
            : enclosingLabel,
        ...(choice ? { choiceGroupKey: choice.key } : {}),
        ...(rowScopeKey ? { rowScopeKey } : {}),
        sectionPath:
          choice?.label && ancestors.at(-1) !== choice.label
            ? [...ancestors, choice.label]
            : ancestors,
        placeholder: input?.placeholder ?? textarea?.placeholder ?? "",
        autocomplete: input?.autocomplete ?? textarea?.autocomplete ?? "",
        required:
          Boolean(input?.required ?? textarea?.required ?? select?.required) ||
          element.getAttribute("aria-required") === "true" ||
          (listboxTrigger && /\*\s*$/u.test(label)) ||
          titledRequired(element, choice?.peers),
        invalid:
          element.getAttribute("aria-invalid") === "true" ||
          Boolean(
            (input ?? textarea ?? select)?.validity &&
            !(input ?? textarea ?? select)?.validity.valid,
          ),
        validationMessage:
          input?.validationMessage ??
          textarea?.validationMessage ??
          select?.validationMessage ??
          "",
        disabled:
          Boolean(input?.disabled ?? textarea?.disabled ?? select?.disabled) ||
          element.matches(":disabled") ||
          element.getAttribute("aria-disabled") === "true",
        readOnly:
          Boolean(input?.readOnly ?? textarea?.readOnly) ||
          element.getAttribute("aria-readonly") === "true",
        secretValuePresent: Boolean(input?.value),
        ...(verificationCodeBox ? { verificationCodeBox: true } : {}),
        // A file input is almost always hidden behind a styled "Attach"
        // button (Lever, Greenhouse, Workday). Attaching works on the
        // hidden input, so it stays in the observation; without it the
        // run saw only the button and could never attach the resume.
        visible:
          !challengeResponse &&
          ((input?.type === "file" && !input.matches(":disabled")) ||
            painted(visibility)),
        value:
          (challengeResponse || verificationCodeBox
            ? ""
            : selectedTriggerValue) ??
          (redactCredentials &&
          (input?.type === "password" ||
            input?.autocomplete === "one-time-code" ||
            /(?:verification|authentication|one.time) code|\botp\b/iu.test(
              `${input?.name ?? ""} ${label}`,
            ))
            ? ""
            : input?.type === "file"
              ? (input.files?.[0]?.name ?? "")
              : input?.value) ??
          textarea?.value ??
          (select ? (nativeSelectPlaceholder ? "" : select.value) : undefined) ??
          // A custom checkbox or radio answers with its state; its text is
          // its option at most, never an icon's fallback.
          // A rich-text editor answers with its lines, breaks kept, so the
          // model sees the paragraphs it wrote.
          (html.isContentEditable && role !== "checkbox" && role !== "radio"
            ? editorText(html)
            : shownText(html)) ??
          "",
        checked:
          input?.checked ?? element.getAttribute("aria-checked") === "true",
        multiple: select?.multiple ?? (input?.type === "file" && input.multiple),
        options: select
          ? Array.from(select.options)
              .filter(
                (option) =>
                  !option.disabled &&
                  !(
                    option.parentElement instanceof HTMLOptGroupElement &&
                    option.parentElement.disabled
                  ) &&
                  !(select.required && option.value === ""),
              )
              .map((option) =>
                (option.label.trim() || option.text.trim())
                  .replace(/\s+/gu, " ")
                  .trim(),
              )
              .filter(Boolean)
          : customOptions(html),
        ...(() => {
          if (verificationCodeBox) return { selectedOptionLabel: "" };
          if (select) {
            return {
              selectedOptionLabel: nativeSelectPlaceholder
                ? ""
                : selectedNativeLabels.join(", "),
              ...(select.multiple ? { selectedItems: selectedNativeLabels } : {}),
            };
          }
          return {
            selectedOptionLabel:
              selectedTriggerValue ??
              element.getAttribute("aria-valuetext")?.trim() ??
              "",
          };
        })(),
        ...(input?.type === "file" ? { upload: readUpload(input) } : {}),
      };
    });
  })(matching(selectors.controls));
  const actions = ((elements: Element[]): RawApplyAction[] =>
    elements.map((element, index) => {
      const html = element as HTMLElement;
      const input = element instanceof HTMLInputElement ? element : null;
      const button = element instanceof HTMLButtonElement ? element : null;
      const actionElement = input ?? button;
      const form = actionElement?.form ?? null;
      return {
        index,
        role: element.getAttribute("role")?.toLowerCase() ?? "",
        ...placement(element),
        ...(element.hasAttribute("aria-pressed")
          ? { pressed: element.getAttribute("aria-pressed") === "true" }
          : {}),
        label:
          element.getAttribute("aria-label")?.trim() ||
          input?.value.trim() ||
          (html.innerText ?? html.textContent ?? "").trim(),
        visible: isElementVisible(element),
        disabled:
          Boolean(input?.disabled ?? button?.disabled) ||
          element.getAttribute("aria-disabled") === "true",
        ...(form
          ? {
              formIndex: documentForms.indexOf(form),
              formAction: (() => {
                const declared = actionElement?.hasAttribute("formaction")
                  ? actionElement.formAction
                  : form.getAttribute("action");
                const fallback =
                  window.location.protocol === "http:" ||
                  window.location.protocol === "https:"
                    ? `${window.location.origin}${window.location.pathname}${window.location.search}`
                    : window.location.href;
                try {
                  return new URL(
                    declared || fallback,
                    document.baseURI,
                  ).toString();
                } catch {
                  return form.action || fallback;
                }
              })(),
              formMethod: (
                (actionElement?.hasAttribute("formmethod")
                  ? actionElement.formMethod
                  : form.getAttribute("method")) || "GET"
              ).toUpperCase(),
              submitsForm:
                button?.type === "submit" ||
                input?.type === "submit" ||
                input?.type === "image",
            }
          : {}),
      };
    }))(matching(selectors.actions));
  const links = safe(
    () =>
      ((elements: Element[]): RawApplyLink[] =>
        elements.map((element, index) => {
          const html = element as HTMLElement;
          const anchor = element instanceof HTMLAnchorElement ? element : null;
          const rect = html.getBoundingClientRect();
          return {
            index,
            label:
              element.getAttribute("aria-label")?.trim() ||
              (html.innerText ?? html.textContent ?? "").trim() ||
              element.getAttribute("title")?.trim() ||
              "",
            // `href` on the element is already resolved against the page for
            // a web address, and left as written for anything else.
            href: anchor?.href || element.getAttribute("href") || "",
            target: anchor?.target.trim() ?? "",
            visible: isElementVisible(element),
            topOffset: Math.round(rect.top + window.scrollY),
          };
        }))(matching(selectors.links)),
    [],
  );
  const validationErrors = safe(
    () =>
      ((elements: Element[]) =>
        elements
          .filter(isElementVisible)
          .map((element) => renderedText(element).replace(/\s+/gu, " ").trim())
          .filter((text) => text.length > 0))(
        matching(selectors.validationErrors),
      ),
    [],
  );
  const headings = safe(
    () =>
      ((elements: Element[]): RawApplyHeading[] =>
        elements.flatMap((element) => {
          if (!isElementVisible(element)) return [];
          const text = renderedText(element).replace(/\s+/gu, " ").trim();
          if (!text) return [];
          const explicit = element.getAttribute("aria-level");
          const fromTag = /^H([1-6])$/u.exec(element.tagName)?.[1];
          return [
            {
              level: Number.parseInt(explicit ?? fromTag ?? "2", 10) || 2,
              text,
            },
          ];
        }))(matching(selectors.headings)),
    [],
  );
  const clickables = safe(
    () =>
      ((elements: Element[]): RawApplyClickable[] =>
        elements.flatMap((element, index) => {
          // A button already has its own ref, with its form's action:
          // neither it nor anything inside it (a label span, an icon),
          // across shadow roots, is a second name to press it under.
          for (
            let node: Element | null = element;
            node;
            node =
              node.parentElement ??
              (node.getRootNode() instanceof ShadowRoot
                ? (node.getRootNode() as ShadowRoot).host
                : null)
          ) {
            if (
              node.matches(`${selectors.actions}, ${selectors.listboxTriggers}`)
            )
              return [];
            if (isLargeOpenListbox(node)) return [];
          }
          // A plain <label for="..."> pointing to an already-visible
          // non-toggle, non-file control only focuses that control, which
          // already has its own cN handle. Keep labels for checkboxes,
          // radios, file inputs, hidden controls, and interactive labels.
          if (
            element instanceof HTMLLabelElement &&
            !element.hasAttribute("onclick") &&
            !element.hasAttribute("role") &&
            !element.hasAttribute("tabindex") &&
            !element.hasAttribute("data-testid") &&
            !element.matches(
              "[data-dropzone], [data-drop], [aria-dropeffect], [ondrop], [class*='dropzone' i], [class*='card'], [class*='tile']",
            )
          ) {
            const control = element.control;
            if (
              control &&
              !(
                control instanceof HTMLInputElement &&
                (control.type === "checkbox" ||
                  control.type === "radio" ||
                  control.type === "file" ||
                  control.type === "hidden")
              ) &&
              control.matches(selectors.controls) &&
              isElementVisible(control)
            ) {
              return [];
            }
          }
          const html = element as HTMLElement;
          const rect = html.getBoundingClientRect();
          const label =
            element.getAttribute("aria-label")?.trim() ||
            (html.innerText ?? html.textContent ?? "").trim() ||
            renderedText(html.shadowRoot ?? html)
              .replace(/\s+/gu, " ")
              .trim() ||
            element.getAttribute("title")?.trim() ||
            "";
          if (!label) return [];
          return [
            {
              index,
              label,
              ...placement(element),
              role: element.getAttribute("role")?.toLowerCase() ?? "",
              tagName: element.tagName.toLowerCase(),
              disabled:
                (element instanceof HTMLButtonElement && element.disabled) ||
                element.getAttribute("aria-disabled") === "true",
              visible: isElementVisible(element),
              topOffset: Math.round(rect.top + window.scrollY),
            },
          ];
        }))(matching(selectors.clickables)),
    [],
  );
  let bodyText = renderedText(document.body ?? document, true);
  for (const code of completedVerificationCodes)
    bodyText = bodyText.replaceAll(code, "[code omitted]");
  return {
    controls,
    actions,
    links,
    validationErrors,
    headings,
    clickables,
    url: window.location.href,
    title: document.title,
    bodyText: bodyText,
    loading: document.readyState !== "complete",
    ...sendPressed(),
  };
}

type MainApplyDocumentBundle = ReturnType<
  typeof collectApplyDocumentSnapshot
> & {
  stepLabel: string | null;
  summaryRows: { label: string; value: string }[];
  customEntries: ReadonlyArray<readonly [number, CustomComboboxState | null]>;
  heldEntries: ReadonlyArray<readonly [number, string[] | null]>;
  fileLabels: string[];
  mainPageMessages: RawApplyPageMessage[];
};

const APPLY_MAIN_SNAPSHOT_SELECTOR = `${Object.values(APPLY_PAGE_SELECTORS).join(", ")}, dl, ${APPLY_STEP_LABEL_SELECTOR}`;

let cachedMainApplyBundleReader:
  | ((
      elements: Element[],
      arg: {
        selectors: typeof APPLY_PAGE_SELECTORS;
        stepLabelSelector: string;
      },
    ) => MainApplyDocumentBundle)
  | null = null;

function getMainApplyBundleReader() {
  if (!cachedMainApplyBundleReader) {
    // Fixed in-package browser reader combining the main-frame snapshot,
    // step label, summary rows, combobox enrichment, held items, file labels,
    // and recorded page messages into one CDP evaluation.
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const compileMainApplyBundleReader = new Function(
      `return (elements, arg) => {
        const snapshot = (${collectApplyDocumentSnapshot.toString()})(elements, arg.selectors);
        let stepLabel = null;
        try {
          stepLabel = (${readApplyStepLabelFromElements.toString()})(
            elements.filter((element) => element.matches(arg.stepLabelSelector)),
          );
        } catch {}
        let summaryRows = [];
        try {
          const lists = elements.filter((element) => element.matches("dl"));
          if (lists.length) summaryRows = (${readApplySummaryRows.toString()})(lists);
        } catch {}
        const matchedControls = elements.filter((element) =>
          element.matches(arg.selectors.controls),
        );
        const customIndexes = snapshot.controls
          .filter(
            (control) =>
              control.tagName !== "select" &&
              !["checkbox", "radio", "file", "password"].includes(control.inputType) &&
              !["checkbox", "radio"].includes(control.role),
          )
          .map((control) => control.index);
        const heldIndexes = snapshot.controls
          .filter(
            (control) =>
              control.tagName !== "select" &&
              (control.role === "combobox" ||
                (["input", "textarea"].includes(control.tagName) &&
                  ["text", "search", "", "textarea"].includes(control.inputType))),
          )
          .map((control) => control.index);
        let customEntries = [];
        try {
          if (customIndexes.length)
            customEntries = (${collectCustomComboboxStates.toString()})(
              matchedControls,
              customIndexes,
            );
        } catch {}
        let heldEntries = [];
        try {
          if (heldIndexes.length)
            heldEntries = (${collectHeldItems.toString()})(
              matchedControls,
              heldIndexes,
            );
        } catch {}
        let fileLabels = [];
        try {
          const fileInputs = matchedControls.filter((element) =>
            element.matches("input[type='file']"),
          );
          if (fileInputs.length)
            fileLabels = (${readFileFieldLabels.toString()})(fileInputs);
        } catch {}
        const rawMessages = window["__nestorPageMessages"];
        const mainPageMessages = Array.isArray(rawMessages) ? rawMessages : [];
        return {
          ...snapshot,
          stepLabel,
          summaryRows,
          customEntries,
          heldEntries,
          fileLabels,
          mainPageMessages,
        };
      }`,
    ) as () => (
      elements: Element[],
      arg: {
        selectors: typeof APPLY_PAGE_SELECTORS;
        stepLabelSelector: string;
      },
    ) => MainApplyDocumentBundle;
    cachedMainApplyBundleReader = compileMainApplyBundleReader();
  }
  return cachedMainApplyBundleReader;
}

async function readRawApplyPageOnce(page: Page): Promise<{
  raw: RawApplyPage;
  mainPageMessages: RawApplyPageMessage[];
}> {
  // One DOM snapshot for all main-frame facts, preserving selector order and
  // open shadow-root access, while reading task-owned popups in parallel.
  const [bundle, openedTabs] = await Promise.all([
    controlSnapshot(
      page,
      page.locator(APPLY_MAIN_SNAPSHOT_SELECTOR),
      {
        c: APPLY_CONTROL_SELECTOR,
        a: APPLY_ACTION_SELECTOR,
        l: APPLY_LINK_SELECTOR,
        e: APPLY_CLICKABLE_SELECTOR,
      },
    ).evaluateAll(getMainApplyBundleReader(), {
      selectors: APPLY_PAGE_SELECTORS,
      stepLabelSelector: APPLY_STEP_LABEL_SELECTOR,
    }),
    readOpenedTabs(page),
  ]);
  const {
    stepLabel,
    summaryRows,
    customEntries,
    heldEntries,
    fileLabels,
    mainPageMessages,
    ...snapshot
  } = bundle;

  const customStates = new Map<number, CustomComboboxState>();
  for (const [index, state] of customEntries) {
    if (state) customStates.set(index, state);
  }
  const held = new Map<number, string[]>(
    heldEntries.flatMap(([index, items]) =>
      items ? [[index, items] as [number, string[]]] : [],
    ),
  );
  const enrichedControls = applyObservedControlEnrichment(
    snapshot.controls,
    customStates,
    held,
  );
  if (fileLabels.length > 0) {
    let fileOrdinal = 0;
    for (const control of enrichedControls) {
      if (control.inputType !== "file") continue;
      const fileLabel = fileLabels[fileOrdinal++];
      if (fileLabel) control.label = fileLabel;
    }
  }

  return {
    raw: {
      ...snapshot,
      controls: enrichedControls,
      openedTabs,
      stepLabel,
      ...(summaryRows.length ? { summaryRows } : {}),
    },
    mainPageMessages,
  };
}

function cleanObservedHeldItem(item: string): string {
  return item
    .replace(/,?\s*press\s+delete\s+to\s+clear\s+value\.?/giu, "")
    .replace(/^\s*[×✕✖✗✘]\s*/u, "")
    .replace(/\s*[×✕✖✗✘]\s*$/u, "")
    .replace(/\s+/gu, " ")
    .trim();
}

async function enrichObservedControls(
  root: Page | Frame,
  controls: readonly RawApplyControl[],
): Promise<RawApplyControl[]> {
  // A list or custom picker the page draws itself does not report its own
  // selection through native input.value, so read visible labels, held pills,
  // and readability in one pass per frame.
  const customIndexes = controls
    .filter(
      (control) =>
        control.tagName !== "select" &&
        !["checkbox", "radio", "file", "password"].includes(
          control.inputType,
        ) &&
        !["checkbox", "radio"].includes(control.role),
    )
    .map((control) => control.index);
  const heldIndexes = controls
    .filter(
      (control) =>
        control.tagName !== "select" &&
        (control.role === "combobox" ||
          (["input", "textarea"].includes(control.tagName) &&
            ["text", "search", "", "textarea"].includes(control.inputType))),
    )
    .map((control) => control.index);
  const [customStates, held] = await Promise.all([
    customIndexes.length > 0
      ? readCustomComboboxStates(root, customIndexes)
      : Promise.resolve(new Map<number, CustomComboboxState>()),
    readHeldItems(root, heldIndexes),
  ]);
  return applyObservedControlEnrichment(controls, customStates, held);
}

export function applyObservedControlEnrichment(
  controls: readonly RawApplyControl[],
  customStates: ReadonlyMap<number, CustomComboboxState>,
  held: ReadonlyMap<number, string[]>,
): RawApplyControl[] {
  return controls.map((rawControl) => {
    const custom = customStates.get(rawControl.index);
    const listboxHeld = held.get(rawControl.index);
    const hasSeparateSelection =
      listboxHeld !== undefined || Boolean(custom?.hasSeparateSelection);
    const mergedItems = hasSeparateSelection
      ? [
          ...new Set(
            [...(listboxHeld ?? []), ...(custom?.selectedItems ?? [])]
              .map(cleanObservedHeldItem)
              .filter((item) => item.length > 0),
          ),
        ]
      : undefined;

    const rawLabel = rawControl.selectedOptionLabel.trim();
    const selectedOptionLabel =
      rawControl.tagName === "select"
        ? rawLabel
        : custom?.selectedOptionLabel || rawLabel;

    const effectiveItems = mergedItems ?? rawControl.selectedItems;
    const hasReadableLabel = selectedOptionLabel.trim().length > 0;
    const hasReadableItems = (effectiveItems?.length ?? 0) > 0;
    const isChoiceLike =
      rawControl.tagName === "select" ||
      rawControl.role === "combobox" ||
      rawControl.inputType === "combobox" ||
      rawControl.inputType === "select" ||
      Boolean(custom?.compositeVisible);

    let valueReadability = rawControl.valueReadability;
    if (!hasReadableLabel && !hasReadableItems) {
      if (
        isChoiceLike &&
        (isOpaqueControlValue(rawControl.value) ||
          Boolean(custom?.opaqueBackingValue))
      ) {
        valueReadability = "opaque";
      } else if (custom?.unreadable) {
        valueReadability = "unreadable";
      }
    }

    return {
      ...rawControl,
      selectedOptionLabel,
      ...(mergedItems !== undefined ? { selectedItems: mergedItems } : {}),
      ...(valueReadability ? { valueReadability } : {}),
      visible:
        rawControl.visible ||
        Boolean(
          custom?.compositeVisible &&
          ((rawControl.role === "combobox" && !rawControl.disabled) ||
            hasReadableLabel ||
            hasReadableItems ||
            custom.unreadable ||
            Boolean(custom.opaqueBackingValue)),
        ),
    };
  });
}

/**
 * Tabs the page opened for itself.
 *
 * A site that opens its application in a new tab has not blocked anything; it
 * has just moved the work. Reporting the tab lets the model go there.
 */
async function readOpenedTabs(page: Page): Promise<RawApplyOpenedTab[]> {
  try {
    const others = await listTaskOwnedPopups(page);
    return await Promise.all(
      others.map(async (candidate, index) => ({
        index,
        url: candidate.url(),
        title: await candidate.title().catch(() => ""),
      })),
    );
  } catch {
    return [];
  }
}

/**
 * Only tabs opened by this task's page belong to this task.
 *
 * Browser contexts may be shared by several bounded jobs. Enumerating every
 * page in the context lets one job adopt or close another job's live form.
 * Following the opener chain keeps direct popups and their descendants while
 * leaving unrelated task tabs untouched.
 */
async function listTaskOwnedPopups(root: Page): Promise<Page[]> {
  const candidates = root
    .context()
    .pages()
    .filter((candidate) => candidate !== root && !candidate.isClosed());
  if (candidates.length === 0) return [];

  const matched = await Promise.all(
    candidates.map(async (candidate) => {
      let current: Page | null = candidate;
      const seen = new Set<Page>();
      for (let depth = 0; current && depth < 8; depth += 1) {
        if (seen.has(current)) break;
        seen.add(current);
        const opener: Page | null = await current.opener().catch(() => null);
        if (opener === root) return candidate;
        current = opener;
      }
      return null;
    }),
  );

  return matched.filter((candidate): candidate is Page => candidate !== null);
}

async function adoptApplyPopup(
  page: Page,
  index: number,
  keepPopup?: (popup: Page) => void,
): Promise<ApplyNavigationResult> {
  if (hasPrepareOnlyPreparedValues(page))
    return {
      ok: false,
      error:
        "This tab holds prepared application values; its form stays in this tab.",
    };
  const others = await listTaskOwnedPopups(page);
  const opened = others[index];
  if (!opened) {
    return { ok: false, error: "That tab is no longer open." };
  }
  if (isClaimedAccountWindow(opened))
    return {
      ok: false,
      error:
        "An account window belongs to its original application and cannot be adopted.",
    };
  await withNavigationLiveness(opened, () =>
    opened.waitForLoadState("domcontentloaded", { timeout: 0 }),
  ).catch(() => undefined);
  if (opened.isClosed())
    return { ok: false, error: "That tab is no longer open." };
  if (keepPopup) {
    // A live opener is part of popup-based sign-in. Reopening its URL in
    // the form tab destroys the callback channel and the form's state.
    const hasOpener = await withBrowserReadLiveness(opened, () =>
      opened.evaluate(() => window.opener !== null),
    ).catch(() => true);
    if (opened.isClosed())
      return { ok: false, error: "That tab is no longer open." };
    if (hasOpener) {
      keepPopup(opened);
      return { ok: true, url: redactAccountUrl(opened.url()) ?? "" };
    }
  }
  const url = opened.url();
  if (!/^https?:/iu.test(url)) {
    await opened.close().catch(() => undefined);
    return { ok: false, error: "That tab never loaded a web page." };
  }
  await opened.close().catch(() => undefined);
  try {
    allowPrepareOnlyRunNavigation(page, url);
    await withNavigationLiveness(page, () =>
      page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: 0,
      }),
    );
    return { ok: true, url: page.url() };
  } catch (error) {
    return {
      ok: false,
      error: describeWriteFailure(error, "That page would not open here."),
    };
  }
}

/**
 * What a list the page draws itself is currently showing.
 *
 * A native `select` reports its own selection; a widget built out of divs does
 * not, and reading `value` off it returns nothing useful. This reads the
 * rendered selection instead, including the country a flag stands for, so a
 * pre-filled phone-country or similar picker is not mistaken for empty. It is
 * a widget-shape reading, not a rule about any particular site.
 */
async function readCustomComboboxStates(
  root: Page | Frame,
  indexes: readonly number[],
): Promise<Map<number, CustomComboboxState>> {
  const wanted = new Set(indexes);
  const states = await root
    .locator(APPLY_CONTROL_SELECTOR)
    .evaluateAll(collectCustomComboboxStates, [...wanted])
    .catch(
      () => [] as ReadonlyArray<readonly [number, CustomComboboxState | null]>,
    );

  const byIndex = new Map<number, CustomComboboxState>();
  for (const [index, state] of states) {
    if (state) {
      byIndex.set(index, state);
    }
  }
  return byIndex;
}

const collectHeldItems = withListboxesReader(
  (elements, wanted: number[], facts) =>
    wanted.map((index) => {
      const element = elements[index];
      const own = element
        ? facts(element, "data-nestor-option-list").filter(
            (list) => list.relation === "own",
          )
        : [];
      return [
        index,
        own.length ? own.flatMap((list) => list.items) : null,
      ] as const;
    }),
);

/** What each field holds in a list inside its own box, for fields that have one. */
async function readHeldItems(
  root: Page | Frame,
  indexes: readonly number[],
): Promise<Map<number, string[]>> {
  if (indexes.length === 0) return new Map();
  const read = await root
    .locator(APPLY_CONTROL_SELECTOR)
    .evaluateAll(collectHeldItems, [...indexes])
    .catch(() => [] as ReadonlyArray<readonly [number, string[] | null]>);
  return new Map(
    read.flatMap(([index, items]) =>
      items ? [[index, items] as [number, string[]]] : [],
    ),
  );
}

function locatorRootForRef(
  page: Page,
  ref: string,
  kind: "c" | "a" | "l" | "e",
): { root: Page | Frame; index: number } | null {
  const top = new RegExp(`^${kind}(\\d+)$`, "u").exec(ref);
  if (top?.[1]) {
    return { root: page, index: Number.parseInt(top[1], 10) };
  }
  const framed = new RegExp(`^f(\\d+)${kind}(\\d+)$`, "u").exec(ref);
  if (!framed?.[1] || !framed[2]) {
    return null;
  }
  const frame = page
    .frames()
    .filter((candidate) => candidate !== page.mainFrame())[
    Number.parseInt(framed[1], 10)
  ];
  return frame ? { root: frame, index: Number.parseInt(framed[2], 10) } : null;
}

/**
 * Sets a toggle button (`aria-pressed`) that answers a question, such as a
 * Yes or No. One already in the wanted state is left alone: pressing it
 * again would clear the answer. A button with no type inside a form would
 * also submit that form; it is made a plain button first, so the press only
 * answers. Anything the page itself sends on the press still meets the fence.
 */
async function pressToggleButton(
  locator: Locator,
  checked: boolean,
): Promise<ApplyWriteResult> {
  const pressed = () =>
    evaluatePresent(
      locator,
      (element) => element.getAttribute("aria-pressed") === "true",
      undefined,
    );
  try {
    // Only an option button is pressed here, never the form's own buttons:
    // a ref that went stale must not turn Submit into a plain button.
    if (
      !(await evaluatePresent(
        locator,
        (element) => element.hasAttribute("aria-pressed"),
        undefined,
      ))
    )
      return { ok: false, error: "That is not an option button." };
    if ((await pressed()) !== checked) {
      await evaluatePresent(
        locator,
        (element) => {
          if (
            element instanceof HTMLButtonElement &&
            element.form &&
            !element.hasAttribute("type")
          )
            element.type = "button";
        },
        undefined,
      );
      await clickPresent(locator);
    }
    return (await pressed()) === checked
      ? { ok: true, observedValue: checked ? "pressed" : "not pressed" }
      : { ok: false, error: "The option did not take the press." };
  } catch (error) {
    return {
      ok: false,
      error: describeWriteFailure(error, "The option would not change."),
    };
  }
}

function controlLocator(page: Page, ref: string): Locator | null {
  if (hasBoundControlRefs(page)) return boundControlLocator(page, ref, "c");
  const target = locatorRootForRef(page, ref, "c");
  return target
    ? target.root.locator(APPLY_CONTROL_SELECTOR).nth(target.index)
    : null;
}

export function actionLocator(page: Page, ref: string): Locator | null {
  if (hasBoundControlRefs(page)) return boundControlLocator(page, ref, "a");
  const target = locatorRootForRef(page, ref, "a");
  return target
    ? target.root.locator(APPLY_ACTION_SELECTOR).nth(target.index)
    : null;
}

/** Arms a human-owned native form action without pressing it. */
export async function armPlaywrightApplicationFormAction(
  page: Page,
  ref: string,
): Promise<void> {
  const locator = actionLocator(page, ref);
  if (
    !locator ||
    (await locator.count()) !== 1 ||
    !(await locator.isVisible()) ||
    !(await locator.isEnabled())
  ) {
    throw new Error("The exact form action is no longer available.");
  }
  await openPrepareOnlyAuthorizedFormActionWindow(page, locator, null);
}

function linkLocator(page: Page, ref: string): Locator | null {
  if (hasBoundControlRefs(page)) return boundControlLocator(page, ref, "l");
  const target = locatorRootForRef(page, ref, "l");
  return target
    ? target.root.locator(APPLY_LINK_SELECTOR).nth(target.index)
    : null;
}

function clickableLocator(page: Page, ref: string): Locator | null {
  if (hasBoundControlRefs(page)) return boundControlLocator(page, ref, "e");
  const target = locatorRootForRef(page, ref, "e");
  return target
    ? target.root.locator(APPLY_CLICKABLE_SELECTOR).nth(target.index)
    : null;
}

function describeWriteFailure(error: unknown, fallback: string): string {
  return describeBrowserError(error, fallback);
}

/**
 * Presses one thing and lets whatever it started finish.
 *
 * A click that begins a navigation is the click working. Waiting a moment for
 * the new page means the read that follows sees where the click went rather
 * than the document it destroyed on the way.
 */
async function clickAndSettle(
  page: Page,
  locator: Locator,
  parent?: AbortSignal,
): Promise<void> {
  let navigating = false;
  const started = (request: Request) => {
    if (isMainDocumentRequest(page, request)) navigating = true;
  };
  page.on("request", started);
  try {
    await withNavigationLiveness(
      page,
      async (signal) => {
        signal.throwIfAborted();
        await clickPresent(locator, signal, { checkPressability: true });
        // Playwright waits for a click-initiated navigation to commit. Only
        // that document needs settling; the old page may still be loading.
        if (navigating) {
          signal.throwIfAborted();
          await page.waitForLoadState("domcontentloaded", { timeout: 0 });
        }
      },
      parent,
    );
  } finally {
    page.off("request", started);
  }
}

/**
 * Adds what the field's lookup offered once it answered the typed text or
 * the key: the list the field names, or the one that opened beside it after
 * `before`, never a list of what it or another field already holds.
 */
async function withFieldLookup(
  page: Page,
  locator: Locator,
  requests: ControlRequests,
  before: ListsBefore,
  typed: ApplyWriteResult,
): Promise<ApplyWriteResult> {
  if (!typed.ok) return typed;
  const optionList = await settleFieldLookup(page, locator, requests, before);
  if (!(await requests.controlIsPresent()))
    return { ...typed, controlState: { present: false } };
  const failure = requests.lookupFailure();
  return {
    ...(failure
      ? {
          ok: false as const,
          error: `The field's lookup failed after the input: ${failure}`,
        }
      : typed),
    controlState: await controlResultState(locator),
    ...(optionList ? { optionList } : {}),
  };
}

/** The live-page implementation of the apply mechanics. */
export function createPlaywrightApplyPageMechanics(
  page: Page,
  signal?: AbortSignal,
): ApplyRawPageHands {
  const hands = withTaskPageTabs(page, createSinglePageMechanics);
  if (!signal) return hands;
  // Tabs are cached per page, while Stop belongs to the current run.
  return {
    ...hands,
    clickElement(ref, options) {
      const press = { applicationSend: false, ...options, signal };
      return hands.clickElement(ref, press);
    },
  };
}

function createSinglePageMechanics(page: Page): ApplyRawPageHands {
  // Before any file is attached, so the request that carries it is seen.
  watchAttachmentUploads(page);
  return tracePageHands(page, {
    screenshot: (frame) => screenshotPage(page, frame),
    pointer: (input) => pointerPage(page, input),
    clickAuthorizedFormAction: async (ref) => {
      const locator = actionLocator(page, ref);
      if (!locator)
        return {
          ok: false,
          error:
            "The account or verification button is no longer on this page.",
        };
      try {
        await openPrepareOnlyAuthorizedFormActionWindow(page, locator);
        await clickAndSettle(page, locator);
        await waitForPrepareOnlyAuthorizedFormAction(page);
        return {
          ok: true,
          observedValue: "clicked",
          controlState: await controlResultState(locator),
        };
      } catch {
        // A prefilled password must never escape through a locator call log.
        return {
          ok: false,
          error: "The account or verification action could not be completed.",
        };
      } finally {
        await closePrepareOnlyAuthorizedFormActionWindow(page);
      }
    },
    readPage: () => {
      trackAccountFlowEntry(page);
      return readRawApplyPage(page);
    },
    readAccountFlowEntry: (origins) =>
      Promise.resolve(readAccountFlowEntry(page, origins)),
    readLinkedText: () => readPageLinkedText(page),
    checkAction: async (ref): Promise<ApplyWriteResult> => {
      const locator = actionLocator(page, ref);
      if (!locator)
        return { ok: false, error: `No action named ${ref} on this page.` };
      try {
        const interaction = await evaluatePresent(
          locator,
          readPressability,
          undefined,
        );
        if (interaction.disabled || interaction.inert)
          return {
            ok: false,
            error: "The intended button is disabled or unavailable.",
          };
        const inspected = await inspectPresentClickTarget(locator);
        if (inspected.reachable)
          return {
            ok: true,
            observedValue: "The intended button is reachable.",
          };
        return {
          ok: false,
          error: `The intended button is covered or outside the visible page.${inspected.blocker ? ` In front of it: ${inspected.blocker}` : ""}`,
        };
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(
            error,
            "The intended button could not be checked.",
          ),
        };
      }
    },
    typeKeys: async (ref, text, options): Promise<ApplyWriteResult> => {
      const locator = controlLocator(page, ref);
      if (!locator)
        return {
          ok: false,
          error: `No control named ${ref} on this page.`,
          controlState: { present: false },
        };
      try {
        const metadata = await evaluatePresent(
          locator,
          (element) => {
            const input = element instanceof HTMLInputElement ? element : null;
            return {
              autocomplete: input?.autocomplete ?? "",
              name: input?.name ?? "",
              id: element.id,
              label:
                input?.labels?.[0]?.textContent ??
                element.getAttribute("aria-label") ??
                "",
              placeholder: input?.placeholder ?? "",
            };
          },
          undefined,
        );
        if (
          isVerificationCodeControl(metadata) ||
          wasObservedInPrivateMailbox(text)
        ) {
          rememberVerificationSecret(text, ref);
          setVerificationTracePage(page, true);
        }
        // Keys are how a search box is driven: return once its lookup answers.
        const before = await openListsBefore(locator);
        const requests = watchControlRequests(page, locator);
        try {
          await requests.bound;
          return await withFieldLookup(
            page,
            locator,
            requests,
            before,
            await withPageConnectionLiveness(page, () =>
              typeFieldKeys(locator, text, options),
            ),
          );
        } finally {
          requests.stop();
        }
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(
            error,
            "The field would not accept keyboard input.",
          ),
          controlState: await controlResultState(locator),
        };
      }
    },
    fillText: async (ref, value): Promise<ApplyWriteResult> => {
      const locator = controlLocator(page, ref);
      if (!locator) {
        return {
          ok: false,
          error: `No control named ${ref} on this page.`,
          controlState: { present: false },
        };
      }
      try {
        const prepared = await inspectAndReplacePlainFieldText(locator, value);
        if (
          isVerificationCodeControl(prepared.metadata) ||
          wasObservedInPrivateMailbox(value)
        ) {
          rememberVerificationSecret(value, ref);
          setVerificationTracePage(page, true);
        }
        if (!prepared.lookup) return await prepared.write();
        // A field that presents a list answers what was typed with choices.
        const before = await openListsBefore(locator);
        const requests = watchControlRequests(page, locator);
        try {
          await requests.bound;
          return await withFieldLookup(
            page,
            locator,
            requests,
            before,
            await replaceFieldText(locator, value),
          );
        } finally {
          requests.stop();
        }
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(
            error,
            "The field would not accept the answer.",
          ),
          controlState: await controlResultState(locator),
        };
      }
    },
    chooseOption: async (ref, optionLabel): Promise<ApplyWriteResult> => {
      const locator = controlLocator(page, ref);
      if (!locator) {
        return {
          ok: false,
          error: `No control named ${ref} on this page.`,
          controlState: { present: false },
        };
      }
      try {
        return await choosePageOption(page, locator, optionLabel);
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(
            error,
            "The picker could not select that option.",
          ),
          controlState: await controlResultState(locator),
        };
      }
    },
    selectOption: async (
      ref,
      optionLabel,
      options,
    ): Promise<ApplyWriteResult> => {
      options?.signal?.throwIfAborted();
      const locator = controlLocator(page, ref);
      if (!locator) {
        return {
          ok: false,
          error: `No control named ${ref} on this page.`,
          controlState: { present: false },
        };
      }
      try {
        return await choosePageOption(page, locator, optionLabel, options);
      } catch (error) {
        options?.signal?.throwIfAborted();
        return {
          ok: false,
          error: describeWriteFailure(
            error,
            "The picker could not select that option.",
          ),
          controlState: await controlResultState(locator),
        };
      }
    },
    readOptions: async (ref) => {
      const locator = controlLocator(page, ref);
      if (!locator) return null;
      return readPageOptions(page, locator).catch(() => null);
    },
    inspectPicker: async (ref, options) => {
      options?.signal?.throwIfAborted();
      const locator = controlLocator(page, ref);
      if (!locator)
        throw new Error(`Stale or missing control ${ref}; observe again.`);
      return inspectPagePicker(page, locator, {
        ...options,
        verifyPicker: true,
      });
    },
    setToggle: async (ref, checked): Promise<ApplyWriteResult> => {
      if (/^s\d+$/u.test(ref)) return setClosedShadowToggle(page, ref, checked);
      const toggle = actionLocator(page, ref);
      if (toggle)
        return {
          ...(await pressToggleButton(toggle, checked)),
          controlState: await controlResultState(toggle),
        };
      // A box can be drawn as a clickable row (Workday's prompt choices are
      // options that tick a box): set_checkbox reaches it as click does.
      const locator = controlLocator(page, ref) ?? clickableLocator(page, ref);
      if (!locator) {
        return {
          ok: false,
          error: `No control named ${ref} on this page.`,
          controlState: { present: false },
        };
      }
      try {
        const controlState = await setPresentToggle(locator, checked);
        return {
          ok: true,
          observedValue:
            controlState.checked === undefined
              ? "state unavailable"
              : controlState.checked
                ? "checked"
                : "unchecked",
          controlState,
        };
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(error, "The box would not change."),
          controlState: await controlResultState(locator),
        };
      }
    },
    uploadFile: async (
      ref,
      file: ApplyUploadFile,
    ): Promise<ApplyWriteResult> => {
      const closedShadow = /^s\d+$/u.test(ref);
      const locator = closedShadow
        ? null
        : (controlLocator(page, ref) ??
          actionLocator(page, ref) ??
          clickableLocator(page, ref) ??
          linkLocator(page, ref));
      return executeUploadFileGesture({
        page,
        ref,
        closedShadow,
        locator,
        file,
      });
    },
    clickAction: async (ref): Promise<ApplyWriteResult> => {
      const locator = actionLocator(page, ref);
      if (!locator) {
        return { ok: false, error: `No button named ${ref} on this page.` };
      }
      try {
        await clickAndSettle(page, locator);
        return {
          ok: true,
          observedValue: "clicked",
          controlState: await controlResultState(locator),
        };
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(error, "The button would not respond."),
        };
      }
    },
    pressKey: async (ref, key): Promise<ApplyWriteResult> => {
      const field = ref ? controlLocator(page, ref) : null;
      const locator = ref
        ? (field ??
          actionLocator(page, ref) ??
          linkLocator(page, ref) ??
          clickableLocator(page, ref))
        : null;
      let requests: ControlRequests | null = null;
      try {
        if (ref && !locator) {
          return { ok: false, error: `No element named ${ref} on this page.` };
        }
        // A key in a search box can run its search (Workday's prompts
        // search on Enter): report the list it then shows, as typing does.
        const before = field ? await openListsBefore(field) : null;
        requests = field ? watchControlRequests(page, field) : null;
        await requests?.bound;
        await withPageConnectionLiveness(page, async (signal) => {
          if (locator) {
            const element = await presentControl(locator);
            try {
              await element.focus();
            } finally {
              await element.dispose();
            }
          }
          signal.throwIfAborted();
          await page.keyboard.press(key);
        });
        // Lookup observation ends at the original element. A key can
        // replace its document, whose load state is for the next read.
        const pressed: ApplyWriteResult = { ok: true, observedValue: key };
        return field && requests && before
          ? await withFieldLookup(page, field, requests, before, pressed)
          : pressed;
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(
            error,
            `The ${key} key would not respond.`,
          ),
        };
      } finally {
        requests?.stop();
      }
    },
    followLink: async (ref): Promise<ApplyNavigationResult> => {
      const locator = linkLocator(page, ref);
      if (!locator) {
        return { ok: false, error: `No link named ${ref} on this page.` };
      }
      let href = "";
      try {
        href = await evaluatePresent(
          locator,
          (element) =>
            (element as HTMLAnchorElement).href ||
            element.getAttribute("href") ||
            "",
          undefined,
        );
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(error, "That link is no longer here."),
        };
      }
      let target: URL;
      try {
        target = new URL(href, page.url());
      } catch {
        return { ok: false, error: "That link does not point at a page." };
      }
      if (target.protocol !== "https:" && target.protocol !== "http:") {
        return {
          ok: false,
          error: "That link does not open a web page.",
        };
      }
      try {
        // Asking for the address the link already publishes, rather than
        // clicking it, keeps the hop a plain read: no popup, no script, and
        // nothing the page can turn into a write.
        allowPrepareOnlyRunNavigation(page, target.toString());
        await withNavigationLiveness(page, () =>
          page.goto(target.toString(), {
            waitUntil: "domcontentloaded",
            timeout: 0,
          }),
        );
        return { ok: true, url: page.url() };
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(error, "That page would not open."),
        };
      }
    },
    navigate: async (url, options): Promise<ApplyNavigationResult> => {
      let target: URL;
      try {
        target = new URL(url, page.url());
      } catch {
        return { ok: false, error: `${url} is not an address.` };
      }
      if (target.protocol !== "https:" && target.protocol !== "http:") {
        return { ok: false, error: "That address is not a web page." };
      }
      if (page.isClosed()) {
        return {
          ok: false,
          error:
            "The prepared application page was closed. Prepare it again before continuing.",
        };
      }
      // A recovery prompt can tell the model to return to the exact retained
      // apply URL even though it is already there. Reloading that same page
      // erases the person's CAPTCHA, declaration, and other in-page work.
      // Only an explicit fresh read should reopen this address. Use goto,
      // never reload, since the current document may be a POST response.
      if (!options?.fresh && new URL(page.url()).toString() === target.toString()) {
        return { ok: true, url: page.url() };
      }
      try {
        allowPrepareOnlyRunNavigation(page, target.toString());
        await withNavigationLiveness(page, () =>
          page.goto(target.toString(), {
            waitUntil: "domcontentloaded",
            timeout: 0,
          }),
        );
        return { ok: true, url: page.url() };
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(error, "That page would not open."),
        };
      }
    },
    clickElement: async (
      ref,
      options?: { applicationSend: boolean; signal?: AbortSignal },
    ): Promise<ApplyWriteResult> => {
      options?.signal?.throwIfAborted();
      const closedShadow = /^s\d+$/u.test(ref);
      const target = closedShadow
        ? null
        : (actionLocator(page, ref) ??
          linkLocator(page, ref) ??
          clickableLocator(page, ref) ??
          controlLocator(page, ref));
      const origin =
        options?.applicationSend && target
          ? await withPageConnectionLiveness(
              page,
              () =>
                evaluatePresent(
                  target,
                  (element) => element.ownerDocument.location?.origin,
                  undefined,
                ),
              options.signal,
            ).catch(() => undefined)
          : undefined;
      const press = watchPagePress(
        page,
        options && origin && origin !== "null"
          ? { ...options, applicationOrigin: origin }
          : options,
      );
      let result: ApplyWriteResult;
      try {
        if (closedShadow) {
          result = await clickClosedShadowControl(page, ref);
        } else {
          if (!target)
            result = {
              ok: false,
              error: `There is nothing called ${ref} here.`,
            };
          else {
            await clickAndSettle(page, target, options?.signal);
            result = { ok: true, observedValue: "clicked" };
          }
        }
      } catch (error) {
        result = {
          ok: false,
          error: describeWriteFailure(error, "That would not respond."),
        };
      }
      const controlState = target
        ? await withPageConnectionLiveness(
            page,
            () => controlResultState(target),
            options?.signal,
          ).catch(() => undefined)
        : (result.controlState ?? { present: false });
      const clickFacts = await press.finish(options?.signal);
      return {
        ...result,
        ...(controlState ? { controlState } : {}),
        clickFacts,
      };
    },
    scroll: async (direction): Promise<ApplyWriteResult> => {
      try {
        await page.evaluate((where) => {
          const step = window.innerHeight * 0.85;
          if (where === "top") window.scrollTo({ top: 0 });
          else if (where === "bottom")
            window.scrollTo({ top: document.body.scrollHeight });
          else window.scrollBy({ top: where === "down" ? step : -step });
        }, direction);
        return { ok: true, observedValue: direction };
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(error, "The page would not scroll."),
        };
      }
    },
    wait: (milliseconds) => waitForPageSettle(page, milliseconds),
    goBack: async (): Promise<ApplyNavigationResult> => {
      try {
        await withNavigationLiveness(page, () =>
          page.goBack({ waitUntil: "domcontentloaded", timeout: 0 }),
        );
        return { ok: true, url: page.url() };
      } catch (error) {
        return {
          ok: false,
          error: describeWriteFailure(error, "There is nothing to go back to."),
        };
      }
    },
    adoptOpenedTab: (index) => adoptApplyPopup(page, index),
    readText: async (ref) => {
      if (!ref) {
        return (await readRawApplyPage(page)).bodyText;
      }
      const locator =
        controlLocator(page, ref) ??
        actionLocator(page, ref) ??
        linkLocator(page, ref) ??
        clickableLocator(page, ref);
      if (!locator) {
        return "";
      }
      return readVisibleText(locator);
    },
  });
}

/**
 * One open application page and the safety mechanics that go with it.
 *
 * Everything the workflow layer is allowed to do to this page is here, and
 * nothing here decides anything.
 */
export function createPlaywrightApplyPageSession(input: {
  page: Page;
  onPage?: (page: Page) => void | Promise<void>;
  sentinel?: ApplicationRunServiceWorkerSentinel;
  signal?: AbortSignal;
}) {
  const { page } = input;
  configureTaskPageOwner(page, input.onPage);
  const mechanics = createPlaywrightApplyPageMechanics(page, input.signal);
  // Attempts already handed to the workflow layer. Each read hands out one
  // it has not seen, and the one that matters most first: the page trying to
  // open a tab or send the form is never hidden behind its own analytics.
  const handedOut = new Set<string>();
  const attemptWeight = (attempt: ApplyBlockedAttempt): number =>
    attempt.kind.includes("submit")
      ? 3
      : attempt.kind === "download"
        ? 2
        : attempt.kind === "popup_open" || attempt.kind === "window_open"
          ? 1
          : 0;

  const prepareOptionSelection = async (
    ref: string,
    optionLabel: string,
  ): Promise<void> => {
    // A native select sends its option's value ("PT"), not the label the
    // run declared ("Portugal"): the guard has to know both.
    const control = controlLocator(page, ref);
    const value = control
      ? await control
          .evaluate((element, label) => {
            if (!(element instanceof HTMLSelectElement)) return null;
            const wanted = label.trim();
            return (
              [...element.options].find(
                (option) =>
                  option.label.trim() === wanted ||
                  option.text.trim() === wanted,
              )?.value ?? null
            );
          }, optionLabel)
          .catch(() => null)
      : null;
    if (value?.trim())
      await registerPrepareOnlyPreparedValue(page, value).catch(
        () => undefined,
      );
    // The page may load the list that depends on this choice.
    await markPrepareOnlyPickerChoice(page, [optionLabel, value ?? ""]);
  };

  const session: ApplyPageSession = {
    ...mechanics,
    clickAuthorizedFormAction: mechanics.clickAuthorizedFormAction!,
    clickAuthorizedLoginAction: async (grant) => {
      const locator = actionLocator(page, grant.ref);
      if (!locator)
        return { ok: false, error: "The sign-in control is unavailable." };
      return clickPreparedLoginAction(
        page,
        locator,
        grant,
        async () => {
          try {
            return await clickAndSettle(page, locator, input.signal);
          } finally {
            await tracePage(page, "login_action");
          }
        },
        input.signal,
      );
    },
    clickWithoutWrites: (expected) => mechanics.clickElement(expected.ref),
    clickBoundAction: (expected) => mechanics.clickElement(expected.ref),
    setToggle: async (ref, checked) => {
      // A radio or checkbox sends its value ("PT") and its page shows a label
      // ("Portugal"): the guard has to know both before it is activated.
      const control = controlLocator(page, ref);
      const declared = control
        ? await control
            .evaluate((element) => {
              const input =
                element instanceof HTMLInputElement
                  ? element
                  : element.querySelector("input");
              if (!input || !["radio", "checkbox"].includes(input.type))
                return [];
              const label =
                input.labels?.[0]?.textContent ??
                input.getAttribute("aria-label") ??
                "";
              // What the control submits: its value, or the browser's "on"
              // when it has no value attribute.
              return [input.value, label];
            })
            .catch(() => [] as string[])
        : [];
      if (checked)
        for (const value of declared)
          if (value.trim())
            await registerPrepareOnlyPreparedValue(page, value).catch(
              () => undefined,
            );
      return mechanics.setToggle(ref, checked);
    },
    chooseOption: async (ref, optionLabel) => {
      await prepareOptionSelection(ref, optionLabel);
      return mechanics.chooseOption(ref, optionLabel);
    },
    selectOption: async (ref, optionLabel, options) => {
      options?.signal?.throwIfAborted();
      await prepareOptionSelection(ref, optionLabel);
      return mechanics.selectOption
        ? mechanics.selectOption(ref, optionLabel, options)
        : mechanics.chooseOption(ref, optionLabel);
    },
    uploadFile: async (ref, file) => {
      const closedShadow = /^s\d+$/u.test(ref);
      const target = closedShadow
        ? null
        : (controlLocator(page, ref) ??
          actionLocator(page, ref) ??
          clickableLocator(page, ref) ??
          linkLocator(page, ref));
      // The file input's own name or id, null for custom dropzone triggers
      // (which still need the upload window open), or false when absent.
      const fileField = closedShadow
        ? null
        : target
          ? await uploadTargetField(target)
          : false;
      if (fileField !== false)
        await openPrepareOnlyAttachmentUploadWindow(page, file, fileField);
      primeUploadTargetField(page, ref, fileField);
      return mechanics.uploadFile(ref, file);
    },
    installPrepareOnlyGuard: async (guardInput) => {
      await ensurePrepareOnlyMutationGuard(
        page,
        guardInput.intermediateMutationsAuthorized,
        guardInput.allowedOrigins,
        guardInput.attachmentUploadsAuthorized === true,
      );
    },
    readBlockedAttempt: async (): Promise<ApplyBlockedAttempt | null> => {
      const unseen = (await getBlockedPrepareOnlyAttempts(page)).filter(
        (attempt) =>
          !handedOut.has(
            `${attempt.kind}|${attempt.method}|${attempt.url ?? ""}|${attempt.at}`,
          ),
      );
      if (unseen.length === 0) {
        return null;
      }
      const chosen = unseen.reduce((best, attempt) =>
        attemptWeight(attempt) > attemptWeight(best) ? attempt : best,
      );
      handedOut.add(
        `${chosen.kind}|${chosen.method}|${chosen.url ?? ""}|${chosen.at}`,
      );
      return chosen;
    },
    registerPreparedValue: (value) =>
      registerPrepareOnlyPreparedValue(page, value),
    openIntermediateWriteWindow: async () => {
      await openPrepareOnlyIntermediateMutationWindow(page);
    },
    closeUploadWindow: () => closePrepareOnlyAttachmentUploadWindow(page),
    closeIntermediateWriteWindow: () =>
      closePrepareOnlyIntermediateMutationWindow(page),
    readIntermediateWriteCount: () =>
      readPrepareOnlyIntermediateWriteCount(page),
    drainIntermediateWrites: () => drainPrepareOnlyIntermediateWrites(page),
    checkServiceWorker: async (): Promise<ApplyServiceWorkerFinding | null> => {
      const finding = await input.sentinel?.check("form_preparation");
      if (!finding) {
        return null;
      }
      return {
        reason: finding.reason,
        summary:
          "A background worker on this site can change the page while Job Finder is on it.",
        detail: finding.detail,
      };
    },
  };
  const accountWindowSession = withAccountWindowSession({
    ...input,
    session,
    locate: (ref) =>
      controlLocator(page, ref) ??
      actionLocator(page, ref) ??
      linkLocator(page, ref) ??
      clickableLocator(page, ref),
    click: async (locator) => {
      try {
        return await clickAndSettle(page, locator, input.signal);
      } finally {
        await tracePage(page, "account_action");
      }
    },
    mechanics: (child) =>
      createPlaywrightApplyPageMechanics(child, input.signal),
    adoptOpenedTab: (index, keepPopup) =>
      adoptApplyPopup(activeTaskPage(page), index, keepPopup),
  });
  return {
    ...accountWindowSession,
    watchFormMutations: watchFormMutations.bind(undefined, page),
  };
}

/** Reads use the shared browser connection liveness; navigation is a tool error. */
export async function readRawApplyPage(page: Page): Promise<RawApplyPage> {
  const snapshot = await withBrowserReadLiveness(page, () =>
    collectRawApplyPage(page),
  );
  let visibleCodeInput = false;
  const controls = snapshot.controls.map((control) => {
    if (!isVerificationCodeControl(control)) return control;
    visibleCodeInput ||= control.visible;
    if (control.value.length > 1) rememberVerificationSecret(control.value);
    return {
      ...control,
      value: "",
      secretValuePresent:
        control.secretValuePresent === true || control.value.length > 0,
    };
  });
  setVerificationTracePage(page, visibleCodeInput);
  setVerificationPagePrivate(visibleCodeInput);
  return { ...snapshot, controls };
}
