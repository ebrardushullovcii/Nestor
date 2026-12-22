import { assistantJobCounts } from "../../resumes/resume-commands";
import { getAssistantSearchReadiness } from "../prompt";
import type { AssistantTaskPlan } from "@nestor/contracts";
import {
  AssistantTaskPlanStepSchema,
  AssistantJobViewSchema,
  AssistantNeedsViewSchema,
  AssistantTrackerViewSchema,
  JOB_FINDER_SETTINGS_SECTION_IDS,
  JobFinderSettingsSectionSchema,
  RESUME_VIEW_MODES,
  ResumeViewModeSchema,
  JobIdSchema,
  JobDetailSchema,
  NonEmptyStringSchema,
  TRACKER_FILTER_LABEL,
  type ApplicationRow,
  type JobStage,
  type TrackerFilterStatus,
} from "@nestor/contracts";
import { z } from "zod";
import { AssistantToolError, defineTool, json } from "../tool-kit";
import { readAssistantWorkState } from "../work-state";
import { assistantNeedsYouWorkload } from "../needs-you-workload";
import { plural } from "./format";
import {
  followApplicationBatch,
  followApplications,
  followResumeWrites,
} from "../run-watch";

const Id = NonEmptyStringSchema.max(200);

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
/** Where a page sits in a stored list, stated plainly when it is empty. */
function pagePosition(cursor: number, count: number, total: number): string {
  if (total === 0) return "it has no items";
  if (count === 0)
    return `no items from position ${cursor + 1}; it has ${plural(total, "item")}, positions 1–${total}`;
  return `items ${cursor + 1}–${cursor + count} of ${total}`;
}

export const readResultTool = defineTool({
  name: "read_result",
  group: "workspace",
  description:
    "Page through a stable job list by resultSetId or a stored tool output by handle.",
  parameters: json.object({
    resultSetId: json.string(),
    handle: json.string(),
    cursor: json.number("Position to start from; 0 is the first item."),
    limit: json.number("At most 50."),
  }),
  input: z.object({
    resultSetId: Id.optional(),
    handle: Id.optional(),
    cursor: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(50).default(15),
  }),
  label: () => "Reading more results",
  effect: "read",
  async execute(input, { ports, session }) {
    if (input.handle) {
      const page = session.handles.read(
        input.handle,
        input.cursor,
        input.limit,
      );
      if (!page) {
        throw new AssistantToolError(
          "not_found",
          "That stored result has expired. Run the tool again.",
        );
      }
      return {
        summary: `${page.summary} (${pagePosition(input.cursor, page.items.length, page.total)}).`,
        data: { items: page.items, next: page.next },
      };
    }
    if (!input.resultSetId) {
      throw new AssistantToolError(
        "invalid_input",
        "Give a resultSetId or a handle.",
      );
    }
    const resultSet = await session.getResultSet(input.resultSetId);
    if (!resultSet) {
      const known = (await session.listResultSets())
        .slice(-8)
        .reverse()
        .map((set) => `${set.id} (${set.label}, ${set.itemIds.length})`);
      throw new AssistantToolError(
        "not_found",
        `No result set ${input.resultSetId} in this conversation. ${
          known.length
            ? `Result sets here, newest first: ${known.join("; ")}.`
            : "This conversation has no result sets yet."
        }`,
      );
    }
    const ids = resultSet.itemIds.slice(
      input.cursor,
      input.cursor + input.limit,
    );
    const items = await Promise.all(
      ids.map(async (id, offset) => {
        const position = input.cursor + offset + 1;
        if (!/^\d+$/u.test(id)) return { position, id, missing: true };
        const value =
          resultSet.kind === "applications"
            ? await ports.readCommand("get_application", { jobId: Number(id) })
            : await ports.readCommand("get_job", { id: Number(id) });
        return value ? { position, ...value } : { position, id, missing: true };
      }),
    );
    const next = input.cursor + ids.length;
    return {
      summary: `${resultSet.label}: ${pagePosition(input.cursor, ids.length, resultSet.itemIds.length)}.`,
      data: {
        items,
        next: next < resultSet.itemIds.length ? next : null,
        coverage: resultSet.coverage,
      },
    };
  },
});

export const searchConversationTool = defineTool({
  name: "search_conversation",
  group: "workspace",
  description:
    "Finds earlier messages in this conversation by words, including parts no longer in view. Use it before asking the person to repeat something.",
  parameters: json.object({ query: json.string() }, ["query"]),
  input: z.object({ query: z.string().trim().min(1).max(200) }),
  label: () => "Looking back through this conversation",
  effect: "read",
  async execute(input, { session }) {
    const results = await session.searchConversation(input.query, 12);
    return {
      summary:
        results.length === 0
          ? "No earlier message matches."
          : `${plural(results.length, "earlier message")} match.`,
      data: results,
    };
  },
});

const PlanInput = z.object({
  title: z.string().trim().min(1).max(200),
  steps: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(60).optional(),
        label: z.string().trim().min(1).max(300),
        status: AssistantTaskPlanStepSchema.shape.status.optional(),
        dependsOn: z.array(z.string().max(60)).max(10).optional(),
        note: z.string().max(600).optional(),
      }),
    )
    .min(1)
    .max(20),
});

export const updatePlanTool = defineTool({
  name: "update_plan",
  group: "workspace",
  description:
    "Keeps a checklist for multi-part work (several steps, or steps that wait on a background run). Send the whole list each time with each step's status: pending, running, waiting, done, failed, skipped. Steps that wait on a search or an application batch continue automatically when that run ends. Not needed for one-step requests.",
  parameters: json.object(
    {
      title: json.string(),
      steps: json.array(
        json.object(
          {
            id: json.string("Stable id, such as 'search' or 'shortlist'."),
            label: json.string(),
            status: json.enumOf([
              "pending",
              "running",
              "waiting",
              "done",
              "failed",
              "skipped",
            ]),
            dependsOn: json.ids(),
            note: json.string(),
          },
          ["label"],
        ),
      ),
    },
    ["title", "steps"],
  ),
  input: PlanInput,
  label: () => "Updating the checklist",
  effect: "local_write",
  async execute(input, { session }) {
    const existing = await session.plans.active();
    const now = session.now();
    const steps = input.steps.map((step, index) => {
      const id = step.id ?? `step_${index + 1}`;
      const previous = existing?.steps.find((candidate) => candidate.id === id);
      return AssistantTaskPlanStepSchema.parse({
        id,
        label: step.label,
        status: step.status ?? previous?.status ?? "pending",
        dependsOn: step.dependsOn ?? previous?.dependsOn ?? [],
        operationId: previous?.operationId ?? null,
        run: previous?.run ?? null,
        note: step.note ?? previous?.note ?? null,
      });
    });
    const allFinished = steps.every((step) =>
      ["done", "failed", "skipped", "cancelled"].includes(step.status),
    );
    const plan: AssistantTaskPlan = {
      id: existing?.id ?? session.createId("assistant_plan"),
      conversationId: session.conversationId,
      title: input.title,
      steps,
      grantId: existing?.grantId ?? null,
      sourceMessageId:
        existing?.sourceMessageId ?? session.sourceMessage?.id ?? null,
      status: allFinished ? "completed" : "active",
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await session.plans.save(plan);
    return {
      summary: `Checklist "${plan.title}": ${steps.filter((step) => step.status === "done").length} of ${steps.length} done.`,
      data: {
        planId: plan.id,
        steps: steps.map(({ id, status }) => ({ id, status })),
      },
    };
  },
});

const AskPersonItemSchema = z.object({
  question: z.string().trim().min(1),
  options: z.array(z.string().trim().min(1)).max(6).default([]),
  needsYouRequestId: Id.optional(),
});

export const askPersonTool = defineTool({
  name: "ask_person",
  group: "workspace",
  description:
    "Ask the person for a decision or fact only they can supply, with short options and optional needsYouRequestId. Pass `questions` when several waiting roles each need an inline card. Pauses the turn until reply.",
  parameters: json.object({
    question: json.string(),
    options: json.array(json.string(), "Up to 6 choices."),
    needsYouRequestId: json.string("Needs you request id."),
    questions: json.array(
      json.object(
        {
          question: json.string(),
          options: json.array(json.string()),
          needsYouRequestId: json.string(),
        },
        ["question"],
      ),
      "Multiple cards (up to 8).",
    ),
  }),
  input: z
    .object({
      question: z.string().trim().min(1).optional(),
      options: z.array(z.string().trim().min(1)).max(6).default([]),
      needsYouRequestId: Id.optional(),
      questions: z.array(AskPersonItemSchema).max(8).optional(),
    })
    .superRefine((value, ctx) => {
      if (!value.question && (!value.questions || value.questions.length === 0)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["question"],
          message: "Provide a question or at least one item in questions.",
        });
      }
    }),
  label: () => "Asking you a question",
  effect: "read",
  async execute(input, { session }) {
    const rawItems = [
      ...(input.question
        ? [
            {
              question: input.question,
              options: input.options,
              needsYouRequestId: input.needsYouRequestId,
            },
          ]
        : []),
      ...(input.questions ?? []),
    ];
    const seen = new Set<string>();
    const items = rawItems.filter((item) => {
      const reqId = item.needsYouRequestId?.trim();
      const key = reqId
        ? `req:${reqId}`
        : `prompt:${item.question.replace(/\s+/gu, " ").trim().toLowerCase()}|${JSON.stringify(item.options)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const questionIds: string[] = [];
    for (const item of items) {
      const id = await session.askQuestion(
        item.question,
        item.options,
        item.needsYouRequestId ?? null,
      );
      if (!questionIds.includes(id)) questionIds.push(id);
    }
    return {
      summary:
        questionIds.length > 1
          ? `${questionIds.length} questions are shown to the person; wait for their answer.`
          : "The question is shown to the person; wait for their answer.",
      data: { questionId: questionIds[0], questionIds },
      endTurn: { reason: "waiting_for_person" },
    };
  },
});

/**
 * Work the person started with a button (Search, Apply, a resume level) runs
 * outside this chat. When they ask to hear how it ends, or to act on its
 * result, the chat follows it the way it follows its own work: it continues
 * by itself when the work ends or needs the person. Following never starts,
 * changes or stops anything, and Stop in the chat leaves the work running.
 */
export const followWorkTool = defineTool({
  name: "follow_work",
  group: "workspace",
  description:
    "Follow background search, apply, or resume work started outside this chat so chat continues when it finishes or needs the person. Never starts, changes, or stops work.",
  parameters: json.object({
    search: json.boolean("Follow running search."),
    jobIds: json.array({ type: "integer" }, "Job ids to follow."),
  }),
  input: z.object({
    search: z.boolean().nullable().optional(),
    jobIds: z.array(JobIdSchema).nullable().optional(),
  }),
  label: () => "Following work in progress",
  effect: "read",
  async execute(input, { ports, session }) {
    const jobIds = [...new Set(input.jobIds ?? [])];
    if (!input.search && jobIds.length === 0)
      throw new AssistantToolError(
        "invalid_input",
        "Pass search true, jobIds, or both.",
      );
    const lines: string[] = [];
    const data: Record<string, unknown> = {};
    if (input.search) {
      const status = await ports.readCommand("search_status", {});
      const search = status.search;
      if (search?.state === "running") {
        await session.watchRun(
          { kind: "discovery", id: search.id, jobIds: [] },
          `The search the person started (${plural(search.sourcesTotal, "site")}), which they asked this chat to follow`,
          { follow: true },
        );
        lines.push(
          `Following the running search: ${search.sourcesDone} of ${plural(search.sourcesTotal, "site")} checked, ${plural(search.added, "new job")} so far. This chat continues with its results when it ends.`,
        );
        data.search = { followed: true, ...search };
      } else {
        lines.push(
          status.parked
            ? `No search is running: ${status.parked.message}`
            : `No search is running${search ? `; the last one is ${search.state}` : ""}, so there is nothing to follow.`,
        );
        data.search = { followed: false, ...(search ?? {}) };
      }
    }
    if (jobIds.length > 0) {
      const rows: ApplicationRow[] = [];
      for (let offset = 0; offset < jobIds.length; offset += 200)
        rows.push(
          ...(await ports.readCommand("applications_for_jobs", {
            jobIds: jobIds.slice(offset, offset + 200),
          })),
        );
      // What Apply itself is carrying: the working lane, as every screen reads it.
      const active = rows.filter((row) => row.status.lane === "working");
      const what =
        "The application the person started, which they asked this chat to follow";
      let followedApplications = 0;
      if (active.length > 0 && active.length <= 2) {
        followedApplications = (
          await followApplications(active, session, what, { follow: true })
        ).length;
      } else if (active.length > 2) {
        followedApplications =
          (
            await followApplicationBatch({
              jobIds: active.map((row) => row.jobId),
              session,
              what: "The Apply work the person started, which they asked this chat to follow",
              follow: true,
            })
          )?.trackedJobCount ?? 0;
      }
      const activeJobs = new Set(active.map((row) => row.jobId));
      const writing: number[] = [];
      const idle: number[] = [];
      const unreadable: number[] = [];
      const nonActiveJobIds = jobIds.filter((id) => !activeJobs.has(id));
      for (let offset = 0; offset < nonActiveJobIds.length; offset += 25) {
        const batch = await Promise.all(
          nonActiveJobIds.slice(offset, offset + 25).map(async (jobId) => {
            try {
              const entry = await ports.readCommand("get_resume", { jobId });
              return { ok: true as const, jobId, entry };
            } catch {
              return { ok: false as const, jobId };
            }
          }),
        );
        for (const result of batch) {
          if (!result.ok) {
            unreadable.push(result.jobId);
          } else if (
            result.entry?.resume &&
            (result.entry.resume.state === "queued" ||
              result.entry.resume.state === "writing")
          ) {
            writing.push(result.jobId);
          } else {
            idle.push(result.jobId);
          }
        }
      }
      const followedResumes = writing.length
        ? ((
            await followResumeWrites({
              jobIds: writing,
              session,
              what: "Resumes the person started writing, which they asked this chat to follow",
              follow: true,
            })
          )?.trackedJobCount ?? 0)
        : 0;
      if (followedApplications)
        lines.push(
          `Following ${plural(followedApplications, "application")} until ${followedApplications === 1 ? "it is" : "they are"} sent, ${followedApplications === 1 ? "fails" : "fail"} or ${followedApplications === 1 ? "needs" : "need"} the person.`,
        );
      if (followedResumes)
        lines.push(
          `Following ${plural(followedResumes, "resume")} being written until ${followedResumes === 1 ? "it is" : "they are"} ready.`,
        );
      if (idle.length)
        lines.push(
          `Nothing is running for ${plural(idle.length, "job")}; read get_application or get_resume for where ${idle.length === 1 ? "it stands" : "they stand"}.`,
        );
      if (unreadable.length)
        lines.push(
          `Could not read resume status for ${plural(unreadable.length, "job")}; read get_resume to check ${unreadable.length === 1 ? "it" : "them"}.`,
        );
      data.jobs = {
        followedApplications,
        followedResumes,
        notRunning: idle,
        ...(unreadable.length > 0 ? { unreadable } : {}),
        states: rows.map(({ jobId, state }) => ({ jobId, state })),
      };
    }
    return { summary: lines.join(" "), data };
  },
});

export const reportProgressTool = defineTool({
  name: "report_progress",
  group: "workspace",
  description:
    "Shows the person a short progress note while you keep working, only when there is something new to say (what you found, what is next). Not needed if you already write a sentence alongside your tool calls.",
  parameters: json.object({ text: json.string() }, ["text"]),
  input: z.object({ text: z.string().trim().min(1) }),
  label: () => "Noting progress",
  effect: "read",
  async execute(input, { session }) {
    await session.reportProgress(input.text);
    return { summary: "Shown." };
  },
});

export const reportMissingCapabilityTool = defineTool({
  name: "report_missing_capability",
  group: "workspace",
  description:
    "Records an action the person asked you to perform that none of your tools can do, so it can be added. This is a write, not a lookup. Never call for advice-only questions, privacy explanations, or when the person says not to change anything. Then tell the person plainly what you could not do; never claim it was done.",
  parameters: json.object({ description: json.string() }, ["description"]),
  input: z.object({ description: z.string().trim().min(1).max(1_000) }),
  label: () => "Noting something I cannot do yet",
  effect: "local_write",
  async execute(input, { session }) {
    await session.reportGap(input.description);
    return { summary: "Recorded." };
  },
});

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

export const openInAppTool = defineTool({
  name: "open_in_app",
  group: "workspace",
  description:
    "Opens a record when asked to see it or what was sent (applications: jobId). Status and count questions are answered from reads, in place. For a question about where to find a field in the current section, describe where it is without reopening the section. Always call on explicit destination requests even if the send-time snapshot matches. Omit view, applicationView and needsView unless asked to change filters, layout or selection.",
  parameters: json.object({
    screen: json.enumOf(Object.keys(APP_ROUTES)),
    jobId: json.number(
      "Stored job id (opens its resume when resume is true).",
    ),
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
  input: z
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
    .strict(),
  label: () => "Opening it in the app",
  effect: "read",
  async execute(input, context) {
    const { session, ports } = context;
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
    let screen = input.screen ?? (input.resume ? "shortlisted" : undefined);
    let jobView: z.infer<typeof AssistantJobViewSchema> | undefined;
    let applicationView = input.applicationView;
    const getJob = ports.commands?.find(
      (command) => command.name === "get_job",
    );
    if (input.jobId) {
      if (!screen && getJob) {
        const result = await getJob.execute({ id: input.jobId }, context);
        if (result.data === null)
          throw new AssistantToolError(
            "not_found",
            "That job no longer exists.",
          );
        const job = JobDetailSchema.parse(result.data);
        screen =
          job.stage === "applied"
            ? "applications"
            : ["shortlisted", "resume"].includes(job.stage)
              ? "shortlisted"
              : "find_jobs";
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
          if (result.data === null)
            throw new AssistantToolError(
              "not_found",
              "That job no longer exists.",
            );
          const job = JobDetailSchema.parse(result.data);
          const stages =
            screen === "shortlisted"
              ? ["shortlisted", "resume"]
              : ["found", "hidden", "shortlisted"];
          if (!stages.includes(job.stage))
            throw new AssistantToolError(
              "invalid_input",
              `Nothing was opened. ${job.title} at ${job.company} is in ${JOB_STAGE_SCREEN[job.stage]} (stage ${job.stage}), not ${SCREEN_NAMES[screen]}.${input.resume ? " Only Shortlisted jobs have resumes, so it has no resume to open." : ""} Opening it on its own screen is a separate navigation the person may not have asked for.`,
            );
          jobView = {
            stage: job.stage,
            text: "",
            ...(screen === "shortlisted" ? {} : { minFit: null }),
          };
        }
      }
    }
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
    const editor = session.context?.editor;
    const leavesUnsavedProfile =
      editor?.editor === "profile" &&
      editor.dirtyFields.length > 0 &&
      new URL(route, "https://nestor.local").pathname !== APP_ROUTES.profile;
    const display = await session.openInApp(route);
    const previewNote = display?.rowPreview?.length
      ? " The named rows in rowPreview are a sample from this view, not a selection or a total."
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
  },
});

export const workspaceTools = [
  getWorkspaceSummaryTool,
  readResultTool,
  searchConversationTool,
  updatePlanTool,
  askPersonTool,
  reportProgressTool,
  reportMissingCapabilityTool,
  openInAppTool,
  followWorkTool,
];
