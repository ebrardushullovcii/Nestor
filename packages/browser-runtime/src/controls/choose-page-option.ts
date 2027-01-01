import type {
  ApplySelectOptionOptions,
  ApplyWriteResult,
} from "@nestor/contracts";
import { describeBrowserError } from "@nestor/contracts";
import type { Frame, Locator, Page } from "playwright";
import type { ListsBefore } from "./listbox-relation";
import { controlResultState } from "./control-result-state";
import { watchControlRequests } from "./control-requests";
import { watchPageSelfLimits } from "../pacing/self-limit-page";
import { normalizeOptionLabel } from "./choose-option/labels";
import {
  type ListReport,
  uncertain,
} from "./choose-option/option-choice-results";
import { OPTION_ROW_SELECTOR } from "./choose-option/list-state/option-readers";
import {
  LIST_MARK,
  type ListState,
  readList,
} from "./choose-option/list-state/read-list";
import { attribute } from "./choose-option/list-state/picker-facts";
import { closeList } from "./choose-option/list-state/close-list";
import { boundList } from "./choose-option/list-state/open-list";
import { chooseNativeOption } from "./choose-option/selection/native-option";
import {
  verifyCustomCommittedOption,
  chooseCustomOption,
} from "./choose-option/selection/custom-option";
import { buildListsBeforeFromFacts } from "./picker-state/picker-facts";
import { resolveBoundLocatorFromFacts } from "./picker-state/bound-list";
import { inspectPickerBeforeAction } from "./picker-state/before-open";
import { readPostChooseOptionCombined } from "./picker-state/after-choice";

/**
 * Reports the list's response to one requested choice, never chooses an
 * alternative. A searchable list can report the choices a settled search
 * offered even when the picker does not expose its entire inventory.
 */
export async function choosePageOption(
  page: Page,
  locator: Locator,
  label: string,
  options?: ApplySelectOptionOptions,
): Promise<ApplyWriteResult> {
  const signal = options?.signal;
  const onProgress = options?.onProgress;
  signal?.throwIfAborted();
  watchPageSelfLimits(page);
  const requests = watchControlRequests(page, locator);
  let latest: ListState = {
    visible: false,
    loading: false,
    noResults: false,
    options: [],
  };
  const seen = new Map<string, string>();
  let complete = false;
  const report: ListReport = (state, finished = false) => {
    latest = state;
    complete = finished;
    if (finished) seen.clear();
    for (const option of state.options)
      seen.set(normalizeOptionLabel(option), option);
  };
  let custom: { scope: Frame | Page; before: ListsBefore } | undefined;
  try {
    const frame = await requests.bound;
    signal?.throwIfAborted();
    const preOpen = await inspectPickerBeforeAction(
      locator,
      LIST_MARK,
      OPTION_ROW_SELECTOR,
    );
    let native: Locator | null = preOpen.isNative ? locator : null;
    if (
      !native &&
      preOpen.hasSingleInnerSelect &&
      typeof locator.locator === "function"
    ) {
      native = locator.locator("select");
    }
    let result: ApplyWriteResult;
    if (native) {
      result = await chooseNativeOption(
        native,
        label,
        requests,
        report,
        signal,
      );
    } else {
      const alreadyExpanded =
        preOpen.ariaExpanded === "true" || preOpen.wrapperExpanded;
      custom = {
        scope: frame ?? page,
        before: buildListsBeforeFromFacts(preOpen.facts, alreadyExpanded),
      };
      result = await chooseCustomOption(
        custom.scope,
        locator,
        label,
        requests,
        report,
        custom.before,
        signal,
        onProgress,
        preOpen,
      );
    }
    signal?.throwIfAborted();
    let popupMark: string | null = null;
    let controlState: NonNullable<ApplyWriteResult["controlState"]>;
    if (custom) {
      const fastState = result.ok ? result.controlState : undefined;
      if (fastState && result.ok && result.optionList?.open === false) {
        latest = {
          ...latest,
          visible: false,
          loading: result.optionList.busy,
        };
        controlState = fastState;
      } else {
        const post = await readPostChooseOptionCombined(
          locator,
          LIST_MARK,
          OPTION_ROW_SELECTOR,
        );
        const picked = post
          ? resolveBoundLocatorFromFacts(
              custom.scope,
              post.boundTarget,
              LIST_MARK,
              custom.before,
              true,
              false,
            )
          : { locator: null, mark: null };
        const list = picked.locator;
        popupMark =
          picked.mark ??
          (list ? await attribute(list, LIST_MARK).catch(() => null) : null);
        if (!result.ok) {
          await closeList(locator, list, signal);
        }
        const expanded = !result.ok
          ? await attribute(locator, "aria-expanded").catch(() => null)
          : (post?.ariaExpanded ?? null);
        const state =
          list && (expanded !== "false" || !result.ok)
            ? await readList(list)
            : null;
        latest = {
          ...latest,
          visible:
            expanded === "false"
              ? false
              : (state?.visible ?? expanded === "true"),
          loading:
            (state?.loading ?? false) ||
            (!result.ok
              ? (await attribute(locator, "aria-busy").catch(() => null)) ===
                "true"
              : post?.ariaBusy === "true"),
        };
        controlState =
          !result.ok || !post
            ? await controlResultState(locator)
            : post.controlState;
      }
    } else {
      controlState = await controlResultState(native ?? locator);
    }
    const lookupFailure = requests.lookupFailure();
    const committedCustomOption =
      custom && result.ok && controlState.present
        ? await verifyCustomCommittedOption(
            locator,
            controlState,
            result.observedValue,
            popupMark,
          )
        : null;
    return {
      ...(lookupFailure && !result.ok
        ? uncertain(`The picker lookup failed: ${lookupFailure}`)
        : custom && result.ok && !controlState.present
          ? uncertain(
              "The picker changed before its selection could be confirmed.",
            )
          : custom && result.ok && !committedCustomOption
            ? uncertain(
                controlState.valueReadability === "opaque"
                  ? "The option was clicked in the list, and the field holds an opaque internal value whose visible label could not be read; verify or select it again before submitting."
                  : controlState.valueReadability === "unreadable"
                    ? "The option was clicked in the list, but the custom control's visible selection could not be read from the DOM; verify it before submitting."
                    : "The option was clicked in the list, but the field still appears empty/uncommitted; verify or select it again before submitting.",
              )
            : result),
      controlState:
        custom && result.ok && controlState.present && committedCustomOption
          ? { ...controlState, selectedOptions: [committedCustomOption] }
          : controlState,
      optionList: {
        open: latest.visible,
        busy: latest.loading,
        options: (result.ok ? undefined : result.offeredOptions) ?? [
          ...seen.values(),
        ],
        complete: complete && !lookupFailure,
      },
    };
  } catch (error) {
    if (custom) {
      const list = await boundList(
        custom.scope,
        locator,
        custom.before,
        true,
      ).catch(() => null);
      await closeList(locator, list, signal).catch(() => undefined);
    }
    signal?.throwIfAborted();
    return {
      ok: false,
      error: describeBrowserError(
        error,
        "The picker could not select that option.",
      ),
      controlState: await controlResultState(locator),
      optionList: {
        open: latest.visible,
        busy: latest.loading,
        options: [...seen.values()],
        complete,
      },
    };
  } finally {
    requests.stop();
  }
}
