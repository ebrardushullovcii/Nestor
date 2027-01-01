import type { RequestNeedsYouInput } from "@nestor/contracts";
import type { JobStore } from "../../../shared/store";
import type { Task } from "../../cards/task";

/** A question as its form asked it: what `request` compares open items by. */
type Asked = Pick<
  RequestNeedsYouInput,
  "input" | "options" | "prompt" | "reusePrompt"
>;

/**
 * The Needs you store's own rules for which open item a question may share,
 * handed over by the store so this module and `request` decide alike.
 */
interface WaitAgainRules<Employer extends { strictKey: string | null }> {
  changed: () => void;
  get: (id: number) => Task | undefined;
  inputOf: (row: Task) => string;
  employerOf: (applicationId: number) => Employer;
  sameEmployer: (
    open: Task,
    employer: Employer,
    siteOrigin: string,
    requireSameEmployer: boolean,
  ) => boolean;
  employerKeyDigest: (strictKey: string) => string;
  sameFormat: (open: Task, asked: Asked) => boolean;
  compatibleYesNoQuestion: (open: Task, asked: Asked) => boolean;
  formatDigest: (asked: Asked) => string;
}

/**
 * An application waits on a field's Needs you item again, after standing as
 * sent for a while (the person took back their own "sent" report). An item
 * that closed because nothing waited on it, and was never answered, opens
 * again. An answered item keeps its answer, and an application that is not
 * waiting (stopped or skipped) opens nothing.
 *
 * Where another open item holds the item's key by now, the application joins
 * it only as `request` would let it ask there: the same employer and a
 * compatible answer format. Otherwise its question opens as an item of its
 * own, under the key `request` gives a second employer or a second format.
 * Queues nothing.
 */
export function createWaitAgain<Employer extends { strictKey: string | null }>(
  store: JobStore,
  rules: WaitAgainRules<Employer>,
) {
  const { sql } = store;
  return (applicationId: number, fieldKey: string): void =>
    store.transaction(() => {
      const link = sql(`SELECT n.task_id FROM application_needs_you n
        JOIN applications a ON a.id=n.application_id
        WHERE n.application_id=? AND n.field_key=? AND n.attempt<=a.attempt
          AND a.state IN ('queued','running','needs_you','failed')`).get(
        applicationId,
        fieldKey,
      ) as { task_id: number } | undefined;
      const task = link && rules.get(link.task_id);
      // Still open, or answered meanwhile: both stand.
      if (!task || task.resolved_at === null || task.answer !== null) return;
      const join = (open: Task, context: string | null) =>
        sql(`UPDATE application_needs_you
          SET task_id=?, question_context_json=COALESCE(question_context_json, ?)
          WHERE application_id=? AND field_key=?`).run(
          open.id,
          context,
          applicationId,
          fieldKey,
        );
      if (task.kind !== "question") {
        // A step in the browser is asked per application, never per employer.
        const step =
          sql(`SELECT * FROM needs_you WHERE answer_key=? AND country=?
          AND site_origin=? AND kind<>'question' AND resolved_at IS NULL`).get(
            task.answer_key,
            task.country,
            task.site_origin,
          ) as Task | undefined;
        if (step) join(step, null);
        else
          sql("UPDATE needs_you SET resolved_at=NULL WHERE id=?").run(task.id);
        rules.changed();
        return;
      }
      const asked: Asked = {
        input: rules.inputOf(task) as Asked["input"],
        options: JSON.parse(task.options_json) as string[],
        prompt: task.prompt,
        reusePrompt: task.reuse_prompt === 1,
      };
      const employer = rules.employerOf(applicationId);
      const employerKey = employer.strictKey
        ? `:emp:${rules.employerKeyDigest(employer.strictKey)}`
        : null;
      const ownKey = `:app:${applicationId}`;
      // Down the keys `request` gives out: the question's own; the employer's
      // where another employer holds that; this application's own where the
      // employer has no name or a namesake holds its key; and the answer
      // format added where the item found takes another kind of answer. Each
      // step takes a longer key, so the walk ends at an open item this
      // application may share or at a key nothing holds.
      let key = task.answer_key;
      let shared: Task | undefined;
      for (;;) {
        const open =
          sql(`SELECT * FROM needs_you WHERE kind='question' AND answer_key=?
          AND country=? AND site_origin=? AND resolved_at IS NULL`).get(
            key,
            task.country,
            task.site_origin,
          ) as Task | undefined;
        if (!open) break;
        // An item under this application's own key is its own.
        const own = key.endsWith(ownKey) || key.includes(`${ownKey}:`);
        if (
          task.site_origin &&
          !own &&
          !rules.sameEmployer(
            open,
            employer,
            task.site_origin,
            task.answer_scope === "employer" ||
              open.answer_scope === "employer",
          )
        ) {
          key +=
            employerKey && !key.includes(employerKey) ? employerKey : ownKey;
          continue;
        }
        if (
          !rules.sameFormat(open, asked) &&
          !rules.compatibleYesNoQuestion(open, asked)
        ) {
          key += `:fmt:${rules.formatDigest(asked)}`;
          continue;
        }
        shared = open;
        break;
      }
      if (shared) {
        // Native choices validate both renderings. Never downgrade them to text.
        if (!rules.sameFormat(shared, asked) && asked.input === "boolean")
          sql(
            "UPDATE needs_you SET input='boolean',options_json=? WHERE id=?",
          ).run(task.options_json, shared.id);
        // The field keeps its own wording, as a merged question does.
        join(
          shared,
          JSON.stringify({
            prompt: task.prompt,
            key: task.answer_key,
            siteOrigin: task.site_origin,
            country: task.country,
            options: asked.options,
            reusePrompt: task.reuse_prompt,
            askReasonJson: task.ask_reason_json ?? null,
          }),
        );
      } else
        sql(
          "UPDATE needs_you SET resolved_at=NULL, answer_key=? WHERE id=?",
        ).run(key, task.id);
      rules.changed();
    });
}
