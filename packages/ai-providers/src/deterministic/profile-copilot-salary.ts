export {
  SALARY_PERIOD_AMBIGUITY_FLOOR,
  type ParsedSalaryAmounts,
  type SalaryCommand,
  detectSalaryInterval,
  detectSalaryCurrency,
  parseSalaryCommand,
} from "./profile-salary/salary-command-parse";

export {
  requestMentionsSalaryAnswerBank,
  type SalaryCommandOutcome,
  buildSalaryCommandOutcome,
} from "./profile-salary/salary-command-outcome";
