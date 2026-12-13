import type { z } from "zod";
import type { AppCommandDefinition } from "./app-commands";
import {
  ApplyJobsInputSchema,
  ApplicationListQuerySchema,
  ApplicationTargetSchema,
  ApplicationsForJobsInputSchema,
  type ApplyJobsResult,
  type ApplicationListPage,
  type ApplicationRow,
  type ApplicationDetails,
  type ApplicationResumeActionResult,
  type OpenApplicationResult,
} from "./applications";

/** Apply's work records are separate from the Applications tracker. */
export const APPLICATION_COMMANDS = {
  apply_to_jobs: {
    effect: "external",
    description:
      "Queues shortlisted jobs whose resume is apply-ready: Original, Light and Tailored work with or without approval (and can prepare on demand when writeResumesOnShortlist is off), while Aggressive resumes require the person's explicit approval of the exact outgoing draft before Apply can queue or send them. Accepts one job, selected/page ids, or all matching a To review (stage=shortlisted) or Approved (stage=resume) filter except exclusions. Jobs whose resume is still writing, failed, or an unapproved Aggressive draft are counted as notReady and listed in skipped. Returns immediately; queued, filled and sent differ. Record the person's instruction first. Fill in for me leaves Send to the person; Send for me permits sending, through the same durable send ledger as the screen. Existing queued, prepared or sent work is never duplicated or upgraded.",
    input: ApplyJobsInputSchema,
  },
  list_application_work: {
    effect: "read",
    description:
      "One page of Apply work: queued, running, needs_you, ready (filled; not sent), submitted, stopped or failed. Use list_applications for tracker statuses. Pass nextCursor back as cursor.",
    input: ApplicationListQuerySchema,
  },
  applications_for_jobs: {
    effect: "read",
    description:
      "The Apply work records for these numeric job ids. Their id is an application work id, used by get_application_details, open_application, stop_application and send_application.",
    input: ApplicationsForJobsInputSchema,
  },
  get_application_details: {
    effect: "read",
    description:
      "One Apply work id: progress, blocker, what was filled in or sent, attached resume and the site's actual submission receipt. A tracker status is not proof of sending.",
    input: ApplicationTargetSchema,
  },
  open_application_resume: {
    effect: "local_write",
    description: "Open the archived PDF attached to this application work id in the default PDF viewer.",
    input: ApplicationTargetSchema,
  },
  reveal_application_resume: {
    effect: "local_write",
    description: "Show the archived PDF attached to this application work id in its folder.",
    input: ApplicationTargetSchema,
  },
  open_application: {
    effect: "local_write",
    description:
      "Shows the retained application page, or opens its URL when the earlier page is gone. Never prepares, sends or changes its saved mode. Returns {opened, retained}; a fresh URL is not the prepared form.",
    input: ApplicationTargetSchema,
  },
  stop_application: {
    effect: "local_write",
    description:
      "Stops one queued, running, ready or needs_you application work id and closes its tab. Sent applications remain sent. Retry a stopped job with Apply; stop cannot unsend.",
    input: ApplicationTargetSchema,
  },
  send_application: {
    effect: "external",
    description:
      "Sends one already-filled, ready application work id through the durable send ledger. Record the person's explicit send instruction first; never change settings to authorize it. True means the site confirmed submission. False requires checking get_application_details; never blindly retry an uncertain send.",
    input: ApplicationTargetSchema,
  },
} as const satisfies Record<string, AppCommandDefinition>;

export type ApplicationCommandName = keyof typeof APPLICATION_COMMANDS;
export type ApplicationCommandInput<K extends ApplicationCommandName> = z.input<
  (typeof APPLICATION_COMMANDS)[K]["input"]
>;
export interface ApplicationCommandOutputs {
  apply_to_jobs: ApplyJobsResult;
  list_application_work: ApplicationListPage;
  applications_for_jobs: ApplicationRow[];
  get_application_details: ApplicationDetails | null;
  open_application_resume: ApplicationResumeActionResult;
  reveal_application_resume: ApplicationResumeActionResult;
  open_application: OpenApplicationResult;
  stop_application: boolean;
  send_application: boolean;
}
