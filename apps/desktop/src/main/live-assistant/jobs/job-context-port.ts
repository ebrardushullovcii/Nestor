import type {
  JobDetail,
  JobStage,
  LiveJobFacts,
  LiveJobLink,
  LiveJobSearch,
  LivePosting,
} from "@nestor/contracts";
import type { LiveCv } from "@nestor/live-assistant";
import {
  readInterviews,
  readJobSubmissionDate,
  readProfileWithRevision,
} from "@nestor/db/job-store";
import { getJobStore } from "../../services/job-store";
import { companyOpenings, postingUrl } from "../../services/company-openings";
import { lastSentApplication, sentContext } from "./sent-application";

export const listInterviews = () => readInterviews(getJobStore());

const link = ({ id, company, title }: LiveJobLink) => ({ id, company, title });

/** Applications first; with words, the other jobs that match come after them. */
export function searchJobs({ text, cursor }: LiveJobSearch) {
  const find = (at: string | undefined, others: JobStage[]) =>
    getJobStore().listJobs(
      { stage: "applied", sort: "recent", text, cursor: at, limit: 12 },
      others,
    );
  if (!text) {
    const { rows, nextCursor } = find(cursor, []);
    return { rows: rows.map(link), nextCursor };
  }
  const { rows, nextCursor } = find(cursor, ["resume", "shortlisted", "found"]);
  const first = cursor ? [] : find(undefined, []).rows;
  const ids = new Set(first.map(({ id }) => id));
  const rest = rows.filter(({ id }) => !ids.has(id));
  return { rows: [...first, ...rest].map(link), nextCursor };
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

/** For the person to read. The AI is given it by `preparation`. */
export function readPosting(jobId: number): LivePosting | null {
  const job = getJobStore().getJob(jobId);
  if (!job) return null;
  const { facts, description, summary } = job;
  return {
    asks: facts.minimumQualifications,
    extras: facts.preferredQualifications,
    duties: facts.responsibilities,
    text: description.trim() || (summary ?? ""),
  };
}

/**
 * The full posting stays in main. Live answers, the prep chat and mock
 * interviews can include the CV with it.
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
    includeResume && readCv(id)?.text,
  ]
    .filter(Boolean)
    .join("\n");
  return { job: prep.facts.job, context, prep };
}

/**
 * The résumé this employer got, with the answers on their form; the base
 * résumé when nothing was sent, and without a job. Having none stops nothing.
 */
export function readCv(jobId?: number): LiveCv | null {
  const sent = sentContext(jobId ? lastSentApplication(jobId) : null);
  const base = sent.resume ? "" : baseCv();
  const text = [sent.resume || base, sent.answers].filter(Boolean).join("\n\n");
  return text ? { kind: base ? "base" : "sent", text } : null;
}

const profile = () => readProfileWithRevision(getJobStore()).profile;

export const readProjects = () => profile().projects;

function baseCv() {
  const { baseResume } = profile();
  const text = baseResume?.textContent?.trim();
  return text ? "My base resume\n" + text : "";
}
