import { type NeedsYouTask } from "@nestor/contracts";
import type { JobStore } from "../../../shared/store";
import { type NeedsYouBulkDeps } from "../../workbench/workbench-context";
import type { createAnswerJournal } from "../saved/answer-journal";
import type { Journal } from "../../workbench/journal";
export function createReusableAnswerWrites(context: {
  sql: JobStore["sql"];
  captureAnswers: ReturnType<typeof createAnswerJournal>["captureAnswers"];
  deps: NeedsYouBulkDeps;
}) {
  const { sql, captureAnswers, deps } = context;

  // Forget follows the saved row that resolved each field, even across
  // different question keys. Keep that link when site rows are merged.
  function remapAnswerSources(
    entry: Journal | null,
    replacements: Map<number, number>,
  ) {
    if (!replacements.size) return;
    const links = sql(`SELECT application_id, field_key,
        json_extract(question_context_json, '$.resolvedByAnswerId') AS source
      FROM application_needs_you WHERE json_extract(question_context_json, '$.resolvedByAnswerId')
        IN (SELECT value FROM json_each(?))`).all(
      JSON.stringify([...replacements.keys()]),
    ) as { application_id: number; field_key: string; source: number }[];
    const update = sql(`UPDATE application_needs_you SET question_context_json =
      json_set(question_context_json, '$.resolvedByAnswerId', ?)
      WHERE application_id = ? AND field_key = ?`);
    for (const { application_id, field_key, source } of links) {
      entry?.capture("application_needs_you", { application_id, field_key });
      update.run(replacements.get(source)!, application_id, field_key);
    }
  }

  function writeReusableAnswer(
    entry: Journal | null,
    // Only an explicit every-site save replaces the existing site copies.
    {
      key: questionKey,
      country,
      siteOrigin,
    }: { key: string; country: string; siteOrigin?: string },
    question: Pick<NeedsYouTask, "prompt" | "input" | "options" | "askReason"> &
      Partial<Pick<NeedsYouTask, "factKey">>,
    answer: string,
  ) {
    // Identical wording can ask two facts the asking models told apart, such
    // as expected pay in EUR and in USD. An answer to the second fact is kept
    // beside the first, never written over it. Once kept there it stays
    // there, even after the first fact's row is forgotten: writing it back
    // to the plain key would leave two rows for one fact.
    let key = questionKey;
    if (question.factKey) {
      const factKeyed = `${questionKey}#fact:${question.factKey}`;
      const factOf = (answerKey: string) =>
        sql(
          "SELECT fact_key FROM form_answers WHERE answer_key=? AND country=? AND site_origin=?",
        ).get(answerKey, country, siteOrigin ?? "") as
          | { fact_key: string | null }
          | undefined;
      const plain = factOf(questionKey);
      if (
        plain?.fact_key !== question.factKey &&
        (plain?.fact_key || factOf(factKeyed))
      )
        key = factKeyed;
    }
    if (entry) captureAnswers(entry, key, country);
    const eligibility = question.askReason?.eligibilityContext;
    const replaced =
      siteOrigin === undefined ? deps.forgetSiteAnswers(key, country) : [];
    const id = deps.writeAnswer({
      key,
      scope: { country, siteOrigin: siteOrigin ?? "" },
      prompt: question.prompt,
      input: question.input,
      options: question.options,
      answer,
      ...(eligibility
        ? {
            kind: eligibility.kind,
            proofEntryIds: [
              `eligibility:${eligibility.fingerprint}`,
              ...(eligibility.legacyAnswerId
                ? [`legacy_form_answer:${eligibility.legacyAnswerId}`]
                : []),
            ],
          }
        : {}),
    });
    // The fact the asking model named travels with the answer, so a later
    // form reads its conditions (currency, period, tax basis) and not just
    // the lead's wording. A later save without a name keeps the earlier one.
    if (question.factKey)
      sql("UPDATE form_answers SET fact_key=? WHERE id=?").run(
        question.factKey,
        id,
      );
    if (replaced.length)
      remapAnswerSources(entry, new Map(replaced.map((oldId) => [oldId, id])));
    return id;
  }
  return { remapAnswerSources, writeReusableAnswer };
}
