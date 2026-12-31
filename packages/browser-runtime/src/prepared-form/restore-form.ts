import type { BrowserContext, Page } from "playwright";
import { createHash } from "node:crypto";
import { allowPrepareOnlyRunNavigation } from "../prepare-only/playwright-application-flow";
import {
  PAGE_CONNECTION_IDLE_MS,
  withNavigationLiveness,
} from "../page/browser-navigation";
import type {
  ApplicationPageState,
  PreparedFormSnapshot,
} from "@nestor/contracts";
import {
  PREPARED_FORM_FIELDS_SELECTOR,
  capturePreparedForm,
} from "./capture-form";

export interface RecoveryFile {
  name: string;
  sha256?: string | undefined;
  load(): Promise<Uint8Array>;
}

export function matchRecoveryFile(
  files: readonly RecoveryFile[],
  saved: { name: string; sha256: string },
): RecoveryFile | null {
  const targetSha = saved.sha256.toLowerCase();
  const exact = files.filter(
    (file) =>
      file.name === saved.name &&
      file.sha256 !== undefined &&
      file.sha256.toLowerCase() === targetSha,
  );
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) return null;
  const byName = files.filter((file) => file.name === saved.name);
  // Legacy snapshots carry no digest. The loaded bytes are still checked
  // against the captured size and SHA-256 before reaching the browser.
  return byName.length === 1 && byName[0]!.sha256 === undefined
    ? byName[0]!
    : null;
}

/** No model calls, clicks, navigation between steps, or submission. */
export async function restorePreparedForm(input: {
  context: BrowserContext;
  snapshot: PreparedFormSnapshot;
  files: readonly RecoveryFile[];
  guard(page: Page): Promise<unknown>;
  onProgress?(phase: "refilling" | "verifying"): void;
  /** Only a lost tab can accept a verified refill at an earlier step. */
  onStepReset?(step: NonNullable<ApplicationPageState["reopenedStep"]>): void;
  onFailure?(
    reason: "form_changed" | "attachment_unavailable" | "reopen_failed",
  ): void;
}): Promise<Page | null> {
  const creation = input.context.newPage();
  let page: Page | null = null;
  try {
    page = await creation;
    await input.guard(page);
    // This exact initial GET is ours, even when its path contains /apply.
    // Redirects remain guarded, and no later page navigation inherits it.
    allowPrepareOnlyRunNavigation(page, input.snapshot.url);
    const opened = page;
    await withNavigationLiveness(opened, () =>
      opened.goto(input.snapshot.url, {
        waitUntil: "domcontentloaded",
        timeout: 0,
      }),
    );
    const fresh = await capturePreparedForm(page);
    if (
      !fresh ||
      fresh.url !== input.snapshot.url ||
      fresh.structure !== input.snapshot.structure ||
      (input.snapshot.step && fresh.step?.total !== input.snapshot.step.total)
    )
      throw new Error("Form changed");
    const controls = page.locator(PREPARED_FORM_FIELDS_SELECTOR);
    input.onProgress?.("refilling");
    for (const [index, field] of input.snapshot.fields.entries()) {
      const control = controls.nth(index);
      if (field.disabled || field.readOnly) continue;
      if (field.type === "file") {
        const payloads = [];
        for (const savedFile of field.files) {
          const name = savedFile.name;
          const file = matchRecoveryFile(input.files, savedFile);
          if (!file) throw new Error("Attachment unavailable");
          const bytes = await file.load();
          if (
            bytes.byteLength !== savedFile.size ||
            createHash("sha256").update(bytes).digest("hex") !==
              savedFile.sha256
          )
            throw new Error("Attachment changed");
          payloads.push({
            name,
            mimeType: savedFile.type,
            buffer: Buffer.from(bytes),
          });
        }
        if (payloads.length)
          await control.setInputFiles(payloads, {
            timeout: PAGE_CONNECTION_IDLE_MS,
          });
      } else if (field.type === "checkbox" || field.type === "radio") {
        // Restore only changed native checked state; never click a control.
        await control.evaluate(
          (element, checked) => {
            const input = element as HTMLInputElement;
            Object.getOwnPropertyDescriptor(
              HTMLInputElement.prototype,
              "checked",
            )?.set?.call(input, checked);
            input.dispatchEvent(new Event("input", { bubbles: true }));
            input.dispatchEvent(new Event("change", { bubbles: true }));
          },
          field.checked,
          { timeout: PAGE_CONNECTION_IDLE_MS },
        );
      } else if (field.type.startsWith("select")) {
        await control.selectOption(field.selected, {
          timeout: PAGE_CONNECTION_IDLE_MS,
          force: true,
        });
      } else {
        await control.fill(field.value, {
          timeout: PAGE_CONNECTION_IDLE_MS,
          force: true,
        });
      }
    }
    input.onProgress?.("verifying");
    const restored = await capturePreparedForm(page);
    // Old snapshots have no position. A site may also have reset its own
    // wizard despite restoring every answer. Never click through it, unhide
    // disabled panels or treat a different position as an exact hibernation.
    const { step: saved, ...expected } = input.snapshot;
    if (!restored) throw new Error("Answers did not restore exactly");
    const { step: current, ...actual } = restored;
    if (JSON.stringify(actual) !== JSON.stringify(expected))
      throw new Error("Answers did not restore exactly");
    if (saved) {
      if (!current || current.total !== saved.total)
        throw new Error("Form changed");
      if (current.index !== saved.index) {
        if (!input.onStepReset) throw new Error("Form changed");
        input.onStepReset({ saved, current });
      }
    }
    return page;
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    input.onFailure?.(
      /Attachment/u.test(message)
        ? "attachment_unavailable"
        : ["Form changed", "Answers did not restore exactly"].includes(message)
          ? "form_changed"
          : "reopen_failed",
    );
    await page?.close({ runBeforeUnload: false }).catch(() => undefined);
    return null;
  }
}
