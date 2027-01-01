export {
  SALARY_PERIOD_AMBIGUITY_FLOOR,
  type SalaryCommand,
  detectSalaryInterval,
  detectSalaryCurrency,
  parseSalaryCommand,
} from "./profile-salary/salary-command-parse";
export { type ParsedSalaryAmounts } from "./profile-salary/salary-command-presentation";

export {
  type SalaryCommandOutcome,
  buildSalaryCommandOutcome,
} from "./profile-salary/salary-command-outcome";
export { requestMentionsSalaryAnswerBank } from "./profile-salary/salary-command-parse";
