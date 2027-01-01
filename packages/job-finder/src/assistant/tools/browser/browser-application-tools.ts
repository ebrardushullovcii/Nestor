import { createApplyPageHands, createPageTools } from "@nestor/browser-agent";
import {
  applicationPageUrl,
  isWebPageUrl,
  type JobDetail,
  type JobPosting,
} from "@nestor/contracts";
import { z } from "zod";
import { AssistantToolError, defineTool, json } from "../../turns/tool-kit";
import { applicationIdentity } from "../../../applications/application-service";
import { TEMPLATE_HANDS } from "./browser-forwarded-tools";
import { Id, leaseFor, readPageTextWithLinks } from "./browser-page-access";

export const browserUseApplicationTool = defineTool({
  name: "browser_use_application",
  group: "browser",
  description:
    "Inspects the exact retained tab for a saved application, preserving fields and attachments. Never opens or reloads a copy. Use before discussing or editing a prepared form. If its tab cannot be identified, say so; do not claim recovery.",
  parameters: json.object({ jobId: json.string() }, ["jobId"]),
  input: z.object({ jobId: Id }),
  label: () => "Checking the prepared application",
  effect: "read",
  async execute(input, context) {
    const rows = await context.ports.readCommand("applications_for_jobs", {
      jobIds: [Number(input.jobId)],
    });
    const application = rows[0];
    // Forms that wait (ready, needs you) or were left (stopped, failed);
    // never one being filled or sent, nor one already sent.
    if (
      !application ||
      !["ready", "needs_you", "stopped", "failed"].includes(application.state)
    )
      throw new AssistantToolError(
        "refused",
        "This application has no prepared form to inspect.",
      );
    const raw = await context.ports.browser?.inspectApplication?.(
      applicationIdentity(application.id, application.attempt).resultId,
    );
    if (!raw)
      throw new AssistantToolError(
        "refused",
        "I cannot identify this application's retained tab. Nothing was opened or restored.",
      );
    context.session.assertCurrent();
    const observation = await createPageTools(
      createApplyPageHands({
        ...TEMPLATE_HANDS,
        readPage: () => Promise.resolve(raw),
      }),
      {},
    ).observe();
    return {
      summary: `Inspected the retained form at ${observation.url}. This was read-only: the tab was not shown, focused or taken over, and nothing was sent. Use open_application to show this exact form to the person. Report recovery only if its fields and attachment are present.`,
      data: observation,
    };
  },
});

export const applyHereTool = defineTool({
  name: "apply_here",
  group: "browser",
  description:
    "For 'apply on this link': reads the job on the current page, saves it (or finds it if already saved) and returns its job id. The application runs on this page's form, because the person picked it, even when the same job was saved from another site. Then record the person's instruction and call apply_to_jobs; the application service opens and fills the form in its own tab, and sends only if the instruction says so.",
  parameters: json.object({}),
  input: z.object({}).passthrough(),
  label: () => "Taking the job from this page",
  effect: "local_write",
  async execute(_input, context) {
    const lease = await leaseFor(context);
    const pageUrl = lease.currentUrl();
    const postings = await context.service.extractJobsFromPageText({
      pageText: await readPageTextWithLinks(lease),
      pageUrl,
      pageType: "job_detail",
      maxJobs: 1,
      signal: context.session.signal,
    });
    const posting = postings[0];
    if (!posting) {
      throw new AssistantToolError(
        "missing_information",
        "This page does not show one job. Open the job's own page first.",
      );
    }
    context.session.assertCurrent();
    const saved = await context.ports.savePageJobs({
      postings: [posting],
      pageUrl,
      applyOnThisPage: true,
      fullListingRead: true,
    });
    const jobId = saved.ids[0]?.toString();
    if (!jobId)
      throw new AssistantToolError("transient", "The job could not be saved.");
    await context.session.createResultSet({
      kind: "jobs",
      label: `This page: ${posting.title}`,
      itemIds: [jobId],
      source: "page_collection",
    });
    context.ports.publishWorkspaceUpdate();
    // Say where the application will really run: a page merged into a job
    // saved from another site applies on that job's own address.
    const job = await context.ports.readCommand("get_job", {
      id: Number(jobId),
    });
    return describeSavedPageJob(job, posting, {
      jobId,
      pageUrl,
      mergedIds: saved.merged,
    });
  },
});

function sameOrigin(left: string, right: string): boolean {
  try {
    const a = new URL(left);
    const b = new URL(right);
    return (
      a.origin === b.origin &&
      a.pathname.split("/")[1] === b.pathname.split("/")[1]
    );
  } catch {
    return false;
  }
}

function describeSavedPageJob(
  job: JobDetail | null,
  posting: JobPosting,
  {
    jobId,
    pageUrl,
    mergedIds,
  }: { jobId: string; pageUrl: string; mergedIds: readonly number[] },
) {
  const applicationUrl = job ? applicationPageUrl(job) : null;
  // An email apply link opens no page: the run starts on the listing.
  const emailLink =
    job?.applyUrl && !isWebPageUrl(job.applyUrl) ? job.applyUrl : null;
  const merged = mergedIds.includes(Number(jobId));
  const samePage =
    applicationUrl !== null && sameOrigin(applicationUrl, pageUrl);
  return {
    summary: [
      merged
        ? `This page is the same job as saved job ${jobId} (${job?.title ?? posting.title} at ${job?.company ?? posting.company}).`
        : `This page is ${posting.title} at ${posting.company}; saved as job ${jobId}.`,
      applicationUrl
        ? samePage
          ? `The application will run on this site (${applicationUrl}).`
          : `The application will run on ${applicationUrl}, not on this page (${pageUrl}).`
        : "The saved job has no application address.",
      ...(emailLink
        ? [
            `Its apply link is ${emailLink}, not a web page: the application opens on the listing and is sent by email.`,
          ]
        : []),
    ].join(" "),
    data: {
      jobId,
      title: job?.title ?? posting.title,
      company: job?.company ?? posting.company,
      mergedIntoExistingJob: merged,
      applicationUrl,
      ...(emailLink ? { applyLink: emailLink } : {}),
      applicationRunsOnThisPage: samePage,
    },
  };
}
