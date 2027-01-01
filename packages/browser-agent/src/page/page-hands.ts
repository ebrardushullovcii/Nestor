import type { ApplyRawPageHands } from "@nestor/contracts";
import { buildApplyFormObservation } from "./build-observation";
import type { ApplyPageHands } from "./page-types";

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
