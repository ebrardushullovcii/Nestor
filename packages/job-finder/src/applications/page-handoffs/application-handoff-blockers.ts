import type { ApplyAgentResult } from "@nestor/browser-agent";
import type {
  ApplicationAttemptProgress,
  ApplicationRow,
  ApplyExecutionResult,
  JobDetail,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import { sanitizeReopenUrl } from "@nestor/core/run-trace";
import { handoffEntryUrl } from "./application-handoff-entry";
import { accessKind } from "../run/application-access-kind";
import type { createFormProgress } from "../attempts/application-attempt-state";

export function readApplicationHandoffBlockers(state: {
  prepared: ApplyAgentResult | null;
  result: ApplyExecutionResult;
}) {
  const { prepared, result } = state;

  const steps = (prepared?.pauses ?? []).flatMap((pause) => {
    const kind = accessKind(pause.blocker);
    return kind
      ? [
          {
            kind,
            instructions: pause.summary,
            // A blocked embedded tab needs an external handoff. Companion
            // is already in the person's browser, on the exact form.
            // Keep its tab, current step and Continue binding together.
            ownBrowser:
              pause.blocker?.code === "browser_blocked" &&
              !result.companionBrowserId,
          },
        ]
      : [];
  });
  const ownBrowser = steps.find((step) => step.ownBrowser);
  const step = ownBrowser ?? steps[0];
  return { steps, ownBrowser, step };
}

type RecordApplicationHandoffBlockerInput = {
  step:
    | {
        kind: "sign_in" | "other" | "captcha" | "mfa";
        instructions: string;
        ownBrowser: boolean;
      }
    | undefined;
  prepared: ApplyAgentResult | null;
  result: ApplyExecutionResult;
  target: string;
  snapshot:
    | NonNullable<ApplicationAttemptProgress["sends"]>[number]
    | undefined;
  ownBrowser:
    | {
        kind: "sign_in" | "other" | "captcha" | "mfa";
        instructions: string;
        ownBrowser: boolean;
      }
    | undefined;
  formProgress: ReturnType<typeof createFormProgress>;
  job: JobDetail;
  jobs: JobStore;
  applications: ApplicationStore;
  row: ApplicationRow;
  steps: NonNullable<
    ReturnType<typeof readApplicationHandoffBlockers>
  >["steps"];
};

export function recordApplicationHandoffBlocker(
  state: RecordApplicationHandoffBlockerInput,
) {
  const {
    step,
    prepared,
    result,
    target,
    snapshot,
    ownBrowser,
    job,
    jobs,
    applications,
    row,
    steps,
  } = state;

  if (step) {
    const observedUrl = prepared?.finalUrl ?? result.replay.lastUrl ?? target;
    function readHandoffOriginCandidates() {
      const rawFinalUrl = prepared?.finalUrl ?? result.replay.lastUrl;
      const rawEntryUrl = prepared?.handoffEntryUrl ?? null;
      const targetOrigin = URL.parse(target)?.origin ?? null;
      const finalOrigin = URL.parse(rawFinalUrl ?? "")?.origin ?? null;
      const entryOrigin = URL.parse(rawEntryUrl ?? "")?.origin ?? null;
      function readRecordedHandoffOrigin() {
        return URL.parse(snapshot?.observation.pageUrl ?? "")?.origin ?? null;
      }
      const snapshotOrigin = readRecordedHandoffOrigin();
      function pickHandoffEmployerOrigin() {
        return Boolean(
          ((finalOrigin && targetOrigin && finalOrigin !== targetOrigin) ||
            (entryOrigin && targetOrigin && entryOrigin !== targetOrigin)) &&
          (!snapshotOrigin || snapshotOrigin === targetOrigin),
        );
      }
      const preferEmployerCandidates = pickHandoffEmployerOrigin();
      const ownBrowserUrlCandidates = preferEmployerCandidates
        ? [rawFinalUrl, rawEntryUrl, snapshot?.observation.pageUrl]
        : [snapshot?.observation.pageUrl, rawFinalUrl, rawEntryUrl];

      return { rawEntryUrl, ownBrowserUrlCandidates };
    }
    const { rawEntryUrl, ownBrowserUrlCandidates } =
      readHandoffOriginCandidates();
    const formUrl =
      prepared?.finalUrl && prepared.finalUrl !== target
        ? prepared.finalUrl
        : (result.replay.lastUrl ?? observedUrl);
    function resolveHandoffPageUrl() {
      return step!.kind === "captcha"
        ? handoffEntryUrl(
            target,
            ownBrowser
              ? ownBrowserUrlCandidates
              : [formUrl, rawEntryUrl, state.formProgress.review?.pageUrl],
            job.url,
          )
        : step!.kind === "other"
          ? (sanitizeReopenUrl(observedUrl) ?? sanitizeReopenUrl(target))
          : null;
    }
    const pageUrl = resolveHandoffPageUrl();
    jobs.transaction(() => {
      applications.needsYou.request({
        applicationId: row.id,
        attempt: row.attempt,
        fieldKey: "site_access",
        kind: step.kind,
        key: "site_access",
        scope: {
          siteOrigin: new URL(
            pageUrl ?? sanitizeReopenUrl(observedUrl) ?? target,
          ).origin,
        },
        // Request and tab IDs belong in command history, not in the
        // instructions the person sees on a site handoff.
        prompt:
          ownBrowser?.instructions ??
          steps.map((entry) => entry.instructions).join("\n\n"),
        input: "text",
        options: [],
        ...(ownBrowser && pageUrl ? { blockedUrl: pageUrl } : {}),
        ...(pageUrl ? { pageUrl } : {}),
      });
      if (ownBrowser)
        applications.block(row.id, row.attempt, ownBrowser.instructions);
    });
  }
}
