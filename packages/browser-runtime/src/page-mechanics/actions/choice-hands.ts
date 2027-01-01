import { executeUploadFileGesture } from "../../attachments/upload-file-gesture";
import { choosePageOption } from "../../controls/choose-page-option";
import { setPresentToggle } from "../../controls/present-control";
import { controlResultState } from "../../controls/control-result-state";
import type {
  ApplyRawPageHands,
  ApplyUploadFile,
  ApplyWriteResult,
} from "@nestor/contracts";
import type { Page } from "playwright";

import { describeWriteFailure } from "./page-write-failure";
import {
  controlLocator,
  actionLocator,
  linkLocator,
  clickableLocator,
} from "./locators";
import { pressToggleButton } from "./page-writes";
import {
  inspectPagePicker,
  readPageOptions,
} from "../../controls/choose-option/list-state/inspect-picker";
import { setClosedShadowToggle } from "../../controls/closed-shadow/press-controls";

/** Choosing options, ticking boxes and attaching files. */
export function createChoiceHands(
  page: Page,
): Pick<
  ApplyRawPageHands,
  | "chooseOption"
  | "selectOption"
  | "readOptions"
  | "inspectPicker"
  | "setToggle"
  | "uploadFile"
> {
  return {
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
  };
}
