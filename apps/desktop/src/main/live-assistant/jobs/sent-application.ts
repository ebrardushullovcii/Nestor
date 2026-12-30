import type {
  ApplicationDetails,
  LiveSentApplication,
} from "@nestor/contracts";
import { readLatestSentApplication } from "../../services/latest-sent-application";

/**
 * The latest read for each job. Answer context is built synchronously when a
 * call starts, so the routes that start one read the job here first.
 */
const latest = new Map<number, LiveSentApplication | null>();

type SentResume = NonNullable<ApplicationDetails["sentResume"]>;
function resumeOf(sent: SentResume, fallbackName: string | null) {
  const name = "fileName" in sent ? sent.fileName : null;
  return {
    fileName: name ?? fallbackName,
    level: sent.level,
    text: sent.textContent?.trim() || null,
  };
}

function fromDetails(details: ApplicationDetails): LiveSentApplication {
  const { reviewCard: card, sentResume, receipt, application } = details;
  return {
    sentAt: receipt?.verifiedAt ?? application.submittedAt,
    site: card?.siteLabel ?? null,
    resume: sentResume ? resumeOf(sentResume, details.resumeFileName) : null,
    answers: (card?.answers ?? []).map(({ question, answer, written }) => ({
      question,
      answer,
      written,
    })),
    letter: card?.letter?.text.trim() || null,
  };
}

/** What the most recent sent application for this job submitted, or null. */
export async function readSentApplication(
  jobId: number,
): Promise<LiveSentApplication | null> {
  const details = await readLatestSentApplication(jobId);
  const found = details ? fromDetails(details) : null;
  latest.set(jobId, found);
  return found;
}

/** Rereads a job's sent application before a call or practice reads it. */
export async function refreshed<T>(input: T, jobId?: number | null | false) {
  if (jobId) await readSentApplication(jobId).catch(() => latest.delete(jobId));
  return input;
}

export const lastSentApplication = (jobId: number) => latest.get(jobId);

const LEVELS: Record<string, string> = {
  light: "lightly tailored",
  tailored: "tailored",
  aggressive: "aggressively tailored",
};

/** The answer model's view: the résumé they hold, and what the form told them. */
export function sentContext(sent: LiveSentApplication | null | undefined) {
  if (!sent) return { resume: "", answers: "" };
  const level = sent.resume?.level ? LEVELS[sent.resume.level] : undefined;
  const resume = sent.resume?.text
    ? [
        "The résumé I sent this employer" + (level ? ` (${level})` : ""),
        sent.resume.text,
      ].join("\n")
    : "";
  const answers = [
    sent.answers.length
      ? "My answers on their application form:\n" +
        sent.answers.map((a) => `- ${a.question}: ${a.answer}`).join("\n")
      : "",
    sent.letter ? "The cover letter I sent:\n" + sent.letter : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { resume, answers };
}
