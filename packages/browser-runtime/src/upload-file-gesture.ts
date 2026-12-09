import { createHash } from "node:crypto";
import {
  describeBrowserError,
  type ApplyUploadFile,
  type ApplyWriteResult,
} from "@nestor/contracts";
import type { Locator, Page } from "playwright";
import {
  hasCorrelatedUploadActivity,
  rememberAttachedFile,
  waitForPendingUploadSettle,
} from "./attachment-upload-ledger";
import { clickClosedShadowControl } from "./closed-shadow-controls";
import {
  attachFile,
  attachFileViaClosedShadowTrigger,
  confirmSyntheticDropEffect,
  readUploadTargetSnapshot,
} from "./file-attachment";
import { boundControlRefForNode } from "./page-control-refs";

/**
 * Execute one upload gesture against an observed ref (native `<input type="file">`,
 * custom dropzone/button trigger, or closed-shadow `s...` ref), recording and
 * rolling back the attachment ledger truthfully and returning the resolved
 * bound `<input type="file">` ref when known.
 */
export async function executeUploadFileGesture(input: {
  page: Page;
  ref: string;
  closedShadow: boolean;
  locator: Locator | null;
  file: ApplyUploadFile;
}): Promise<ApplyWriteResult> {
  const { page, ref, closedShadow, locator, file } = input;
  if (!closedShadow && !locator) {
    return {
      ok: false,
      error: `No control named ${ref} on this page.`,
      controlState: { present: false },
    };
  }
  let rollbackRemembered: (() => void) | undefined;
  let rollbackBoundRemembered: (() => void) | undefined;
  try {
    // Read before the file goes in: some widgets remove the input the
    // moment it changes.
    const field = locator
      ? await locator
          .evaluate((element) =>
            element instanceof HTMLInputElement && element.type === "file"
              ? element.name || element.id || null
              : null,
          )
          .catch(() => null)
      : null;
    const beforeSnapshot = locator
      ? await readUploadTargetSnapshot(locator, file.name)
      : null;
    // Leave the field being typed in, as a person reaching for the file
    // does: its answer is then committed, and a résumé parser that fills
    // untouched fields leaves it alone.
    await page
      .evaluate(() => {
        const active = document.activeElement;
        if (active instanceof HTMLElement && active !== document.body)
          active.blur();
      })
      .catch(() => undefined);
    const sha256 = createHash("sha256").update(file.bytes).digest("hex");
    rollbackRemembered = rememberAttachedFile(page, ref, {
      field,
      name: file.name,
      size: file.bytes.byteLength,
      sha256,
    });
    const outcome = closedShadow
      ? await attachFileViaClosedShadowTrigger(
          page,
          () =>
            clickClosedShadowControl(page, ref, {
              rejectSubmitOrRemoval: true,
            }),
          file,
        )
      : await attachFile(page, locator!, file);
    const attachedControlRef = boundControlRefForNode(
      page,
      outcome.boundInputNodeRef,
      "c",
    );
    if (attachedControlRef && attachedControlRef !== ref) {
      rollbackBoundRemembered = rememberAttachedFile(page, attachedControlRef, {
        field: outcome.boundInputField ?? field,
        name: file.name,
        size: file.bytes.byteLength,
        sha256,
      });
    }
    if (
      locator &&
      beforeSnapshot &&
      !(await confirmSyntheticDropEffect({
        locator,
        fileName: file.name,
        outcome,
        before: beforeSnapshot,
        hasCorrelatedRequest: () =>
          hasCorrelatedUploadActivity(page, ref) ||
          (attachedControlRef !== undefined &&
            attachedControlRef !== ref &&
            hasCorrelatedUploadActivity(page, attachedControlRef)),
      }))
    ) {
      rollbackRemembered();
      rollbackBoundRemembered?.();
      return {
        ok: false,
        error:
          'Dropping the file onto this control did not confirm attachment (no file state, attachment UI, or upload request changed). Try method "chooser" or "input".',
      };
    }
    const settleRefs =
      attachedControlRef && attachedControlRef !== ref
        ? [ref, attachedControlRef]
        : [ref];
    let expectAsyncUpload =
      outcome.heldInInput === false ||
      Boolean(outcome.targetDisconnected) ||
      closedShadow;
    if (!expectAsyncUpload && locator && beforeSnapshot) {
      const afterSnapshot = await readUploadTargetSnapshot(locator, file.name);
      if (
        afterSnapshot.boxText !== beforeSnapshot.boxText ||
        afterSnapshot.documentFileMentions > beforeSnapshot.documentFileMentions
      ) {
        expectAsyncUpload = true;
      }
    }
    await waitForPendingUploadSettle(page, settleRefs, {
      startWaitMs: expectAsyncUpload ? 400 : 50,
    });
    return {
      ok: true,
      observedValue: file.name,
      ...(attachedControlRef ? { attachedControlRef } : {}),
    };
  } catch (error) {
    rollbackRemembered?.();
    rollbackBoundRemembered?.();
    return {
      ok: false,
      error: describeBrowserError(error, "The file would not attach."),
    };
  }
}
