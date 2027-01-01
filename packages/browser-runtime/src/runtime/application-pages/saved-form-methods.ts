import type { Page } from "playwright";
import type { BrowserSessionRuntime } from "../../shared/runtime-types";
import { describePreparedFormAttachments } from "../../prepared-form/prepared-form-recovery";
import {
  ensurePrepareOnlyMutationGuard,
  closePrepareOnlyAuthorizedFormActionWindow,
  closePrepareOnlyFinalActionWindow,
} from "../../prepare-only/playwright-application-flow";
import type { RuntimeState } from "../playwright-runtime-state";
import {
  persistNativePreparedForm,
  loadSavedForm,
  applicationPageState,
} from "./saved-forms";
import {
  selectPreparedApplicationPage,
  focusPreparedApplicationPage,
  rebindPreparedApplicationPage,
} from "./prepared-pages";
import { sendPressedOn } from "./form-actions";
import { capturePreparedForm } from "../../prepared-form/capture-form";
import {
  matchRecoveryFile,
  restorePreparedForm,
} from "../../prepared-form/restore-form";

/** Forms kept so they can be opened again after their page closed. */
export function createSavedFormMethods(
  runtime: RuntimeState,
): Pick<
  BrowserSessionRuntime,
  | "getApplicationPageState"
  | "hasSavedApplicationForm"
  | "reopenApplicationPage"
  | "hasApplicationPageBinding"
  | "clearApplicationPageRecovery"
  | "forgetClosedApplicationPage"
  | "hibernateApplicationPageBinding"
  | "persistNativePreparedForm"
> {
  return {
    getApplicationPageState: (_source, key) =>
      applicationPageState(runtime, key),
    hasSavedApplicationForm: (_source, key) =>
      runtime.formRecovery.get(key)?.saved !== undefined,
    async reopenApplicationPage(_source, key, onProgress) {
      const state = await applicationPageState(runtime, key);
      if (state.state === "needs_preparing") {
        onProgress?.({ resultId: key, phase: "needs_preparing" });
        return state;
      }
      onProgress?.({ resultId: key, phase: "opening" });
      try {
        await rebindPreparedApplicationPage(runtime, key, onProgress);
        const page = selectPreparedApplicationPage(
          runtime.preparedApplicationPages,
          key,
        );
        await ensurePrepareOnlyMutationGuard(page, false);
        await closePrepareOnlyAuthorizedFormActionWindow(page);
        await closePrepareOnlyFinalActionWindow(page);
        await focusPreparedApplicationPage(
          runtime.preparedApplicationPages,
          key,
        );
        onProgress?.({ resultId: key, phase: "ready" });
        const recovery = runtime.formRecovery.get(key);
        const reopenedStep = recovery?.reopenedStep;
        if (recovery) delete recovery.reopenedStep;
        return {
          resultId: key,
          state: "open",
          reason: null,
          ...(reopenedStep ? { reopenedStep } : {}),
        };
      } catch {
        const failed = await applicationPageState(runtime, key);
        onProgress?.({
          resultId: key,
          phase:
            failed.state === "needs_preparing" ? "needs_preparing" : "failed",
        });
        return { ...failed, reason: failed.reason ?? "reopen_failed" };
      }
    },
    async hasApplicationPageBinding(_source, pageBindingKey) {
      await loadSavedForm(runtime, pageBindingKey);
      if (runtime.formRecovery.get(pageBindingKey)?.snapshot) return true;
      await rebindPreparedApplicationPage(runtime, pageBindingKey);
      try {
        selectPreparedApplicationPage(
          runtime.preparedApplicationPages,
          pageBindingKey,
        );
        return true;
      } catch {
        return false;
      }
    },
    clearApplicationPageRecovery() {
      runtime.formRecovery.clear();
      runtime.recoveryUnavailable.clear();
      runtime.markedPreparedApplicationKeys.clear();
      runtime.preparedPagesWithPerson.clear();
      runtime.preparedApplicationPages.clear();
    },
    forgetClosedApplicationPage(_source, key) {
      runtime.preparedApplicationPages.delete(key);
      if (runtime.formRecovery.get(key)?.snapshot) return false;
      runtime.markedPreparedApplicationKeys.delete(key);
      runtime.preparedPagesWithPerson.delete(key);
      runtime.formRecovery.delete(key);
      runtime.recoveryUnavailable.delete(key);
      return true;
    },
    async hibernateApplicationPageBinding(_source, key, canDiscard) {
      if (runtime.hibernatingForms.has(key)) return false;
      const recovery = runtime.formRecovery.get(key);
      const page = runtime.preparedApplicationPages.get(key);
      const pageIsFree = () =>
        runtime.formRecovery.get(key) === recovery &&
        runtime.preparedApplicationPages.get(key) === page &&
        !recovery?.snapshot &&
        canDiscard() &&
        (!recovery?.canReclaim || recovery.canReclaim()) &&
        Boolean(page) &&
        !page!.isClosed() &&
        !runtime.pagesInUse.has(page!);
      const pageStillFreeToClose = async (): Promise<boolean> => {
        if (!pageIsFree()) return false;
        // A Ready form is handed to the person for their own Send as soon as
        // it is filled, which alone does not keep its page: Open hands it
        // over again. The person on the page keeps it (canDiscard), and so
        // does a Send they pressed, until Job Finder has read what it did.
        if (
          runtime.preparedPagesWithPerson.has(key) &&
          (await sendPressedOn(page!))
        )
          return false;
        return pageIsFree();
      };
      if (
        !recovery ||
        recovery.snapshot ||
        (runtime.recoveryUnavailable.has(key) && !recovery.refillable) ||
        !page ||
        !(await pageStillFreeToClose())
      )
        return false;
      runtime.hibernatingForms.add(key);
      let duplicate: Page | null = null;
      try {
        // A form the caller can refill (Ready or Needs you, filled or not)
        // loses nothing when its page closes: Open or a continue fills it again
        // from what the caller kept. Used whenever the exact snapshot below
        // cannot be made or checked; only a page nobody is using right now.
        const closeForRefill = async (
          invalidReason:
            | "form_changed"
            | "unsupported_form" = "unsupported_form",
        ): Promise<boolean> => {
          if (!recovery.refillable || !(await pageStillFreeToClose()))
            return false;
          if (recovery.saved?.snapshot && runtime.preparedFormStore) {
            recovery.saved = {
              ...recovery.saved,
              snapshot: null,
              attachments: [],
              reason: invalidReason,
              savedAt: new Date().toISOString(),
            };
            await runtime.preparedFormStore.save(recovery.saved);
            if (!(await pageStillFreeToClose())) return false;
          }
          runtime.formRecovery.delete(key);
          runtime.recoveryUnavailable.delete(key);
          runtime.preparedPagesWithPerson.delete(key);
          runtime.preparedApplicationPages.delete(key);
          runtime.markedPreparedApplicationKeys.delete(key);
          await page.close({ runBeforeUnload: false });
          return true;
        };
        if (runtime.recoveryUnavailable.has(key) || recovery.refillOnly)
          return await closeForRefill();
        const snapshot = await capturePreparedForm(page).catch(() => null);
        // A local wizard can have an identical URL and all the same fields
        // on every step. A refill cannot recreate its in-memory navigation.
        if (snapshot?.step && snapshot.step.index > 1) return false;
        // A form saved for restarts must carry its files' identities, or it
        // would come back unable to attach them; keep the live page instead.
        const attachments =
          snapshot &&
          describePreparedFormAttachments(snapshot, recovery.attachments);
        if (
          !snapshot ||
          (runtime.preparedFormStore && !attachments) ||
          snapshot.fields.some((field) =>
            field.files.some(
              (saved) => !matchRecoveryFile(recovery.files, saved),
            ),
          )
        ) {
          // No exact snapshot here (a custom widget, a frame).
          if (await closeForRefill()) return true;
          runtime.recoveryUnavailable.add(key);
          return false;
        }
        const restoreOutcome: {
          failure: "form_changed" | "attachment_unavailable" | "reopen_failed";
        } = { failure: "reopen_failed" };
        duplicate = await restorePreparedForm({
          context: page.context(),
          snapshot,
          files: recovery.files,
          guard: recovery.guard,
          onFailure: (reason) => {
            restoreOutcome.failure = reason;
          },
        });
        if (!duplicate) {
          // A temporary navigation/capacity failure or missing attachment file
          // keeps the live page instead of discarding exact recovery for an AI refill.
          if (restoreOutcome.failure === "form_changed")
            return await closeForRefill("form_changed");
          return false;
        }
        // Verification already succeeded inside restorePreparedForm; release
        // the temporary duplicate renderer immediately so it never overlaps
        // with the final readback, store write, or original page close.
        await duplicate
          .close({ runBeforeUnload: false })
          .catch(() => undefined);
        duplicate = null;
        if (!pageIsFree()) return false;
        if (
          JSON.stringify(await capturePreparedForm(page).catch(() => null)) !==
          JSON.stringify(snapshot)
        ) {
          // The live page changed while verifying (for example, post-review
          // edits). Keep it live so nothing is lost; a later pass can capture it.
          return false;
        }
        if (recovery.saved && runtime.preparedFormStore) {
          const nextAttachments = attachments ?? [];
          const unchanged =
            recovery.saved.snapshot !== null &&
            recovery.saved.reason === null &&
            JSON.stringify(recovery.saved.snapshot) ===
              JSON.stringify(snapshot) &&
            JSON.stringify(recovery.saved.attachments) ===
              JSON.stringify(nextAttachments);
          if (!unchanged) {
            recovery.saved = {
              ...recovery.saved,
              snapshot,
              attachments: nextAttachments,
              reason: null,
              savedAt: new Date().toISOString(),
            };
            await runtime.preparedFormStore.save(recovery.saved);
          }
        }
        // The readback and save awaited: a Send, ownership move, or the person
        // may have taken the page since. Close it only if it is still free right now.
        if (!(await pageStillFreeToClose())) return false;
        recovery.snapshot = snapshot;
        // Release the live-reclaim closure and executionResult once hibernated.
        delete recovery.canReclaim;
        runtime.preparedApplicationPages.delete(key);
        runtime.preparedPagesWithPerson.delete(key);
        await page.close({ runBeforeUnload: false });
        return true;
      } finally {
        runtime.hibernatingForms.delete(key);
        await duplicate
          ?.close({ runBeforeUnload: false })
          .catch(() => undefined);
      }
    },
    persistNativePreparedForm(_source, pageBindingKey, input) {
      return persistNativePreparedForm(runtime, pageBindingKey, input);
    },
  };
}
