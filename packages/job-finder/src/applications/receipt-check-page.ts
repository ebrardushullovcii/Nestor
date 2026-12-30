import { applicationIdentity } from "./application-identity";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import { applicationPageUrl, type ApplicationRow } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { readReceiptCheckHistory } from "./receipt-check-history";
import type { readReceiptCheckInputs } from "./receipt-check-inputs";

type BindReceiptCheckPageInput = {
  applications: ApplicationStore;
  row: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["row"];
  job: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckInputs>>,
    { completed: unknown }
  >["job"];
  earlierSend: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["earlierSend"];
  browser: BrowserSessionRuntime;
  identity: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["identity"];
  findLiveRetainedAttempt: (
    row: Pick<ApplicationRow, "id" | "attempt">,
    work: ReturnType<ApplicationStore["getWork"]>,
    maxAttempt?: number,
  ) => Promise<number | null>;
};

export function* bindReceiptCheckPage(state: BindReceiptCheckPageInput) {
  const {
    applications,
    row,
    job,
    earlierSend,
    browser,
    identity,
    findLiveRetainedAttempt,
  } = state;

  const work = applications.getWork(row.id);
  const target = applicationPageUrl(job);
  const origin = new URL(target).origin;
  const allowedOrigins = new Set([origin, new URL(job.url).origin]);
  const addAllowedOrigin = (rawUrl: string | null | undefined) => {
    if (!rawUrl) return;
    const parsed = URL.parse(rawUrl);
    if (
      parsed &&
      (parsed.protocol === "http:" || parsed.protocol === "https:")
    ) {
      allowedOrigins.add(parsed.origin);
    }
  };
  addAllowedOrigin(work?.reviewCard?.pageUrl);
  for (const send of earlierSend) {
    for (const entry of send.evidence) {
      addAllowedOrigin(entry.destination.origin);
    }
  }
  let retainedAttempt: number | null = (yield* waitFor(
    browser
      .hasApplicationPageBinding?.("target_site", identity.resultId)
      .catch(() => false),
  ))
    ? row.attempt
    : null;
  if (retainedAttempt === null && row.attempt > 1) {
    retainedAttempt = yield* waitFor(
      findLiveRetainedAttempt(row, work, row.attempt - 1),
    );
  }
  const retainedKey =
    retainedAttempt !== null
      ? applicationIdentity(row.id, retainedAttempt).resultId
      : identity.resultId;
  let usedRetainedPage = retainedAttempt !== null;
  let retainedUrl: string | undefined;
  if (usedRetainedPage && browser.readApplicationPageBinding) {
    try {
      retainedUrl =
        (yield* waitFor(
          browser.readApplicationPageBinding("target_site", retainedKey),
        ))?.url ?? undefined;
    } catch {
      // A native tab held or parked by the person (or detached/closed right
      // before the check) cannot be bound as an automation continuation page.
      // Fall back to a fresh read-only check tab so the employer portal and
      // signed-in mailbox can still be verified without touching the user's tab.
      usedRetainedPage = false;
    }
  }
  return {
    work,
    target,
    origin,
    allowedOrigins,
    addAllowedOrigin,
    retainedAttempt,
    retainedKey,
    usedRetainedPage,
    retainedUrl,
  };
}
