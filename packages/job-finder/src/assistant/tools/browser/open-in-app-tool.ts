import type { AssistantToolContext } from "../../turns/tool-kit";
import {
  AssistantJobViewSchema,
  AssistantNeedsViewSchema,
  AssistantTrackerViewSchema,
  JOB_FINDER_SETTINGS_SECTION_IDS,
  JobFinderSettingsSectionSchema,
  RESUME_VIEW_MODES,
  ResumeViewModeSchema,
  JobIdSchema,
  JobDetailSchema,
  type JobStage,
} from "@nestor/contracts";
import { z } from "zod";
import { AssistantToolError, defineTool, json } from "../../turns/tool-kit";

const APP_ROUTES = {
  home: "/job-finder/home",
  profile: "/job-finder/profile",
  find_jobs: "/job-finder/discovery",
  shortlisted: "/job-finder/review-queue",
  applications: "/job-finder/applications",
  needs_you: "/job-finder/actions",
  settings: "/job-finder/settings",
} as const;

const SCREEN_NAMES: Record<keyof typeof APP_ROUTES, string> = {
  home: "Home",
  profile: "Profile",
  find_jobs: "Find jobs",
  shortlisted: "Shortlisted",
  applications: "Applications",
  needs_you: "Needs you",
  settings: "Settings",
};

const JOB_STAGE_SCREEN: Record<JobStage, string> = {
  found: "Find jobs",
  hidden: "Find jobs (Hidden)",
  shortlisted: "Shortlisted",
  resume: "Shortlisted (Approved)",
  applied: "Applications",
};

const OpenInAppInputSchema = z
  .object({
    screen: z
      .enum(Object.keys(APP_ROUTES) as [keyof typeof APP_ROUTES])
      .optional(),
    jobId: JobIdSchema.optional(),
    applicationView: AssistantTrackerViewSchema.optional(),
    resume: z.boolean().optional(),
    resumeMode: ResumeViewModeSchema.optional(),
    settingsSection: JobFinderSettingsSectionSchema.optional(),
    needsView: AssistantNeedsViewSchema.optional(),
    view: AssistantJobViewSchema.optional(),
    section: z
      .enum([
        "basics",
        "experience",
        "background",
        "preferences",
        "sources",
        "files",
      ])
      .optional(),
  })
  .strict();

type OpenInAppInput = z.output<typeof OpenInAppInputSchema>;
type JobView = z.output<typeof AssistantJobViewSchema>;

export const openInAppTool = defineTool({
  name: "open_in_app",
  group: "workspace",
  description:
    "Opens a record when asked to see it or what was sent (applications: jobId). Status and count questions are answered from reads, in place. For a question about where to find a field in the current section, describe where it is without reopening the section. Always call on explicit destination requests even if the send-time snapshot matches. Omit view, applicationView and needsView unless asked to change filters, layout or selection.",
  parameters: json.object({
    screen: json.enumOf(Object.keys(APP_ROUTES)),
    jobId: json.number("Stored job id (opens its resume when resume is true)."),
    applicationView: json.looseObject(
      "Applications view: statuses, text, tag, due, quietForDays, sort (recent/applied/next), selectedIds (<=50), all (selectedIds=exceptions), layout (list/board), density (compact/comfortable), columns (status/since/applied/next/tags).",
    ),
    resume: json.boolean(),
    resumeMode: json.enumOf(
      RESUME_VIEW_MODES,
      "Read or edit resume (requires resume=true and jobId).",
    ),
    settingsSection: json.enumOf(
      JOB_FINDER_SETTINGS_SECTION_IDS,
      "Settings section (application-defaults=Resumes, application-authority=Applying).",
    ),
    needsView: json.looseObject(
      "Needs you view: tab (tasks/saved), kind (question/sign_in/captcha/mfa/other|null), text, focusId, selectedIds (<=50), all (selectedIds=exceptions).",
    ),
    view: json.looseObject(
      "Find jobs/Shortlisted view: stage, text, minFit/sort (Find jobs), selectedIds (<=50), all (selectedIds=exceptions).",
    ),
    section: json.enumOf(
      ["basics", "experience", "background", "preferences", "sources", "files"],
      "Profile tab (languages in background).",
    ),
  }),
  input: OpenInAppInputSchema,
  label: () => "Opening it in the app",
  effect: "read",
  async execute(input, context) {
    const { session, ports } = context;
    checkRequestedDestination(input);
    let screen = input.screen ?? (input.resume ? "shortlisted" : undefined);
    let jobView: z.infer<typeof AssistantJobViewSchema> | undefined;
    let applicationView = input.applicationView;
    const getJob = ports.commands?.find(
      (command) => command.name === "get_job",
    );
    if (input.jobId) {
      if (!screen && getJob) {
        const result = await getJob.execute({ id: input.jobId }, context);
        screen = inferredJobScreen(result.data);
      }
      screen ??= "find_jobs";
      if (screen === "applications") {
        const getApplication = ports.commands?.find(
          (command) => command.name === "get_application",
        );
        if (
          !getApplication ||
          (await getApplication.execute({ jobId: input.jobId }, context))
            .data === null
        )
          throw new AssistantToolError(
            "not_found",
            "That job is not in Applications.",
          );
        applicationView ??= {
          statuses: [],
          text: "",
          tag: null,
          due: false,
          quietForDays: null,
        };
      } else {
        if (screen !== "find_jobs" && screen !== "shortlisted")
          throw new AssistantToolError(
            "invalid_input",
            "Choose the job's list screen.",
          );
        if (getJob) {
          const result = await getJob.execute({ id: input.jobId }, context);
          const job = parseExistingJob(result.data);
          jobView = viewForJobScreen(job, screen, input.resume);
        }
      }
    }
    checkResolvedDestination(input, screen);
    const route = navigationRoute(input, { screen, jobView, applicationView });
    const editor = session.context?.editor;
    const leavesUnsavedProfile =
      editor?.editor === "profile" &&
      editor.dirtyFields.length > 0 &&
      new URL(route, "https://nestor.local").pathname !== APP_ROUTES.profile;
    const display = await session.openInApp(route);
    return navigationResult(
      route,
      display,
      leavesUnsavedProfile,
      input.section !== undefined,
    );
  },
});

function checkRequestedDestination(input: OpenInAppInput) {
  if (input.resumeMode && (!input.resume || !input.jobId))
    throw new AssistantToolError(
      "invalid_input",
      "A resume mode requires resume=true and its jobId.",
    );
  if (input.settingsSection && input.screen !== "settings")
    throw new AssistantToolError(
      "invalid_input",
      "A Settings section requires screen settings.",
    );
  if (
    input.needsView &&
    (input.screen !== "needs_you" || input.jobId || input.resume)
  )
    throw new AssistantToolError(
      "invalid_input",
      "A Needs you view requires screen needs_you and task or saved-answer IDs in needsView.",
    );
  if (input.resume && input.screen && input.screen !== "shortlisted")
    throw new AssistantToolError(
      "invalid_input",
      `Nothing was opened. Resumes are shown only in Shortlisted, so ${SCREEN_NAMES[input.screen]} cannot show one; a job outside Shortlisted has no resume to open.`,
    );
}

function checkResolvedDestination(
  input: OpenInAppInput,
  screen: OpenInAppInput["screen"],
) {
  if (input.resume && screen !== "shortlisted")
    throw new AssistantToolError(
      "invalid_input",
      `Nothing was opened. Resumes are shown only in Shortlisted; this job is in ${SCREEN_NAMES[screen ?? "home"]} and has no resume to open.`,
    );
  if (input.applicationView && input.screen !== "applications")
    throw new AssistantToolError(
      "invalid_input",
      "Application filters require screen applications.",
    );
  if (input.section && input.screen !== "profile")
    throw new AssistantToolError(
      "invalid_input",
      "A Profile tab requires screen profile.",
    );
  if (
    input.view &&
    input.screen !== "find_jobs" &&
    input.screen !== "shortlisted"
  )
    throw new AssistantToolError(
      "invalid_input",
      "Job filters and selection require Find jobs or Shortlisted.",
    );
  checkJobView(input);
}

function checkJobView(input: OpenInAppInput) {
  if (input.view && input.jobId)
    throw new AssistantToolError(
      "invalid_input",
      "Open a job or change the list's filters and selection in separate calls.",
    );
  if (
    input.view &&
    input.screen === "shortlisted" &&
    ((input.view.stage &&
      !["shortlisted", "resume"].includes(input.view.stage)) ||
      input.view.minFit !== undefined ||
      input.view.sort !== undefined)
  )
    throw new AssistantToolError(
      "invalid_input",
      "Shortlisted supports its shortlisted/resume stage, text filter and selection.",
    );
  if (
    input.view?.stage &&
    input.screen === "find_jobs" &&
    !["found", "hidden", "shortlisted"].includes(input.view.stage)
  )
    throw new AssistantToolError(
      "invalid_input",
      "Find jobs shows found, hidden or shortlisted jobs.",
    );
}

function viewForJobScreen(
  job: z.output<typeof JobDetailSchema>,
  screen: "find_jobs" | "shortlisted",
  showResume: boolean | undefined,
) {
  const stages =
    screen === "shortlisted"
      ? ["shortlisted", "resume"]
      : ["found", "hidden", "shortlisted"];
  if (!stages.includes(job.stage))
    throw new AssistantToolError(
      "invalid_input",
      `Nothing was opened. ${job.title} at ${job.company} is in ${JOB_STAGE_SCREEN[job.stage]} (stage ${job.stage}), not ${SCREEN_NAMES[screen]}.${showResume ? " Only Shortlisted jobs have resumes, so it has no resume to open." : ""} Opening it on its own screen is a separate navigation the person may not have asked for.`,
    );
  return {
    stage: job.stage,
    text: "",
    ...(screen === "shortlisted" ? {} : { minFit: null }),
  };
}

function navigationRoute(
  input: OpenInAppInput,
  {
    screen,
    jobView,
    applicationView,
  }: {
    screen: OpenInAppInput["screen"];
    jobView: JobView | undefined;
    applicationView: OpenInAppInput["applicationView"];
  },
) {
  let route = input.jobId
    ? screen === "applications"
      ? `/job-finder/applications?jobId=${input.jobId}`
      : screen === "shortlisted"
        ? `/job-finder/review-queue?jobId=${input.jobId}`
        : `/job-finder/discovery?job=${input.jobId}`
    : input.screen === "profile" && input.section
      ? `${APP_ROUTES.profile}?section=${input.section}`
      : APP_ROUTES[input.screen ?? "home"];
  if (applicationView) {
    const destination = new URL(route, "https://nestor.local");
    destination.searchParams.set(
      "applications",
      JSON.stringify(applicationView),
    );
    route = `${destination.pathname}${destination.search}`;
  }
  const view = input.view ?? jobView;
  if (input.needsView) {
    const destination = new URL(route, "https://nestor.local");
    destination.searchParams.set("needs", JSON.stringify(input.needsView));
    route = `${destination.pathname}${destination.search}`;
  }
  if (view) {
    const destination = new URL(route, "https://nestor.local");
    destination.searchParams.set("jobs", JSON.stringify(view));
    route = `${destination.pathname}${destination.search}`;
  }
  if (input.resumeMode) {
    const destination = new URL(route, "https://nestor.local");
    destination.searchParams.set("resumeMode", input.resumeMode);
    route = `${destination.pathname}${destination.search}`;
  }
  if (input.settingsSection) route += `#settings-${input.settingsSection}`;
  return route;
}

function navigationResult(
  route: string,
  display: Awaited<ReturnType<AssistantToolContext["session"]["openInApp"]>>,
  leavesUnsavedProfile: boolean,
  showsProfileTab: boolean,
) {
  const previewNote = display?.rowPreview?.length
    ? " The named rows in rowPreview are a sample from this view, not a selection or a total."
    : showsProfileTab
      ? " The whole tab is shown: no record in it was opened, focused or filtered, so name the record for the person to open."
      : "";
  const reason = (display?.reason ?? "no renderer acknowledgment").replace(
    /[.\s]+$/u,
    "",
  );
  return {
    summary:
      display?.status === "displayed"
        ? (display.reason ??
            `The renderer confirms ${display.displayedRoute}${display.section ? ` (${display.section})` : ""} is displayed with no covering overlay.`) +
          previewNote
        : `Navigation was not confirmed: ${reason}. Do not claim the destination is visible.` +
          (leavesUnsavedProfile && display?.overlay === "dialog"
            ? " This request left Profile while it had unsaved edits, so the app is now showing the person a dialog asking whether to discard them. Nothing is discarded unless they choose to; tell them the dialog came from your navigation."
            : ""),
    data: { route, requested: true, display: display ?? null },
  };
}

function inferredJobScreen(data: unknown) {
  if (data === null)
    throw new AssistantToolError("not_found", "That job no longer exists.");
  const job = JobDetailSchema.parse(data);
  return job.stage === "applied"
    ? "applications"
    : ["shortlisted", "resume"].includes(job.stage)
      ? "shortlisted"
      : "find_jobs";
}

function parseExistingJob(data: unknown) {
  if (data === null)
    throw new AssistantToolError("not_found", "That job no longer exists.");
  return JobDetailSchema.parse(data);
}
