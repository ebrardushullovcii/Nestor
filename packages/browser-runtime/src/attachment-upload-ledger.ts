import type { Page } from "playwright";
import type { RawApplyPage } from "@nestor/contracts";
import {
  type FileIdentity,
  ledgers,
  settleWaiters,
  given,
} from "./upload-ledger/ledger-state";
import {
  controlHandle,
  hasCorrelatedUploadActivity,
} from "./upload-ledger/attached-files";
import {
  attachmentUploadEvidence,
  attachmentUploadOutcome,
} from "./upload-ledger/evidence";

/**
 * Waits briefly for an async upload request started by `refs` to settle so the
 * post-upload page read sees the completed server verdict and rendered chip
 * on the first turn instead of returning `"pending"`. Returns immediately when
 * no upload starts, and never throws on slow/held servers.
 */
export async function waitForPendingUploadSettle(
  page: Page,
  refs: readonly string[],
  options?: number | { maxWaitMs?: number; startWaitMs?: number },
): Promise<boolean> {
  if (!ledgers.has(page) || page.isClosed()) return false;
  const maxWaitMs =
    typeof options === "number" ? options : (options?.maxWaitMs ?? 1_500);
  const initialStartWaitMs =
    typeof options === "number" ? 15 : (options?.startWaitMs ?? 15);
  const entries = refs
    .map((ref) => given.get(page)?.get(ref))
    .filter((entry): entry is FileIdentity => Boolean(entry));
  if (!entries.length) return false;

  const outcomes = () =>
    entries.map((entry) => attachmentUploadOutcome(page, entry));
  const isPending = () => outcomes().some((o) => o === "pending");
  const hasAnyOutcome = () => outcomes().some((o) => o !== undefined);
  const hasCorrelated = () =>
    refs.some((ref) => hasCorrelatedUploadActivity(page, ref));

  let waiters = settleWaiters.get(page);
  if (!waiters) settleWaiters.set(page, (waiters = new Set()));
  const pageWaiters = waiters;
  const waitForActivity = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        pageWaiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, Math.max(1, ms));
      pageWaiters.add(finish);
    });

  // Phase 1: wait briefly for async/delayed dropzone handlers (or presign -> PUT
  // handoffs) to start their correlated upload request.
  const startClock = Date.now();
  let startDeadline = startClock + initialStartWaitMs;
  while (!page.isClosed() && !hasAnyOutcome()) {
    if (hasCorrelated()) {
      startDeadline = Math.max(startDeadline, startClock + 400);
    }
    const remaining = startDeadline - Date.now();
    if (remaining <= 0) break;
    await waitForActivity(Math.min(remaining, 100));
  }
  if (page.isClosed() || !hasAnyOutcome()) return false;

  // Phase 2: wait for pending upload request(s) to settle, including a brief
  // presign -> carrier PUT handoff gap when a non-carrier mention resolves
  // before the follow-up storage PUT starts.
  const settleDeadline = Date.now() + maxWaitMs;
  let handoffDeadline: number | null = null;
  while (!page.isClosed()) {
    const remaining = settleDeadline - Date.now();
    if (remaining <= 0) break;
    if (isPending()) {
      handoffDeadline = null;
      await waitForActivity(Math.min(remaining, 150));
      continue;
    }
    if (!hasAnyOutcome() && hasCorrelated()) {
      handoffDeadline ??= Math.min(settleDeadline, Date.now() + 350);
      const handoffRemaining = handoffDeadline - Date.now();
      if (handoffRemaining <= 0) break;
      await waitForActivity(Math.min(handoffRemaining, 100));
      continue;
    }
    break;
  }
  if (!page.isClosed() && !isPending() && hasAnyOutcome()) {
    // Allow React/ATS dropzone state to commit the completed chip/status text.
    await new Promise((resolve) => setTimeout(resolve, 25));
    return true;
  }
  return false;
}

/** Adds the server's word to every file control a page read found. */
export function withAttachmentUploadOutcomes(
  page: Page,
  raw: RawApplyPage,
): RawApplyPage {
  if (!ledgers.has(page)) return raw;
  const uploads = [...(given.get(page)?.values() ?? [])].flatMap((file) => {
    const network = attachmentUploadOutcome(page, file);
    return network ? [{ fileName: file.name, network }] : [];
  });
  return {
    ...raw,
    ...(uploads.length ? { uploads } : {}),
    controls: raw.controls.map((control) => {
      if (!control.upload) return control;
      // The file Nestor gave this control, with its exact identity; an
      // emptied input is judged by it too.
      // A ref is a position in this read: a row the form inserts above the
      // field moves it (workday replica, candidate 5). The input still
      // holding exactly one file Nestor gave on this page, by name and size,
      // is that file. Nothing here says the server kept it.
      const files = [...(given.get(page)?.values() ?? [])];
      const held = files.filter(
        (file) =>
          file.name === control.upload?.fileName &&
          file.size === control.upload.fileSize,
      );
      // Name and size choose only when nothing else could be meant: one file
      // Nestor gave, held by one input on the page.
      const holders = raw.controls.filter(
        (other) =>
          other.upload?.fileName === control.upload?.fileName &&
          other.upload?.fileSize === control.upload?.fileSize,
      );
      const direct = given.get(page)?.get(controlHandle(control));
      const directMatches =
        direct &&
        (!control.upload.fileName ||
          (direct.name === control.upload.fileName &&
            direct.size === control.upload.fileSize));
      const mine =
        (directMatches ? direct : undefined) ??
        (held.length === 1 && holders.length === 1 ? held[0] : undefined);
      const shown = control.upload.fileName;
      const file =
        mine && (!shown || shown.toLowerCase() === mine.name.toLowerCase())
          ? mine
          : shown
            ? {
                name: shown,
                ...(control.upload.fileSize
                  ? { size: control.upload.fileSize }
                  : {}),
              }
            : undefined;
      const evidence = file ? attachmentUploadEvidence(page, file) : undefined;
      return {
        ...control,
        upload: {
          ...control.upload,
          ...(mine
            ? { selectedFileName: mine.name, selectedFileSize: mine.size }
            : {}),
          ...evidence,
        },
      };
    }),
  };
}
