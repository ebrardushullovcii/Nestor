import { advanceApplicationFacts } from "../reuse/answer-recheck";
import {
  EFFECTIVE_EMPLOYER_SCOPE,
  EMPLOYER_ANSWER_EDIT_JOIN,
  KEPT_EMPLOYER_ANSWER,
} from "../../employers/employer-answer-edits";
import {
  type Link,
  waitingApplications,
  waitsOnItem,
} from "../../cards/card-queries";
import type {
  GroupAnswerContext,
  GroupAnswerRun,
} from "./group-answer-context";
export function answerEmployerGroup(
  context: Pick<
    GroupAnswerContext,
    | "openLinks"
    | "linkedOnly"
    | "fitAnswers"
    | "answeredCopy"
    | "sql"
    | "deps"
    | "saveEmployerFact"
    | "store"
    | "recheck"
  >,
  run: GroupAnswerRun,
) {
  const {
    openLinks,
    linkedOnly,
    fitAnswers,
    answeredCopy,
    sql,
    deps,
    saveEmployerFact,
    store,
    recheck,
  } = context;
  const { lead, chosen, value, entry, answer, batch, result, leftOpen } = run;
  const live = openLinks(chosen.map((task) => task.id)).filter(waitsOnItem);
  const roles = waitingApplications(live);
  const selected = new Set(
    value.applicationIds ?? (roles.length === 1 ? [roles[0]!.id] : []),
  );
  const targets = roles.filter((role) => selected.has(role.id));
  if (
    !selected.size ||
    targets.length !== selected.size ||
    new Set(targets.map((role) => role.company)).size !== 1 ||
    (targets.length > 1 && !targets[0]?.company.trim())
  )
    throw new Error("Choose a waiting role or the roles at one company.");
  const pending = new Set<number>();
  const recipients: Link[] = [];
  let keptForEmployer = false;
  const linkedMembers = new Set(linkedOnly(lead, chosen));
  for (const id of selected) entry.capture("applications", { id });
  for (const task of chosen) {
    const links = live.filter(
      (link) => link.task_id === task.id && selected.has(link.application_id),
    );
    if (!links.length) continue;
    entry.capture("needs_you", { id: task.id });
    // Even a value accepted by both controls may mean different things
    // (years of experience versus a numeric rating).
    const fitted = linkedMembers.has(task)
      ? undefined
      : fitAnswers([task], answer).get(task.id);
    if (fitted === undefined) {
      // Keep the person's original words as a fact. Leave this
      // different-format control open for the model to interpret.
      const copy = answeredCopy(entry, lead, answer);
      for (const link of links) {
        const field = `${link.field_key}:answered:${copy}`;
        entry.capture("application_needs_you", {
          application_id: link.application_id,
          field_key: field,
        });
        sql(`INSERT INTO application_needs_you(application_id, attempt, field_key, task_id)
                SELECT id, attempt, ?, ? FROM applications WHERE id = ?`).run(
          field,
          copy,
          link.application_id,
        );
        pending.add(link.application_id);
      }
      leftOpen.push(task.id);
      continue;
    }
    recipients.push(...links);
    const shared = sql(
      "SELECT count(*) AS n FROM application_needs_you WHERE task_id = ?",
    ).get(task.id) as { n: number };
    if (shared.n > links.length) {
      const copy = answeredCopy(entry, task, fitted);
      for (const { application_id, field_key } of links) {
        entry.capture("application_needs_you", {
          application_id,
          field_key,
        });
        sql(
          "UPDATE application_needs_you SET task_id = ? WHERE application_id = ? AND field_key = ?",
        ).run(copy, application_id, field_key);
      }
      run.queued += deps.resolve(deps.get(copy)!, fitted);
    } else {
      entry.capture("needs_you_drafts", { task_id: task.id });
      sql("UPDATE needs_you SET answer_scope = 'employer' WHERE id = ?").run(
        task.id,
      );
      run.queued += deps.resolve(task, fitted);
      // Both role-only and employer-wide answers use the legacy
      // 'employer' column. Only the latter enter the shared facts
      // snapshot. A per-role copy has no employer key.
      keptForEmployer ||= Boolean(
        sql(`SELECT 1 FROM needs_you t ${EMPLOYER_ANSWER_EDIT_JOIN}
                WHERE t.id = ? AND ${KEPT_EMPLOYER_ANSWER}
                AND ${EFFECTIVE_EMPLOYER_SCOPE} = 'employer'`).get(task.id),
      );
    }
    run.resolved++;
  }
  // An answer no model labeled stays the person's fact for this
  // employer, kept with where it was given for later forms to judge.
  if (
    run.resolved &&
    !chosen.some(
      (task) => task.answer_scope || task.fact_key || task.profile_target,
    )
  ) {
    entry.capture("application_facts_revision", { id: 1 });
    saveEmployerFact(entry, lead, answer, targets);
    run.savedToProfile = true;
  } else if (keptForEmployer) {
    // A labeled answer kept to this employer is a fact for its other
    // waiting roles too (Apply offers it there), including one that
    // parks later on facts read before it. Their model reviews it.
    entry.capture("application_facts_revision", { id: 1 });
    advanceApplicationFacts(store);
  }
  // A scoped answer can resolve a copy, leaving the original open
  // for a different role. Its editor must not inherit the used draft.
  if (
    (run.resolved || pending.size) &&
    value.draftRevision &&
    deps.get(lead.id)?.resolved_at === null
  ) {
    entry.capture("needs_you_drafts", { task_id: lead.id });
    sql(
      "DELETE FROM needs_you_drafts WHERE task_id=? AND revision=? AND workbench_json IS NOT NULL",
    ).run(lead.id, value.draftRevision);
  }
  run.rechecking = recheck(entry, pending);
  if (pending.size) deps.changed();
  return {
    ...result(),
    recipients: waitingApplications(recipients),
    undoId: batch ? null : entry.finish("scoped_answer"),
  };
}
