import {
  SavedOptionFallbackSchema,
  normalizeFormQuestionPrompt,
  savedQuestionMatches,
  type FormAnswerLookup,
  type FormAnswerMatch,
  FormAnswerScopeSchema,
} from "@nestor/contracts";
import {
  EFFECTIVE_ANSWER,
  EMPLOYER_ANSWER_EDIT_JOIN,
} from "../employers/employer-answer-edits";
import type { JobStore } from "../../shared/store";
import { type SavedLookup } from "../cards/task";
import { uniquePromptAnswer } from "./reuse/question-format";

interface LocalAnswer {
  id: number;
  prompt: string;
  answer: string | null;
  answer_key: string;
  country: string;
  reuse_prompt: number;
}

/** This application's own questions, answered or not, as its form asked them. */
function readLocalAnswers(sql: JobStore["sql"], applicationId: number) {
  return sql(
    `SELECT DISTINCT t.id,
          CASE WHEN e.scope = 'withdrawn' OR w.task_id IS NOT NULL
            THEN NULL ELSE ${EFFECTIVE_ANSWER} END AS answer, t.country,
          COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS prompt,
          COALESCE(json_extract(n.question_context_json, '$.key'), t.answer_key) AS answer_key,
          COALESCE(json_extract(n.question_context_json, '$.reusePrompt'), t.reuse_prompt) AS reuse_prompt
          FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
          ${EMPLOYER_ANSWER_EDIT_JOIN}
          LEFT JOIN forgotten_form_answer_sources w ON w.task_id=t.id
          WHERE n.application_id=? AND t.kind='question' ORDER BY t.id DESC`,
  ).all(applicationId) as unknown as LocalAnswer[];
}

/** Saved answers for this site or every site, in the countries asked about. */
function readSavedAnswers(
  sql: JobStore["sql"],
  questions: readonly FormAnswerLookup[],
  origin: string,
) {
  return sql(
    `SELECT * FROM form_answers WHERE needs_confirmation=0 AND site_origin IN ('',?)
          AND (country='' OR country IN (SELECT value FROM json_each(?)))
          ORDER BY (site_origin=?) DESC,updated_at DESC,id DESC`,
  ).all(
    origin,
    JSON.stringify(questions.map((question) => question.country)),
    origin,
  ) as SavedLookup[];
}

/** The answer given on this application; null when several differ and none is exact. */
function chooseLocal(
  localRows: readonly LocalAnswer[],
  question: FormAnswerLookup,
) {
  const relevantLocal = localRows.filter(
    (row) =>
      (!question.country || !row.country || row.country === question.country) &&
      (row.answer_key === question.key ||
        (question.reusePrompt &&
          row.reuse_prompt === 1 &&
          savedQuestionMatches(row.prompt, question.prompt, row.answer ?? ""))),
  );
  const exactLocal =
    relevantLocal.find(
      (row) => row.answer !== null && row.answer_key === question.key,
    ) ??
    relevantLocal.find(
      (row) =>
        row.answer !== null &&
        (question.reusePrompt
          ? normalizeFormQuestionPrompt(row.prompt) ===
            normalizeFormQuestionPrompt(question.prompt)
          : row.answer_key === question.key),
    );
  const local =
    exactLocal ??
    uniquePromptAnswer(
      relevantLocal.filter(
        (row): row is typeof row & { answer: string } => row.answer !== null,
      ),
      question.prompt,
    );
  // An open task is not an answer and cannot hide an answered task or
  // a remembered answer. Conflicting actual answers remain ambiguous.
  if (relevantLocal.some((row) => row.answer !== null) && !local)
    return { ambiguous: true, local: null };
  return { ambiguous: false, local };
}

function chooseSaved(
  savedRows: readonly SavedLookup[],
  question: FormAnswerLookup,
  origin: string,
) {
  let eligible = savedRows.filter(
    (row) =>
      (row.country === "" || row.country === question.country) &&
      (row.answer_key === question.key ||
        (question.reusePrompt &&
          savedQuestionMatches(row.prompt, question.prompt, row.answer))),
  );
  const exactKeys = eligible.filter((row) => row.answer_key === question.key);
  if (exactKeys.length) eligible = exactKeys;
  if (
    question.country &&
    eligible.some((row) => row.country === question.country)
  )
    eligible = eligible.filter((row) => row.country === question.country);
  if (eligible.some((row) => row.site_origin === origin))
    eligible = eligible.filter((row) => row.site_origin === origin);
  return (
    eligible.find((row) => row.answer_key === question.key) ??
    (question.reusePrompt
      ? uniquePromptAnswer(eligible, question.prompt)
      : eligible[0])
  );
}

/** A saved answer to other wording fits only when one question here asks it. */
function isOnlyQuestionFor(
  saved: SavedLookup,
  question: FormAnswerLookup,
  questions: readonly FormAnswerLookup[],
): boolean {
  const exactTargets = questions.filter(
    (target) =>
      normalizeFormQuestionPrompt(target.prompt) ===
      normalizeFormQuestionPrompt(saved.prompt),
  );
  const targets = exactTargets.length
    ? exactTargets
    : questions.filter(
        (target) =>
          target.reusePrompt &&
          savedQuestionMatches(saved.prompt, target.prompt, saved.answer),
      );
  return targets.length === 1 && targets[0] === question;
}

export function createQuestionAnswers(context: { sql: JobStore["sql"] }) {
  const { sql } = context;

  return {
    /** Read only visible questions. The same fact may fill numeric, text or choice controls. */
    answersForQuestions(
      applicationId: number,
      questions: readonly FormAnswerLookup[],
      siteOrigin: string,
    ): FormAnswerMatch[] {
      const origin = FormAnswerScopeSchema.parse({ siteOrigin }).siteOrigin;
      const savedRows = readSavedAnswers(sql, questions, origin);
      const localRows = readLocalAnswers(sql, applicationId);
      return questions.flatMap<FormAnswerMatch>((question) => {
        const { ambiguous, local } = chooseLocal(localRows, question);
        if (ambiguous) return [];
        const saved = chooseSaved(savedRows, question, origin);
        if (
          local?.answer != null &&
          (!saved?.option_fallback_json || saved.answer !== local.answer)
        )
          return [
            {
              id: `application:${local.id}`,
              key: question.key,
              prompt:
                local.answer_key === question.key
                  ? question.prompt
                  : local.prompt,
              answer: local.answer,
              local: true,
            },
          ];
        if (!saved) return [];
        if (
          question.reusePrompt &&
          saved.answer_key !== question.key &&
          !isOnlyQuestionFor(saved, question, questions)
        )
          return [];
        return [
          {
            id: `saved:${saved.id}`,
            key: question.key,
            prompt:
              saved.answer_key === question.key
                ? question.prompt
                : saved.prompt,
            answer: saved.answer,
            local: false,
            optionFallback: saved.option_fallback_json
              ? SavedOptionFallbackSchema.parse(
                  JSON.parse(saved.option_fallback_json) as unknown,
                )
              : null,
            kind: saved.kind,
            roleFamilies: JSON.parse(saved.role_families_json) as string[],
            proofEntryIds: JSON.parse(saved.proof_entry_ids_json) as string[],
          },
        ];
      });
    },
  };
}
