import { isVerificationCodeControl } from "@nestor/contracts";
import {
  rememberVerificationSecret,
  wasObservedInPrivateMailbox,
} from "@nestor/core/run-trace";
import { screenshotPage, pointerPage } from "./page-image-input";
import { readPressability } from "./element-state";
import { watchFormMutations, watchPagePress } from "./page-press-facts";
import { waitForPageSettle } from "./wait-for-page-settle";

import {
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

import {
  trackAccountFlowEntry,
  readAccountFlowEntry,
} from "./account-flow-entry";
import { clickPreparedLoginAction } from "./application-login-action";
import {
  executeUploadFileGesture,
  primeUploadTargetField,
  uploadTargetField,
} from "./upload-file-gesture";
import { withAccountWindowSession } from "./account-window-session";
import { choosePageOption } from "./choose-page-option";
import { watchControlRequests, type ControlRequests } from "./control-requests";

import { setPresentToggle } from "./present-control";
import { controlResultState } from "./control-result-state";
import {
  inspectAndReplacePlainFieldText,
  replaceFieldText,
} from "./replace-field-text";
import { typeFieldKeys } from "./type-field-keys";
import type {
  ApplyBlockedAttempt,
  ApplyNavigationResult,
  ApplyPageSession,
  ApplyRawPageHands,
  ApplyServiceWorkerFinding,
  ApplyUploadFile,
  ApplyWriteResult,
} from "@nestor/contracts";

import type { Page } from "playwright";

import { readPageLinkedText } from "./page-linked-text";
import { readVisibleText } from "./visible-page-text";
import {
  clickClosedShadowControl,
  setClosedShadowToggle,
} from "./closed-shadow-controls";

export {
  installPageMessageRecorderInPage,
  PAGE_MESSAGE_CONSOLE_PREFIX,
  pageMessageReadsAsFailure,
} from "./page-messages";
import { watchAttachmentUploads } from "./attachment-upload-ledger";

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
} from "./playwright-application-flow";

import { describeWriteFailure } from "./page-mechanics/write-failure";
import { adoptApplyPopup } from "./page-mechanics/task-popups";

import { readRawApplyPage } from "./page-mechanics/read-page";
import {
  controlLocator,
  actionLocator,
  linkLocator,
  clickableLocator,
} from "./page-mechanics/locators";
import {
  pressToggleButton,
  clickAndSettle,
  withFieldLookup,
} from "./page-mechanics/page-writes";
import { openListsBefore } from "./choose-option/open-list";
import {
  inspectPagePicker,
  readPageOptions,
} from "./choose-option/inspect-picker";
import {
  evaluatePresent,
  presentControl,
} from "./present-control/evaluate-present";
import { inspectPresentClickTarget } from "./present-control/click-target";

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

export { readVisibleVerificationInputs } from "./trace-page";

export { personSubmissionObserverSource } from "./person-submission-observer";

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
      if (
        !options?.fresh &&
        new URL(page.url()).toString() === target.toString()
      ) {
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
