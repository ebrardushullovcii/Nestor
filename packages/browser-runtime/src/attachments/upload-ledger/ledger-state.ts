import type { Page, Request } from "playwright";

/**
 * What the site's own server said about each file sent from a page.
 *
 * A file input holding a file, or a chip showing its name, says nothing about
 * whether the upload reached the site: async widgets show the name the moment
 * a file is picked. The requests around the file do:
 *
 * - a carrier sends the file itself: a multipart body that names it, or a raw
 *   body of its size (a presigned storage PUT);
 * - a mention is a JSON or form request that names the file (a presign, a
 *   register, an autosave, telemetry);
 * - a linked request carries a key, id or URL that an earlier answer about
 *   the file handed out (the storage PUT to a presigned URL, the confirm that
 *   registers the uploaded key).
 *
 * Outcomes are ordered by when they completed. Only a carrier that got
 * through proves the file arrived, and only while no refusal came after it:
 * a carrier refusal stands until a later carrier succeeds. After storage
 * accepts the file, follow-up requests need their own upload refusal. A
 * mention or linked request that succeeds proves nothing (an autosave naming
 * the file, or a confirm after the storage refused it). A carrier got
 * through only when the shared mutation-response check judged it "accepted":
 * the fence's upload permit for that exact request plus a storage receipt.
 * "Unconfirmed" is not attached. A carrier Nestor's own fence held back
 * (including one whose redirect would have left its endpoint) never counts.
 *
 * Known gaps, on the eval as such: chunked or resumable uploads (tus and
 * similar), uploads that started before the page was watched, and a page
 * that reloaded after the upload.
 */
export interface UploadRecord {
  /** The order its answer arrived in; null while it waits. */
  completedAt: number | null;
  sequence?: number;
  request?: Request;
  httpStatus?: number;
  carriesFile: boolean;
  /** Carrier: the file names its multipart body gives. */
  names: readonly string[];
  /** Carrier: the raw body's size. */
  size: number | null;
  /** Mention: the request body, lowercased. */
  text: string;
  url: string;
  endpoint: string;
  /** Keys, ids and URLs a successful answer handed out. */
  tokens: string[];
  status: "pending" | "accepted" | "rejected" | "unconfirmed";
  /** Body of a nominally successful follow-up that reported an error. */
  refusalBody?: unknown;
  /** Held back by Nestor's own fence; the site never saw it. */
  blocked: boolean;
  /** Cancelled by navigation/page unload (`net::ERR_ABORTED`), not refused by the server. */
  aborted?: boolean;
  /**
   * The exact file the fence's upload permit let this request carry. A
   * request with one is a carrier whatever its content type.
   */
  identity: FileIdentity | null;
  guardRefusal?: string;
}

export interface FileIdentity {
  field: string | null;
  name: string;
  size: number;
  sha256?: string;
  startedAfter?: number;
  /** Main-frame URL-commit epoch (`framenavigated`, including pushState). */
  navigationEpoch?: number;
}

export const ledgers = new WeakMap<Page, UploadRecord[]>();

export const settleWaiters = new WeakMap<Page, Set<() => void>>();

export const mainFrameNavEpoch = new WeakMap<Page, number>();

export function notifyUploadActivity(page: Page): void {
  const waiters = settleWaiters.get(page);
  if (!waiters?.size) return;
  for (const wake of [...waiters]) wake();
}

/**
 * The file Nestor gave each file control, by the control's handle. Some
 * widgets empty the input the moment they take the file (and send it
 * themselves), so a later read of the input cannot say which file it was.
 */
export const given = new WeakMap<Page, Map<string, FileIdentity>>();

/** Answers in the order they arrived; milliseconds tie too often. */
/** One running order for everything sent and one for everything answered. */
export const order = { sent: 0, answered: 0 };
