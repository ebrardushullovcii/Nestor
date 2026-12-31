import {
  ProfileAnswerTargetSchema,
  profileTargetFitsInput,
  type NeedsYouAnswerGroup,
  type NeedsYouAnswerScope,
  type NeedsYouTask,
  type NeedsYouTriageItem,
  type ProfileAnswerTarget,
} from "@nestor/contracts";
import { toIso } from "../shared/to-iso";
import {
  namedEmployersInPrompt,
  sanitizePromptForCompanies,
} from "./needs-you-employer-prompts";
import {
  waitingApplications,
  rankCompanies,
  answerGroupKey,
  answerCards,
} from "./needs-you-card-queries";
import { type NeedsYouBulkDeps } from "./needs-you-bulk-context";
import type { readTriage } from "./needs-you-triage-reads";
import type { buildTriageItems } from "./needs-you-triage-items";
export function buildTriageAnswerCards(context: {
  reads: Pick<
    ReturnType<typeof readTriage>,
    | "tasks"
    | "drafts"
    | "companiesByTask"
    | "liveLinks"
    | "due"
    | "priorFor"
    | "linksByTask"
  >;
  items: ReturnType<typeof buildTriageItems>;
  deps: NeedsYouBulkDeps;
}) {
  const { reads, items, deps } = context;
  const {
    tasks,
    drafts,
    companiesByTask,
    liveLinks,
    due,
    priorFor,
    linksByTask,
  } = reads;
  const { item, alsoWaitingOn, closedItem, questionVersions } = items;
  const { open, cards } = answerCards(
    tasks,
    (id) => !!drafts.get(id)?.answer.trim(),
    deps,
    companiesByTask,
  );

  const parked: NeedsYouTriageItem[] = [];
  const writeUpload: NeedsYouTriageItem[] = [];
  const answerOnce: NeedsYouAnswerGroup[] = [];
  for (const members of cards) {
    const lead = members[0]!;
    const companies = rankCompanies(liveLinks(members.map((m) => m.id)));
    const linked = members.some(
      (m) =>
        m.answer_scope === "global" ||
        m.fact_key ||
        m.profile_target ||
        m.same_as_task_id,
    );
    // A lone free-text question for one employer is that employer's to
    // answer; anything linked, structured or asked more widely is a fact.
    const fact =
      !!deps.toTask(lead).askReason?.eligibilityContext ||
      linked ||
      deps.inputOf(lead) !== "text" ||
      members.length > 1 ||
      companies.length > 1;
    const active = members.filter((m) => !m.parked_at);
    for (const m of members)
      if (m.parked_at)
        parked.push(item(m, fact ? "answer_once" : "write_upload"));
    if (!active.length) continue;
    if (!fact) {
      writeUpload.push(item(lead, "write_upload"));
      continue;
    }
    const ids = new Set(active.map((m) => m.id));
    const live = liveLinks(ids);
    const waiting = new Set(live.map((link) => link.application_id));
    const alsoWaiting = alsoWaitingOn(waiting, ids);
    const head = active[0]!;
    const directKey = answerGroupKey(head, deps, companiesByTask);
    const linkedIds = new Set(
      active
        .filter(
          (task) => answerGroupKey(task, deps, companiesByTask) !== directKey,
        )
        .map((task) => task.id),
    );
    const rechecks = new Set(
      live
        .filter((link) => linkedIds.has(link.task_id))
        .map((link) => link.application_id),
    );
    const held = new Set(alsoWaiting.map((role) => role.applicationId));
    for (const id of rechecks) held.add(id);
    const unlocks = waiting.size - held.size;
    const headInput = deps.inputOf(head) as NeedsYouTask["input"];
    const headEligibility = deps.toTask(head).askReason?.eligibilityContext;
    const profileTarget = active
      .map((m) => ProfileAnswerTargetSchema.safeParse(m.profile_target).data)
      .find(
        (candidate): candidate is ProfileAnswerTarget =>
          candidate !== undefined &&
          profileTargetFitsInput(candidate, headInput) &&
          !(
            headEligibility &&
            candidate === "workEligibility.requiresVisaSponsorship"
          ),
      );
    // Only the asking model says a fact is the person's everywhere (its
    // scope, canonical fact or Profile field). Wording, choices or how many
    // companies ask never do: an unlabeled answer starts on its employer.
    // An employer-named prompt waiting on that employer also defaults to
    // employer scope so employer-specific framing does not leak globally.
    const cardCompanies = rankCompanies(live);
    const allCardLinkedCompanies = [
      ...new Set(active.flatMap((m) => companiesByTask.get(m.id) ?? [])),
    ];
    const headDisplayPrompt = sanitizePromptForCompanies(
      head.prompt,
      allCardLinkedCompanies,
      cardCompanies,
      [
        ...live.map((link) => link.field_prompt),
        ...active.slice(1).map((m) => m.prompt),
      ],
    );
    const displayHead =
      headDisplayPrompt === head.prompt
        ? head
        : { ...head, prompt: headDisplayPrompt };
    const headNamesSingleEmployer =
      namedEmployersInPrompt(headDisplayPrompt, allCardLinkedCompanies).keys
        .size > 0;
    const declared = active.find((m) => m.answer_scope)?.answer_scope as
      | NeedsYouAnswerScope
      | undefined;
    const suggestedScope: NeedsYouAnswerScope = headNamesSingleEmployer
      ? "employer"
      : (declared ??
        (profileTarget || active.some((m) => m.fact_key)
          ? "global"
          : "employer"));
    const askedBy = liveLinks([head.id])[0]?.company;
    answerOnce.push({
      key: `group:${head.id}`,
      taskIds: active.map((m) => m.id),
      lead: deps.toTask(displayHead),
      ...questionVersions(displayHead, live),
      ...priorFor(active.map((m) => m.id)),
      ...(drafts.has(head.id) ? { draft: drafts.get(head.id) } : {}),
      unlocks,
      ...(rechecks.size ? { linkedRechecks: rechecks.size } : {}),
      waiting: waiting.size,
      companies: cardCompanies,
      applications: waitingApplications(live),
      ...(alsoWaiting.length ? { alsoWaiting } : {}),
      suggestedScope,
      ...(suggestedScope === "employer" && askedBy !== undefined
        ? {
            suggestedApplicationIds: waitingApplications(live)
              .filter((role) => role.company === askedBy)
              .map((role) => role.id),
          }
        : {}),
      ...(profileTarget ? { profileTarget } : {}),
      ...(waiting.size && [...waiting].every((id) => due.has(id))
        ? { rechecking: true }
        : {}),
      closed: closedItem([...ids]),
      oldestOpenedAt: toIso(Math.min(...active.map((m) => m.opened_at))),
      newestOpenedAt: toIso(Math.max(...active.map((m) => m.opened_at))),
    });
  }
  // A card every waiting form is about to re-read with newer answers comes
  // after the ones only the person can settle.
  answerOnce.sort(
    (a, b) =>
      Number(!!a.rechecking) - Number(!!b.rechecking) ||
      b.unlocks - a.unlocks ||
      b.waiting - a.waiting ||
      a.taskIds[0]! - b.taskIds[0]!,
  );

  return { open, parked, writeUpload, answerOnce };
}
