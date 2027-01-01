import {
  sameSavedChoice,
  SavedOptionFallbackSchema,
  type SavedOptionFallback,
  normalizeFormQuestionPrompt,
  RememberFormAnswerInputSchema,
  type RememberFormAnswerInput,
} from "@nestor/contracts";
import type { JobStore } from "../../../shared/store";
import { validateAnswer } from "../../questions/reuse/question-format";
import type { AnswerChangeState } from "./answer-change-state";

export function createAnswerRecords(context: {
  sql: JobStore["sql"];
  answerState: AnswerChangeState;
  savedAnswersChanged: () => void;
}) {
  const { sql, answerState, savedAnswersChanged } = context;

  /**
   * The fallback rule an answer keeps. A rule tries the answer first, so it
   * is stored only with that answer: one given with another first choice is
   * refused, and an answer changed without its rule leaves the rule behind
   * rather than quietly pointing it at the new answer.
   */
  function ruleForAnswer(
    previous: string | null | undefined,
    given: SavedOptionFallback | null | undefined,
    answer: string,
  ): string | null {
    if (given === undefined) {
      const kept = previous
        ? SavedOptionFallbackSchema.parse(JSON.parse(previous) as unknown)
        : null;
      return kept && sameSavedChoice(kept.primary, answer)
        ? JSON.stringify(kept)
        : null;
    }
    if (given && !sameSavedChoice(given.primary, answer))
      throw new Error("A fallback rule must start with the saved answer.");
    return given ? JSON.stringify(given) : null;
  }

  /** Removes the copies of an answer kept to one site, recorded for the answer-change undo. */
  function forgetSiteAnswers(key: string, country: string): number[] {
    const where = "answer_key = ? AND country = ? AND site_origin <> ''";
    const rows = sql(`SELECT id FROM form_answers WHERE ${where}`).all(
      key,
      country,
    ) as { id: number }[];
    for (const row of rows)
      answerState.current?.capture({ table: "form_answers", id: row.id });
    sql(`DELETE FROM form_answers WHERE ${where}`).run(key, country);
    return rows.map((row) => row.id);
  }

  function writeAnswer(input: RememberFormAnswerInput): number {
    const value = RememberFormAnswerInputSchema.parse(input);
    value.answer = validateAnswer(
      { input: value.input, options_json: JSON.stringify(value.options) },
      value.answer,
    );
    const previous = sql(
      "SELECT id,option_fallback_json FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = ?",
    ).get(value.key, value.scope.country, value.scope.siteOrigin) as
      | { id: number; option_fallback_json: string | null }
      | undefined;
    // Checked before anything is written.
    const rule = ruleForAnswer(
      previous?.option_fallback_json,
      value.optionFallback,
      value.answer,
    );
    if (previous)
      answerState.current?.capture({ table: "form_answers", id: previous.id });
    const result =
      sql(`INSERT INTO form_answers(answer_key,country,site_origin,prompt,prompt_key,answer,input,options_json,updated_at,kind,label,role_families_json,proof_entry_ids_json,needs_confirmation)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(answer_key,country,site_origin) DO UPDATE SET
      prompt=excluded.prompt,prompt_key=excluded.prompt_key,answer=excluded.answer,input=excluded.input,options_json=excluded.options_json,updated_at=excluded.updated_at,kind=excluded.kind,label=excluded.label,role_families_json=excluded.role_families_json,proof_entry_ids_json=excluded.proof_entry_ids_json,needs_confirmation=excluded.needs_confirmation RETURNING id`).get(
        value.key,
        value.scope.country,
        value.scope.siteOrigin,
        value.prompt,
        normalizeFormQuestionPrompt(value.prompt),
        value.answer,
        value.input,
        JSON.stringify(value.options),
        Date.now(),
        value.kind,
        value.label || value.prompt,
        JSON.stringify(value.roleFamilies),
        JSON.stringify(value.proofEntryIds),
        value.needsConfirmation ? 1 : 0,
      ) as { id: number };
    if (!previous)
      answerState.current?.capture(
        { table: "form_answers", id: result.id },
        null,
      );
    sql("UPDATE form_answers SET option_fallback_json=? WHERE id=?").run(
      rule,
      result.id,
    );
    savedAnswersChanged();
    return result.id;
  }
  return { ruleForAnswer, forgetSiteAnswers, writeAnswer };
}
