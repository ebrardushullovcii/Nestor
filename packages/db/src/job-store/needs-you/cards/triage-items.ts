import {
  type NeedsYouBucket,
  type NeedsYouAlsoWaiting,
  type NeedsYouTriageItem,
} from "@nestor/contracts";
import type { Task } from "./task";
import { sanitizePromptForCompanies } from "../employers/employer-prompts";
import {
  type Link,
  waitingApplications,
  isClosedPosting,
  waitsOnItem,
  rankCompanies,
} from "./card-queries";
import { type NeedsYouBulkDeps } from "../workbench/workbench-context";
import type { createEligibilityChoices } from "../answers/group/eligibility-choices";
import type { readTriage } from "./triage-reads";
// A shared answer can have different wording and options on each form.
// Keep the actual question with its roles, without judging equivalence.
function readQuestionVersions(
  lead: Task,
  fields: Link[],
  {
    taskById,
    companiesByTask,
  }: Pick<ReturnType<typeof readTriage>, "taskById" | "companiesByTask">,
) {
  if (lead.kind !== "question" || lead.input === "file") return {};
  const versions = new Map<
    string,
    {
      prompt: string;
      options: string[];
      ids: Set<number>;
    }
  >();
  for (const field of fields) {
    const task = taskById.get(field.task_id)!;
    const prompt = sanitizePromptForCompanies(
      field.field_prompt ?? task.prompt,
      companiesByTask.get(task.id) ?? [],
      [field.company],
    );
    const choices = field.field_options ?? task.options_json;
    if (
      fields.length === 1 &&
      prompt === lead.prompt &&
      choices === lead.options_json
    )
      return {};
    const key = JSON.stringify([prompt, choices]);
    let version = versions.get(key);
    if (!version) {
      version = {
        prompt,
        options: JSON.parse(choices) as string[],
        ids: new Set(),
      };
      versions.set(key, version);
    }
    version.ids.add(field.application_id);
  }
  if (
    !versions.size ||
    (versions.size === 1 &&
      versions.has(JSON.stringify([lead.prompt, lead.options_json])))
  )
    return {};
  return {
    versions: Array.from(versions.values(), ({ prompt, options, ids }) => ({
      prompt,
      options,
      applicationIds: [...ids],
    })),
  };
}

/** Where Apply is with looking at a page again, and the looks that failed. */
function accessChecks(task: Task, live: readonly Link[]) {
  const checkable =
    task.kind !== "question" && task.source_id == null && !task.blocked_url;
  const failedChecks = checkable
    ? [
        ...new Map(
          live
            .filter((link) => link.state === "failed")
            .map(
              (link) =>
                [
                  link.application_id,
                  {
                    id: link.application_id,
                    jobId: link.job_id,
                    reason: link.error,
                  },
                ] as const,
            ),
        ).values(),
      ]
    : [];
  const accessCheck: "checking" | "queued" | undefined = !checkable
    ? undefined
    : live.some((link) => link.state === "running")
      ? "checking"
      : live.some(
            (link) =>
              link.state === "queued" ||
              (link.state === "needs_you" && link.access_recheck === 2),
          )
        ? "queued"
        : undefined;
  return { failedChecks, accessCheck };
}

export function buildTriageItems(context: {
  reads: Pick<
    ReturnType<typeof readTriage>,
    | "links"
    | "openByApplication"
    | "taskById"
    | "companiesByTask"
    | "linksByTask"
    | "due"
    | "choices"
    | "drafts"
    | "priorFor"
  >;
  deps: NeedsYouBulkDeps;
  withEligibilityChoice: ReturnType<
    typeof createEligibilityChoices
  >["withEligibilityChoice"];
}) {
  const { reads, deps, withEligibilityChoice } = context;
  const {
    links,
    openByApplication,
    taskById,
    companiesByTask,
    linksByTask,
    due,
    choices,
    drafts,
    priorFor,
  } = reads;
  const questionVersions = (lead: Task, fields: Link[]) =>
    readQuestionVersions(lead, fields, { taskById, companiesByTask });
  /** What else each waiting application still needs once `ids` are answered. */
  const companyByApplication = new Map(
    links.map((link) => [link.application_id, link.company] as const),
  );
  const alsoWaitingOn = (
    waiting: Iterable<number>,
    ids: ReadonlySet<number>,
  ): NeedsYouAlsoWaiting[] =>
    [...new Set(waiting)].flatMap((applicationId) => {
      const appCompany = companyByApplication.get(applicationId);
      const items = [...(openByApplication.get(applicationId) ?? [])]
        .filter((id) => !ids.has(id))
        .sort((a, b) => a - b)
        .flatMap((id) => {
          const other = taskById.get(id);
          return other
            ? [
                {
                  id,
                  kind: other.kind,
                  prompt: sanitizePromptForCompanies(
                    other.prompt,
                    companiesByTask.get(other.id) ?? [],
                    appCompany ? [appCompany] : [],
                  ),
                },
              ]
            : [];
        });
      return items.length ? [{ applicationId, items }] : [];
    });
  /** Every posting behind the item closed (an item with none is not "closed"). */
  const closedItem = (ids: readonly number[]) => {
    const all = ids.flatMap((id) => linksByTask.get(id) ?? []);
    return all.length > 0 && all.every(isClosedPosting);
  };
  const item = (task: Task, bucket: NeedsYouBucket): NeedsYouTriageItem => {
    const all = linksByTask.get(task.id) ?? [];
    const live = all.filter(waitsOnItem);
    const { failedChecks, accessCheck } = accessChecks(task, live);
    const waitingIds = new Set(live.map((link) => link.application_id));
    const alsoWaiting = alsoWaitingOn(waitingIds, new Set([task.id]));
    const rechecking =
      task.kind === "question" &&
      task.input !== "file" &&
      waitingIds.size > 0 &&
      [...waitingIds].every((id) => due.has(id));
    const liveCompanies = rankCompanies(live.length ? live : all);
    const displayPrompt = sanitizePromptForCompanies(
      task.prompt,
      companiesByTask.get(task.id) ?? [],
      liveCompanies,
      live.map((link) => link.field_prompt),
    );
    const displayTask =
      displayPrompt === task.prompt ? task : { ...task, prompt: displayPrompt };
    return {
      task: withEligibilityChoice(deps.toTask(displayTask), choices),
      ...questionVersions(displayTask, live),
      ...priorFor([task.id]),
      ...(drafts.has(task.id) ? { draft: drafts.get(task.id) } : {}),
      ...(accessCheck ? { accessCheck } : {}),
      ...(rechecking ? { rechecking: true as const } : {}),
      ...(failedChecks.length ? { failedChecks } : {}),
      bucket,
      waiting: waitingIds.size,
      companies: liveCompanies,
      applications: waitingApplications(live),
      ...(alsoWaiting.length ? { alsoWaiting } : {}),
      closed: closedItem([task.id]),
      antiBot: task.kind === "captcha" || Boolean(task.blocked_url),
    };
  };

  return { item, alsoWaitingOn, closedItem, questionVersions };
}
