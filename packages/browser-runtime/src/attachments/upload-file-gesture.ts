import { createHash } from "node:crypto";
import {
  describeBrowserError,
  type ApplyUploadFile,
  type ApplyWriteResult,
} from "@nestor/contracts";
import type { Locator, Page } from "playwright";
import { waitForPendingUploadSettle } from "./attachment-upload-ledger";

import { attachFile } from "./file-attachment";
import {
  boundControlLocator,
  boundControlRefForNode,
} from "../page/page-control-refs";
import {
  confirmSyntheticDropEffect,
  readUploadTargetSnapshot,
} from "./attach-file/upload-target";
import { attachFileViaClosedShadowTrigger } from "./attach-file/file-chooser";
import {
  hasCorrelatedUploadActivity,
  rememberAttachedFile,
} from "./upload-ledger/attached-files";
import { clickClosedShadowControl } from "../controls/closed-shadow/press-controls";

const primedUploadTargetFields = new WeakMap<
  Page,
  { ref: string; field: string | null | false }
>();

/** Reuse the just-read upload target field across the immediately following gesture. */
export function primeUploadTargetField(
  page: Page,
  ref: string,
  field: string | null | false,
): void {
  primedUploadTargetFields.set(page, { ref, field });
}

/** A named input, an unnamed input or custom trigger, or an absent handle. */
export function uploadTargetField(
  target: Locator,
): Promise<string | null | false> {
  return target.evaluateAll(([element]) => {
    if (!element) return false;
    return element instanceof HTMLInputElement && element.type === "file"
      ? element.name || element.id || null
      : null;
  });
}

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
      error: `No control named ${ref} on this page. Observe again.`,
      controlState: { present: false },
    };
  }
  let selection: ReturnType<typeof rememberAttachedFile> | undefined;
  try {
    // Read before the file goes in: some widgets remove the input the
    // moment it changes.
    const primed = primedUploadTargetFields.get(page);
    primedUploadTargetFields.delete(page);
    const field =
      primed && primed.ref === ref
        ? primed.field
        : locator
          ? await uploadTargetField(locator)
          : null;
    if (field === false) {
      return {
        ok: false,
        error: `Stale upload control ${ref}. Observe again for the current file input or chooser.`,
        controlState: { present: false },
      };
    }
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
    selection = rememberAttachedFile(page, ref, {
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
    const selectedRef = attachedControlRef ?? ref;
    selection.bind(selectedRef, outcome.boundInputField ?? field);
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
    await waitForPendingUploadSettle(page, [selectedRef], {
      startWaitMs: expectAsyncUpload ? 400 : 15,
    });
    // A drop handler can read the file asynchronously before making its
    // first request. Keep observing it through the same settle as a chooser.
    if (
      locator &&
      beforeSnapshot &&
      !(await confirmSyntheticDropEffect({
        locator,
        fileName: file.name,
        outcome,
        before: beforeSnapshot,
        hasCorrelatedRequest: () =>
          hasCorrelatedUploadActivity(page, selectedRef),
      }))
    ) {
      selection.rollback();
      return {
        ok: false,
        error:
          'Dropping the file onto this control did not confirm attachment (no file state, attachment UI, or upload request changed). Try method "chooser" or "input".',
      };
    }
    // A handler can clear the FileList while awaiting its server response.
    // Read the bound node without auto-waiting for a removed input to return.
    const native = boundControlLocator(page, selectedRef, "c");
    const controlState = await native
      ?.evaluateAll(([element]) =>
        element instanceof HTMLInputElement && element.type === "file"
          ? { present: true, value: element.files?.[0]?.name ?? "" }
          : { present: false },
      )
      .catch(() => undefined);
    return {
      ok: true,
      observedValue: controlState?.value ?? "",
      ...(controlState ? { controlState } : {}),
      ...(attachedControlRef ? { attachedControlRef } : {}),
    };
  } catch (error) {
    selection?.rollback();
    return {
      ok: false,
      error: describeBrowserError(error, "The file would not attach."),
    };
  }
}
