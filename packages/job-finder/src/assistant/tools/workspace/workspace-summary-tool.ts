import { assistantJobCounts } from "../../../resumes/resume-commands";
import { getAssistantSearchReadiness } from "../../prompt";
import {
  TRACKER_FILTER_LABEL,
  type TrackerFilterStatus,
} from "@nestor/contracts";
import { z } from "zod";
import { defineTool, json } from "../../turns/tool-kit";
import { readAssistantWorkState } from "../../run-progress/work-state";
import { assistantNeedsYouWorkload } from "../../run-progress/needs-you-workload";

export const getWorkspaceSummaryTool = defineTool({
  name: "get_workspace_summary",
  group: "workspace",
  description:
    "Overall progress in one read: jobs by stage, applications by status (each application is in exactly one), the running or last search and whether one can start, Needs you steps, interviews and reminders due in the next 14 days (overdue included), profile setup and saved Apply mode. needsYou counts steps (one per card, plus filled forms to send, sends to check and setup steps); applications.needs_you counts the applications those steps hold up. Use narrower reads only for one detail. Read list_sites for current site IDs, addresses and enabled counts. A resume is not required for searching.",
  parameters: json.object({}),
  input: z.object({}).passthrough(),
  label: () => "Reading your workspace",
  effect: "read",
  async execute(_input, context) {
    const { ports } = context;
    const [counts, search, tracker, needs, agenda, personal] =
      await Promise.all([
        ports.readCommand("stage_counts", {}),
        ports.readCommand("search_status", {}),
        ports.readCommand("list_applications", { limit: 1 }),
        ports.readCommand("needs_you_counts", {}),
        ports.readCommand("list_tracker_agenda", {
          days: SUMMARY_AGENDA_DAYS,
          limit: SUMMARY_AGENDA_LIMIT,
        }),
        ports.readPersonalState(),
      ]);
    // Raw open items by kind, parked ones included: several can sit behind
    // one card, so these never add up to the steps in `needsYou`.
    const needsYouItemsByKind = {
      question: needs.question,
      sign_in: needs.sign_in,
      captcha: needs.captcha,
      mfa: needs.mfa,
      other: needs.other,
    };
    const { workload, aiAccountSteps, summary } =
      assistantNeedsYouWorkload(needs);
    const needsYou = workload.total;
    const applicationStatuses = Object.entries(tracker.counts)
      .filter(([, count]) => count > 0)
      .map(
        ([status, count]) =>
          `${count} ${TRACKER_FILTER_LABEL[status as TrackerFilterStatus]}`,
      );
    return {
      summary: [
        `Jobs: ${counts.found} found, ${counts.hidden} hidden, ${counts.shortlisted + counts.resume} shortlisted, ${counts.resume} approved, ${counts.applied} applied.`,
        `Applications: ${applicationStatuses.length ? applicationStatuses.join(", ") : "none yet"}.`,
        `Needs you: ${summary}.`,
        `Interviews and reminders due in ${SUMMARY_AGENDA_DAYS} days: ${agenda.length >= SUMMARY_AGENDA_LIMIT ? `${SUMMARY_AGENDA_LIMIT}+ (list_tracker_agenda for all)` : agenda.length}.`,
      ].join(" "),
      data: {
        jobs: assistantJobCounts(counts),
        search: { ...search, ...getAssistantSearchReadiness(personal) },
        applications: tracker.counts,
        profile: {
          setup: personal.profileSetupState.status,
          name: personal.profile.fullName,
        },
        applyMode: personal.settings.applicationAutomationMode,
        needsYou,
        needsYouItemsByKind,
        needsYouWorkload: workload,
        aiAccountSteps,
        siteProfileSteps: needs.siteProfileSteps ?? [],
        upcoming: agenda,
        ...readAssistantWorkState(ports, personal),
      },
    };
  },
});

const SUMMARY_AGENDA_DAYS = 14;

const SUMMARY_AGENDA_LIMIT = 5;
