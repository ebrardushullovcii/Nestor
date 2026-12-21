/** [name, button, what is sent, what it does in Settings, uses AI, advanced] */
export const automationOptions = {
  autoCompact: [
    "Summarize older context during calls",
    "Update live summary",
    "",
    "Live answers carry the whole call. When a long call nears the limit, your Compaction model summarizes the oldest part instead of leaving it out.",
    true,
    true,
  ],
  autoSummary: [
    "Summarize after each call",
    "Generate summary",
    "Get meeting notes and feedback on spoken replies. Your AI provider receives the transcript, questions, notes and call context.",
    "",
    true,
    false,
  ],
  autoBrief: [
    "Prepare the job brief",
    "Summarize job with AI",
    "Your AI provider receives the posting, call context and available listings.",
    "When you start a call linked to a job, summarizes the posting for quick reference.",
    true,
    false,
  ],
  autoCompany: [
    "Summarize the company",
    "Summarize company with AI",
    "Your AI provider receives the posting and available listings.",
    "When you start a call linked to a job, summarizes the company from the posting and listings.",
    true,
    false,
  ],
  autoRoles: [
    "Find other roles",
    "Find roles",
    "Check public listings or saved jobs for advertised pay. No AI credits.",
    "When you start a call linked to a job, looks up the company’s other open roles and their pay. No AI.",
    false,
    true,
  ],
  autoCompare: [
    "Compare roles with AI",
    "Compare roles with AI",
    "Your AI provider receives the posting and listed roles, including advertised pay.",
    "When other roles are found, compares them with this posting.",
    true,
    true,
  ],
} as const;
export type AutomationKey = keyof typeof automationOptions;
