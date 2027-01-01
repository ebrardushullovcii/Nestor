import { createHash } from "node:crypto";
import type { Page } from "playwright";
import type {
  ApplicationPageState,
  PreparedApplicationForm,
} from "@nestor/contracts";
import type { NativePreparedFormSyncInput } from "../../shared/runtime-types";
import {
  describePreparedFormAttachments,
  type PreparedFormSnapshot,
} from "../../prepared-form/prepared-form-recovery";
import { ensurePrepareOnlyMutationGuard } from "../../prepare-only/playwright-application-flow";
import type { RuntimeState } from "../playwright-runtime-state";
import { capturePreparedForm } from "../../prepared-form/capture-form";

function runFormSave(
  runtime: RuntimeState,
  key: string,
  work: () => Promise<void>,
): Promise<void> {
  const previous = runtime.formSaveChains.get(key) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(work)
    .finally(() => {
      if (runtime.formSaveChains.get(key) === next)
        runtime.formSaveChains.delete(key);
    });
  runtime.formSaveChains.set(key, next);
  return next;
}

export async function saveReviewedPreparedForm(
  runtime: RuntimeState,
  key: string,
  page: Page,
): Promise<void> {
  await runFormSave(runtime, key, async () => {
    const recovery = runtime.formRecovery.get(key);
    if (
      !runtime.preparedFormStore ||
      !recovery?.saved ||
      recovery.saved.id !== key ||
      page.isClosed()
    )
      return;
    let snapshot: PreparedFormSnapshot | null;
    try {
      snapshot = await capturePreparedForm(page);
    } catch {
      return;
    }
    const attachments =
      snapshot &&
      describePreparedFormAttachments(snapshot, recovery.attachments);
    if (
      runtime.formRecovery.get(key) !== recovery ||
      recovery.saved.id !== key ||
      runtime.preparedApplicationPages.get(key) !== page ||
      page.isClosed()
    )
      return;
    if (!snapshot || !attachments) {
      if (recovery.saved.snapshot !== null) {
        recovery.saved = {
          ...recovery.saved,
          snapshot: null,
          attachments: [],
          reason: snapshot ? "attachment_unavailable" : "unsupported_form",
          savedAt: new Date().toISOString(),
        };
        await runtime.preparedFormStore.save(recovery.saved);
      }
      return;
    }
    if (
      recovery.saved.snapshot &&
      recovery.saved.reason === null &&
      JSON.stringify(recovery.saved.snapshot) === JSON.stringify(snapshot) &&
      JSON.stringify(recovery.saved.attachments) === JSON.stringify(attachments)
    )
      return;
    // Keep recovery.snapshot unset while the page remains live; it marks an
    // evicted or cold-loaded form that must be restored before reuse.
    recovery.saved = {
      ...recovery.saved,
      snapshot,
      attachments,
      reason: null,
      savedAt: new Date().toISOString(),
    };
    await runtime.preparedFormStore.save(recovery.saved);
  });
}

export async function persistNativePreparedForm(
  runtime: RuntimeState,
  key: string,
  input: NativePreparedFormSyncInput,
): Promise<void> {
  await runFormSave(runtime, key, async () => {
    if (input.status === "sent") {
      runtime.formRecovery.delete(key);
      runtime.recoveryUnavailable.delete(key);
      await runtime.preparedFormStore?.delete(key);
      return;
    }
    const recovery = runtime.formRecovery.get(key);
    if (
      !runtime.preparedFormStore ||
      !recovery?.saved ||
      recovery.saved.id !== key
    )
      return;
    // Do not overwrite from a native read while automation holds a live CDP
    // Page, or while the form is evicted, hibernating, or recovering.
    const livePage = runtime.preparedApplicationPages.get(key);
    if (
      (livePage && !livePage.isClosed()) ||
      recovery.snapshot ||
      runtime.hibernatingForms.has(key) ||
      runtime.recoveringForms.has(key)
    )
      return;
    if (input.status === "unsupported") {
      if (recovery.saved.snapshot !== null) {
        recovery.saved = {
          ...recovery.saved,
          snapshot: null,
          attachments: [],
          reason: "unsupported_form",
          savedAt: new Date().toISOString(),
        };
        await runtime.preparedFormStore.save(recovery.saved);
      }
      return;
    }
    const attachments = describePreparedFormAttachments(
      input.snapshot,
      recovery.attachments,
    );
    if (
      runtime.formRecovery.get(key) !== recovery ||
      recovery.saved.id !== key ||
      recovery.snapshot
    )
      return;
    if (!attachments) {
      if (recovery.saved.snapshot !== null) {
        recovery.saved = {
          ...recovery.saved,
          snapshot: null,
          attachments: [],
          reason: "attachment_unavailable",
          savedAt: new Date().toISOString(),
        };
        await runtime.preparedFormStore.save(recovery.saved);
      }
      return;
    }
    if (
      recovery.saved.snapshot &&
      recovery.saved.reason === null &&
      JSON.stringify(recovery.saved.snapshot) ===
        JSON.stringify(input.snapshot) &&
      JSON.stringify(recovery.saved.attachments) === JSON.stringify(attachments)
    )
      return;
    // Keep recovery.snapshot unset while the page remains live; it marks an
    // evicted or cold-loaded form that must be restored before reuse.
    recovery.saved = {
      ...recovery.saved,
      snapshot: input.snapshot,
      attachments,
      reason: null,
      savedAt: new Date().toISOString(),
    };
    await runtime.preparedFormStore.save(recovery.saved);
  });
}

export async function loadSavedForm(
  runtime: RuntimeState,
  key: string,
): Promise<PreparedApplicationForm | null> {
  const saved = (await runtime.preparedFormStore?.get(key)) ?? null;
  if (saved?.snapshot && !runtime.formRecovery.has(key)) {
    runtime.formRecovery.set(key, {
      snapshot: saved.snapshot,
      saved,
      attachments: saved.attachments,
      files: saved.attachments.map((file) => ({
        name: file.name,
        sha256: file.sha256.toLowerCase(),
        load: async () => {
          const bytes = await runtime.preparedFormStore!.loadAttachment(file);
          if (createHash("sha256").update(bytes).digest("hex") !== file.sha256)
            throw new Error("Attachment changed");
          return bytes;
        },
      })),
      // Recovery does not inherit any old send or intermediate-write window.
      guard: (page) => ensurePrepareOnlyMutationGuard(page, false),
    });
  }
  return saved;
}

export async function invalidateSavedForm(
  runtime: RuntimeState,
  key: string,
  reason: "form_changed" | "attachment_unavailable",
) {
  const saved = await runtime.preparedFormStore?.get(key);
  if (saved)
    await runtime.preparedFormStore!.save({
      ...saved,
      snapshot: null,
      attachments: [],
      reason,
    });
  runtime.formRecovery.delete(key);
}

export async function applicationPageState(
  runtime: RuntimeState,
  key: string,
): Promise<ApplicationPageState> {
  const live = runtime.preparedApplicationPages.get(key);
  if (live && !live.isClosed())
    return { resultId: key, state: "open", reason: null };
  const saved = await loadSavedForm(runtime, key);
  if (runtime.formRecovery.get(key)?.snapshot) {
    try {
      for (const file of runtime.formRecovery.get(key)!.files)
        await file.load();
    } catch {
      await invalidateSavedForm(runtime, key, "attachment_unavailable");
      return {
        resultId: key,
        state: "needs_preparing",
        reason: "attachment_unavailable",
      };
    }
    return { resultId: key, state: "reopenable", reason: null };
  }
  return {
    resultId: key,
    state: "needs_preparing",
    reason: saved?.reason ?? "no_snapshot",
  };
}
