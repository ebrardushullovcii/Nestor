import {
  PROFILE_ANSWER_TARGETS,
  ProfileAnswerTargetSchema,
  profileTargetFitsInput,
  reusableAnswerCountry,
  type NeedsYouTask,
  type ProfileAnswerTarget,
} from "@nestor/contracts";
import { sanitizePromptForCompanies } from "../../employers/employer-prompts";
import {
  waitingApplications,
  waitsOnItem,
  taskLinkedCompanies,
} from "../../cards/card-queries";
import type {
  GroupAnswerContext,
  GroupAnswerRun,
} from "./group-answer-context";
export function answerSharedGroup(
  context: Pick<
    GroupAnswerContext,
    | "sameAnswerGroupSiblings"
    | "captureTasks"
    | "linkedOnly"
    | "fitAnswers"
    | "openLinks"
    | "deps"
    | "store"
    | "writeReusableAnswer"
    | "saveToProfile"
    | "recheckLinked"
  >,
  run: GroupAnswerRun,
) {
  const {
    sameAnswerGroupSiblings,
    captureTasks,
    linkedOnly,
    fitAnswers,
    openLinks,
    deps,
    store,
    writeReusableAnswer,
    saveToProfile,
    recheckLinked,
  } = context;
  const { lead, chosen, value, entry, answer, result, leftOpen } = run;
  const all = [...chosen, ...sameAnswerGroupSiblings(chosen)];
  captureTasks(
    entry,
    all.map((task) => task.id),
  );
  // A question on this card only through the asking models' links stays
  // with its own form's model, which reads this answer on recheck.
  const linkedMembers = linkedOnly(lead, all);
  leftOpen.push(...linkedMembers.map((task) => task.id));
  const fitted = fitAnswers(
    all.filter((task) => !linkedMembers.includes(task)),
    answer,
    leftOpen,
  );
  // Resolve changes the application state and closes its question. Read
  // the current links here, including matches added since the preview.
  const recipients = waitingApplications(
    openLinks([...fitted.keys()]).filter(waitsOnItem),
  );
  // Save ONCE under the actual question the person answered (`lead`) so
  // provenance stays attached to its own prompt, options, and terms. Never
  // fabricate separate `form_answers` rows under other tasks' prompts/keys.
  // A job condition or an unresolved jurisdiction cannot be represented by
  // country alone; those answers stay dated on the application links below.
  // The person's answer is a new fact for every waiting form when it writes
  // a reusable answer or Profile fact. Capture before either write so Undo
  // records only actual shared-fact advances, never local-only replies.
  entry.capture("application_facts_revision", { id: 1 });
  let answerId: number | undefined;
  const leadKeys: Array<{ answer_key: string; country: string }> = [];
  if (fitted.has(lead.id) && lead.input !== "file") {
    const parsedLead = deps.toTask(lead);
    const leadCountry = reusableAnswerCountry(parsedLead);
    if (leadCountry !== null) {
      const leadCompanies =
        taskLinkedCompanies(store, [lead.id]).get(lead.id) ?? [];
      const safePrompt = sanitizePromptForCompanies(
        parsedLead.prompt,
        leadCompanies,
        [],
      );
      answerId = writeReusableAnswer(
        entry,
        { key: lead.answer_key, country: leadCountry },
        safePrompt === parsedLead.prompt
          ? parsedLead
          : { ...parsedLead, prompt: safePrompt },
        fitted.get(lead.id)!,
      );
      leadKeys.push({ answer_key: lead.answer_key, country: leadCountry });
    }
  }
  // null: saved answers only. Unset: the field the model named (when its
  // value type fits this card's input and answer), else a standing fact.
  // Duplicating a dated permit answer into standing facts would leave
  // an undated copy behind when the person edits or forgets the answer.
  const leadEligibility = deps.toTask(lead).askReason?.eligibilityContext;
  if (
    value.profileTarget !== null &&
    (!leadEligibility || value.profileTarget !== undefined)
  ) {
    const leadInput = deps.inputOf(lead) as NeedsYouTask["input"];
    const fallbackTarget = all
      .map(
        (task) => ProfileAnswerTargetSchema.safeParse(task.profile_target).data,
      )
      .find((candidate): candidate is ProfileAnswerTarget => {
        if (
          candidate === undefined ||
          !profileTargetFitsInput(candidate, leadInput)
        )
          return false;
        if (
          leadEligibility &&
          candidate === "workEligibility.requiresVisaSponsorship"
        )
          return false;
        if (PROFILE_ANSWER_TARGETS[candidate].value === "number") {
          const numeric = Number(answer);
          if (!Number.isInteger(numeric) || numeric < 0) return false;
        }
        return true;
      });
    const target = value.profileTarget ?? fallbackTarget;
    saveToProfile(entry, lead, answer, target);
    run.savedToProfile = true;
  }
  const resolvedTaskIds: number[] = [];
  for (const task of all) {
    const text = fitted.get(task.id);
    if (text === undefined || deps.get(task.id)?.resolved_at !== null) continue;
    run.queued += deps.resolve(task, text, "reply", answerId);
    run.resolved++;
    resolvedTaskIds.push(task.id);
  }
  // Forms directly linked to this fact read it now. Every other waiting
  // form, including a member of this card whose own choices lack the
  // answer or a differently scoped chain, is reviewed by the model once
  // the edits settle.
  run.rechecking = recheckLinked(entry, {
    keys: leadKeys,
    taskIds: [...resolvedTaskIds, ...linkedMembers.map((task) => task.id)],
  });
  deps.changed();
  return { ...result(), recipients, undoId: entry.finish("answer") };
}
