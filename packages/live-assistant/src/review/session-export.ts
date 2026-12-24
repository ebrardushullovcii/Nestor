import { LIVE_INTERVIEWS } from "@nestor/contracts";
import type {
  LiveExportResult,
  LiveSessionRecord,
  LiveTurn,
} from "@nestor/contracts";

const time = (iso: string) => iso.slice(11, 19);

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
  const images =
    turn.attachments.length > 0
      ? `\n\n_${turn.attachments.length} image(s) attached_`
      : "";
  const files = (turn.files ?? []).map(({ name }) => `\n\n_${name} attached_`);
  const answer =
    turn.status === "skipped"
      ? `_No answer needed: ${turn.answer.trim()}_`
      : turn.answer.trim() || "_No answer._";
  return `### ${time(turn.createdAt)} ${heading}${heardNote(turn)}${images}${files.join("")}\n\n${answer}${statusNote(turn)}`;
}

function sessionMarkdown(record: LiveSessionRecord): string {
  const { session } = record;
  const sections = [
    `# ${session.title}`,
    `Started ${session.startedAt}${session.endedAt ? `, ended ${session.endedAt}` : ""}.`,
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
      ? `## Meeting summary\n\n${record.summary.text}`
      : null,
    session.context.trim() ? `## Context\n\n${session.context.trim()}` : null,
    `## Questions and answers\n\n${record.turns.map(turnMarkdown).join("\n\n") || "_None._"}`,
    record.notes.length > 0
      ? `## Notes\n\n${record.notes.map((note) => `- ${note.body}`).join("\n")}`
      : null,
    `## Transcript\n\n${record.lines.map((line) => `**${line.speakerName ?? line.speaker}** ${time(line.startedAt)}: ${line.text}`).join("\n\n") || "_Empty._"}`,
  ];
  return `${sections.filter((section) => section !== null).join("\n\n")}\n`;
}

function fileStem(record: LiveSessionRecord): string {
  const slug = record.session.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-|-$/gu, "");
  return `${slug || "call"}-${record.session.startedAt.slice(0, 10)}`;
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
