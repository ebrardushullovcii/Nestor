import type {
  JobDetail,
  LiveJobFacts,
  LiveJobLink,
  LiveJobSearch,
} from "@nestor/contracts";
import {
  readInterviews,
  readJobSubmissionDate,
  readProfileWithRevision,
} from "@nestor/db/job-store";
import { getJobStore } from "../services/job-store";
import { companyOpenings, postingUrl } from "../services/company-openings";
import { lastSentApplication, sentContext } from "./sent-application";

export const listInterviews = () => readInterviews(getJobStore());

const link = ({ id, company, title }: LiveJobLink) => ({ id, company, title });
export function searchJobs({ text, cursor }: LiveJobSearch) {
  const { rows, nextCursor } = getJobStore().listJobs(
    { stage: "applied", sort: "recent", text, cursor, limit: 12 },
    text ? ["resume", "shortlisted", "found"] : [],
  );
  return { rows: rows.map(link), nextCursor };
}

function advertisedPay(job: JobDetail) {
  if (job.salaryText?.trim()) return job.salaryText;
  const { min, max, currency } = job.salary ?? {};
  if (min == null && max == null) return null;
  const amount =
    min == null
      ? "Up to " + max
      : max == null
        ? "From " + min
        : min === max
          ? String(min)
          : min + "–" + max;
  return [currency, amount].filter(Boolean).join(" ");
}

function preparation(posting: JobDetail) {
  const { board, openings } = companyOpenings(posting);
  const { team, department, keySkills, responsibilities } = posting.facts;
  const facts: LiveJobFacts = {
    job: link(posting),
    domain: posting.facts.employerDomain,
    source: posting.sourceLabel,
    url: postingUrl(posting.url),
    postedAt: posting.postedAt,
    location: [
      posting.location,
      ...posting.workModes.filter(
        (mode) => !posting.location.toLowerCase().includes(mode.toLowerCase()),
      ),
    ]
      .filter(Boolean)
      .join(" · "),
    submittedAt: readJobSubmissionDate(getJobStore(), posting.id),
    team: [department, team].filter(Boolean).join(" · "),
    pay: advertisedPay(posting),
    skills: keySkills.slice(0, 10),
    overview: (
      posting.summary ||
      responsibilities.slice(0, 3).join(" ") ||
      posting.description
    ).slice(0, 480),
    board,
  };
  const text = [
    "Job posting",
    posting.company,
    posting.title,
    facts.domain,
    facts.team,
    facts.location,
    posting.employmentType,
    posting.seniority,
    facts.pay && "Advertised pay: " + facts.pay,
    keySkills.join(", "),
    ...responsibilities,
    ...posting.facts.minimumQualifications,
    posting.description || posting.summary,
  ]
    .filter(Boolean)
    .join("\n");
  return { facts, posting: text, openings };
}

/**
 * The full posting stays in main. Live answers and mock interviews can include
 * what was sent: the résumé this employer got (the base résumé when nothing
 * was sent) and the answers on their form.
 */
export function resolveJob(
  id: number,
  includeResume: boolean,
  includePosting = true,
) {
  const posting = getJobStore().getJob(id);
  if (!posting)
    throw new Error(
      "That job is no longer available. Choose another job or clear the link.",
    );
  const prep = preparation(posting);
  const context = [
    includePosting && prep.posting,
    ...(includeResume ? whatWasSent(id) : []),
  ]
    .filter(Boolean)
    .join("\n");
  return { job: prep.facts.job, context, prep };
}

function whatWasSent(id: number) {
  const sent = sentContext(lastSentApplication(id));
  if (sent.resume) return [sent.resume, sent.answers];
  const base =
    readProfileWithRevision(getJobStore()).profile.baseResume?.textContent;
  if (!base)
    throw new Error(
      "No base resume found. Uncheck the resume option to continue.",
    );
  return ["My base resume", base, sent.answers];
}
