import type { JobStore } from "../../../shared/store";
import type { Task } from "../../cards/task";
import {
  promptEmployerKey,
  namedEmployersInPrompt,
} from "../../employers/employer-prompts";
import {
  SHARED_ANSWER_TARGET,
  EFFECTIVE_COUNTRY,
  perApplicationTask,
  taskLinkedCompanies,
  isSharedQuestion,
  answerGroupKey,
} from "../../cards/card-queries";
import {
  type NeedsYouBulkDeps,
  STANDING_FACTS,
} from "../../workbench/workbench-context";

export function createAnswerReuseTargets(context: {
  sql: JobStore["sql"];
  store: JobStore;
  deps: NeedsYouBulkDeps;
}) {
  const { sql, store, deps } = context;

  /**
   * Open reusable questions in the exact same Answer-once group as any seed,
   * excluding seeds themselves, parked items, and items with active drafts.
   * Uses the same canonical `answerGroupKey()` as `answerCards()`, so reuse
   * preview, single save, bulk save, assistant, and decline agree without
   * transitive chaining across formats or `same_as_task_id`. A card may also
   * show questions the asking models linked; those only wake for recheck.
   */
  function sameAnswerGroupSiblings(seeds: readonly Task[]): Task[] {
    const reusableSeeds = seeds.filter(isSharedQuestion);
    if (!reusableSeeds.length) return [];
    const seedIds = new Set(seeds.map((task) => task.id));
    const candidates = sql(`SELECT t.*, s.id AS source_id FROM needs_you t
      LEFT JOIN source_needs_you sn ON sn.task_id = t.id
      LEFT JOIN job_sites s ON s.id = sn.source_id
      WHERE t.kind = 'question' AND t.input <> 'file'
        AND s.id IS NULL
        AND ${SHARED_ANSWER_TARGET}
        AND COALESCE(t.answer_scope, '') <> 'employer'
        AND t.resolved_at IS NULL
        AND t.id NOT IN (SELECT value FROM json_each(?))
      ORDER BY t.id`).all(JSON.stringify([...seedIds])) as Task[];
    const reusableCandidates = candidates.filter(
      (task) => !perApplicationTask(task),
    );
    if (!reusableCandidates.length) return [];
    const companiesByTask = taskLinkedCompanies(store, [
      ...reusableSeeds.map((task) => task.id),
      ...reusableCandidates.map((task) => task.id),
    ]);
    const keyOf = (task: Task) => answerGroupKey(task, deps, companiesByTask);
    const seedKeys = new Set(reusableSeeds.map(keyOf));
    return reusableCandidates.filter((candidate) =>
      seedKeys.has(keyOf(candidate)),
    );
  }

  /**
   * Open questions directly linked (1-hop, non-transitive) to any seed for
   * recheck, within the same country and compatible employer-prompt scope.
   * Never resolves or copies answers; only wakes waiting forms so their model
   * reads the person's actual saved answer and decides.
   */
  function linkedForRecheck(ids: readonly number[]): Task[] {
    if (!ids.length) return [];
    const candidates = sql(`WITH
      open AS (SELECT t.*, ${EFFECTIVE_COUNTRY} AS effective FROM needs_you t
        WHERE t.kind = 'question' AND t.input <> 'file'
          AND COALESCE(t.answer_scope, '') <> 'employer'
          AND t.resolved_at IS NULL),
      seed AS (SELECT t.*, ${EFFECTIVE_COUNTRY} AS effective FROM needs_you t
        WHERE t.id IN (SELECT value FROM json_each(?)))
      SELECT DISTINCT o.*
      FROM open o
      JOIN seed s ON o.effective = s.effective AND (
        (s.fact_key IS NOT NULL AND s.fact_key = o.fact_key)
        OR (s.profile_target IS NOT NULL AND s.profile_target <> ? AND s.profile_target = o.profile_target)
        OR o.same_as_task_id = s.id
        OR s.same_as_task_id = o.id
      )
      WHERE o.id NOT IN (SELECT id FROM seed)
      ORDER BY o.id`).all(JSON.stringify(ids), STANDING_FACTS) as Task[];
    if (!candidates.length) return [];
    const allIds = [...new Set([...ids, ...candidates.map((t) => t.id)])];
    const companiesByTask = taskLinkedCompanies(store, allIds);
    const seedTasks = ids
      .map((id) => deps.get(id))
      .filter((task): task is Task => Boolean(task));
    const seedEmployerKeys = new Set(
      ids.flatMap((id) =>
        (companiesByTask.get(id) ?? [])
          .map((company) => promptEmployerKey(company))
          .filter((key): key is string => Boolean(key)),
      ),
    );
    const seedNamedKeys = new Set(
      seedTasks.flatMap((task) => [
        ...namedEmployersInPrompt(
          task.prompt,
          companiesByTask.get(task.id) ?? [],
        ).keys,
      ]),
    );
    return candidates.filter((candidate) => {
      const candidateCompanies = companiesByTask.get(candidate.id) ?? [];
      const candidateEmployerKeys = new Set(
        candidateCompanies
          .map((company) => promptEmployerKey(company))
          .filter((key): key is string => Boolean(key)),
      );
      const candidateNamed = namedEmployersInPrompt(
        candidate.prompt,
        candidateCompanies,
      );
      if (seedNamedKeys.size > 0) {
        if (
          candidateEmployerKeys.size === 0 ||
          [...candidateEmployerKeys].some((key) => !seedNamedKeys.has(key))
        ) {
          return false;
        }
      }
      if (candidateNamed.keys.size > 0) {
        if (
          seedEmployerKeys.size === 0 ||
          [...seedEmployerKeys].some((key) => !candidateNamed.keys.has(key))
        ) {
          return false;
        }
      }
      return true;
    });
  }
  return { sameAnswerGroupSiblings, linkedForRecheck };
}
