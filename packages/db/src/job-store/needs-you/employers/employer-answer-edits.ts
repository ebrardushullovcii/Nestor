import { NOT_ELIGIBILITY_CONFLICT_CONFIRM } from "../answers/saved/answer-facts-snapshot";

/**
 * The person's later word on an answer kept to one employer or role
 * (`employer_answer_edits`). The question row keeps the answer that was
 * given and used, so sent applications keep their record. These fragments
 * give every later reader the answer and scope the person now wants.
 * Each expects the question as `t`.
 */
export const EMPLOYER_ANSWER_EDIT_JOIN =
  "LEFT JOIN employer_answer_edits e ON e.task_id = t.id";

/** The answer later forms are told. */
export const EFFECTIVE_ANSWER = "COALESCE(e.answer, t.answer)";

/**
 * 'employer': every role at the employer that asked; 'role': only the roles
 * it was given for; 'withdrawn': no later form reuses it. A question the
 * model asked for the employer, answered with that scope, starts as
 * 'employer'. A narrowed or legacy answer has no employer key and stays with
 * its roles.
 */
export const EFFECTIVE_EMPLOYER_SCOPE = `COALESCE(e.scope,
  CASE WHEN t.question_employer_key IS NOT NULL THEN 'employer' ELSE 'role' END)`;

/**
 * An answered question kept to one employer or role that some application
 * still links. An Apply anyway decision belongs to its one job and is never
 * one of these.
 */
export const KEPT_EMPLOYER_ANSWER = `t.answer_scope = 'employer' AND t.resolved_at IS NOT NULL
  AND t.answer IS NOT NULL AND t.kind = 'question' AND t.input <> 'file'
  AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM}
  AND EXISTS (SELECT 1 FROM application_needs_you n WHERE n.task_id = t.id)`;

/**
 * The ID Apply gives the model for an answer kept to one employer when it
 * offers it to another role there. A form record entry naming it as its
 * source shows that role used this answer.
 */
export const employerAnswerSourceId = (taskId: number) =>
  `employerAnswer.${taskId}`;

/** The ID of an answered question Apply gives back to its own role. */
export const linkedAnswerSourceId = (applicationId: number, fieldKey: string) =>
  `answerLibrary.${applicationId}_${fieldKey}`;
