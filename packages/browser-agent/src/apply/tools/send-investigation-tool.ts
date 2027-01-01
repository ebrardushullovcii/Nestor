import {
  isVerificationMailboxUrl,
  sanitizeRecordedUrl,
} from "@nestor/core/run-trace";
import { parseToolArguments, type AgentLoopTool } from "@nestor/agent-runtime";
import {
  ApplicationSendInvestigationSchema,
  SubmissionEvidenceDestinationSchema,
} from "@nestor/contracts";
import type { ApplyRun } from "../run/apply-run";
import { isTrackedEmployerAuxTab } from "../tabs/helper-tabs";
import { saveProgress } from "../observing/save-progress";
import { saveInvestigation } from "../sends/report-page";
import { auxiliaryTab } from "../../page/page-view";

/** Where the model looked to find out what became of a send. */
export function createSendInvestigationTool(run: ApplyRun): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "record_send_investigation",
        description:
          "Record each source while viewing it, before changing pages. Use unavailable only when you cannot access the source. A readable page that reports pending, syncing or unknown status is inconclusive. Use no_receipt_observed for an empty search. A receipt must identify this posting. Record only the channel and result.",
        parameters: {
          type: "object",
          properties: {
            channel: { type: "string", enum: ["mailbox", "employer_site"] },
            result: {
              type: "string",
              enum: [
                "receipt_observed",
                "no_receipt_observed",
                "inconclusive",
                "unavailable",
              ],
            },
          },
          required: ["channel", "result"],
          additionalProperties: false,
        },
      },
    },
    execute: (raw) => {
      const parsed = ApplicationSendInvestigationSchema.omit({
        observedPage: true,
      })
        .extend({
          channel: ApplicationSendInvestigationSchema.shape.channel.exclude([
            "auxiliary_tab",
          ]),
          result: ApplicationSendInvestigationSchema.shape.result.exclude([
            "visited",
          ]),
        })
        .safeParse(parseToolArguments(raw));
      if (!parsed.success)
        return Promise.resolve({
          kind: "ok",
          status: "failed",
          content: parsed.error.message,
        });
      // Investigation calls can arrive after a tab switch or a redirect.
      // A primary tab may also be showing private mail. Keep the model's
      // result, but attribute a path only to the bound application origin.
      const tab = auxiliaryTab(run.page);
      const applicationOrigin =
        run.input.application.applicationOrigin ??
        URL.parse(run.input.application.startingUrl)?.origin;
      const allowedEmployerOrigins = new Set<string>(
        [
          applicationOrigin,
          ...run.config.authority.allowedOrigins.map(
            (origin) => URL.parse(origin)?.origin ?? origin,
          ),
          ...[...run.observedEmployerUrls].map(
            (entry) => URL.parse(entry)?.origin,
          ),
        ].filter((origin): origin is string => Boolean(origin)),
      );
      const pageOrigin = run.page?.url
        ? URL.parse(run.page.url)?.origin
        : undefined;
      const url =
        run.receiptOnly &&
        run.page &&
        parsed.data.channel === "employer_site" &&
        parsed.data.result !== "unavailable" &&
        pageOrigin &&
        allowedEmployerOrigins.has(pageOrigin) &&
        run.page.url &&
        !isVerificationMailboxUrl(run.page.url) &&
        (!tab || isTrackedEmployerAuxTab(run, run.page, tab.id))
          ? sanitizeRecordedUrl(run.page.url)
          : null;
      const observed = url ? new URL(url) : null;
      const observedPage =
        observed &&
        SubmissionEvidenceDestinationSchema.safeParse({
          origin: observed.origin,
          safePath: observed.pathname,
        });
      saveInvestigation(run, {
        ...parsed.data,
        ...(observedPage?.success ? { observedPage: observedPage.data } : {}),
      });
      saveProgress(run, run.page);
      return Promise.resolve({
        kind: "ok",
        content:
          "Recorded the posting receipt check without mailbox content. This does not settle a send: record each sendCallId's outcome with record_send_outcome.",
      });
    },
  };
}
