import { LIVE_ANSWER_LABELS, LIVE_INTERVIEWS } from "@nestor/contracts";
import type {
  LiveExportResult,
  LiveReviewedAnswer,
  LiveSessionRecord,
  LiveTurn,
} from "@nestor/contracts";
import { isInterview } from "./call-text";

/** In the person's own time, like in the app. */
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB");
const dayAndTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    dateStyle: "long",
    timeStyle: "short",
  });

function speakerOf(
  { speakerName, speaker }: LiveSessionRecord["lines"][number],
  session: LiveSessionRecord["session"],
) {
  if (speakerName || speaker === "me") return speakerName ?? "You";
  return isInterview(session) ? "Interviewer" : "Them";
}

/** What was heard, when the person edited it before asking. */
function heardNote(turn: LiveTurn): string {
  return turn.sentAs === "edited" && turn.heard
    ? `\n\n_They said: ${turn.heard}_`
    : "";
}

function statusNote(turn: LiveTurn): string {
  if (turn.status === "done" || turn.status === "skipped") return "";
  return `\n\n_${turn.status}${turn.error ? `: ${turn.error}` : ""}_`;
}

function turnMarkdown(turn: LiveTurn): string {
  const heading = turn.question.trim() || `(${turn.trigger.replace("_", " ")})`;
  const { length } = turn.attachments;
  const images = length
    ? `\n\n_${length === 1 ? "1 picture" : `${length} pictures`} attached_`
    : "";
  const files = (turn.files ?? []).map(({ name }) => `\n\n_${name} attached_`);
  const answer =
    turn.status === "skipped"
      ? `_No answer needed: ${turn.answer.trim()}_`
      : turn.answer.trim() || "_No answer._";
  return `### ${time(turn.createdAt)} ${heading}${heardNote(turn)}${images}${files.join("")}\n\n${answer}${statusNote(turn)}`;
}

function answerMarkdown(answer: LiveReviewedAnswer): string {
  const { question, topic, label, said, good, missing, stronger } = answer;
  return [
    `### ${question}`,
    [topic, LIVE_ANSWER_LABELS[label]].filter(Boolean).join(" · "),
    said && `> ${said.replace(/\n+/gu, " ")}`,
    good && `**What was good:** ${good}`,
    missing && `**What was missing:** ${missing}`,
    stronger && `**A stronger answer:** ${stronger}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function reviewMarkdown({ review }: LiveSessionRecord): string | null {
  if (!review) return null;
  const { answers, practice, again } = review;
  const points = practice.map(
    ({ title, why, question }) =>
      `- **${title}**${why ? `: ${why}` : ""}\n  Practice with: ${question}`,
  );
  const sections = [
    answers.length > 0 &&
      ["## How you answered", ...answers.map(answerMarkdown)].join("\n\n"),
    points.length > 0 && `## What to practice\n\n${points.join("\n")}`,
    again && `## Also in earlier interviews\n\n${again}`,
  ].filter(Boolean);
  return sections.join("\n\n") || null;
}

function sessionMarkdown(record: LiveSessionRecord): string {
  const { session } = record;
  const sections = [
    `# ${session.title}`,
    `Started ${dayAndTime(session.startedAt)}${session.endedAt ? `, ended ${dayAndTime(session.endedAt)}` : ""}.`,
    session.interview ? LIVE_INTERVIEWS[session.interview] : null,
    session.job
      ? `Job Finder · ${session.job.company} — ${session.job.title} (#${session.job.id})`
      : null,
    record.reflection
      ? [
          "## Interview progress",
          record.reflection.result,
          record.reflection.goal && "Next time — " + record.reflection.goal,
        ]
          .filter(Boolean)
          .join("\n\n")
      : null,
    record.summary?.text
      ? // Its topics are headings too, one level below this one.
        `## Meeting summary\n\n${record.summary.text.replace(/^#+ /gmu, "### ")}`
      : null,
    reviewMarkdown(record),
    session.context.trim() ? `## Context\n\n${session.context.trim()}` : null,
    `## Questions and answers\n\n${record.turns.map(turnMarkdown).join("\n\n") || "_None._"}`,
    record.notes.length > 0
      ? `## Notes\n\n${record.notes.map((note) => `- ${note.body}`).join("\n")}`
      : null,
    `## Transcript\n\n${record.lines.map((line) => `**${speakerOf(line, session)}** ${time(line.startedAt)}: ${line.text}`).join("\n\n") || "_Empty._"}`,
  ];
  return `${sections.filter((section) => section !== null).join("\n\n")}\n`;
}

/** The day on the person's own clock, sorted by name: 2026-12-25. */
function day(startedAt: string): string {
  const date = new Date(startedAt);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
}

function fileStem(record: LiveSessionRecord): string {
  const slug = record.session.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-|-$/gu, "");
  return `${slug || "call"}-${day(record.session.startedAt)}`;
}

export function exportSession(
  record: LiveSessionRecord,
  format: "markdown" | "json",
): LiveExportResult {
  return format === "json"
    ? {
        fileName: `${fileStem(record)}.json`,
        mimeType: "application/json",
        content: `${JSON.stringify(record, null, 2)}\n`,
      }
    : {
        fileName: `${fileStem(record)}.md`,
        mimeType: "text/markdown",
        content: sessionMarkdown(record),
      };
}
