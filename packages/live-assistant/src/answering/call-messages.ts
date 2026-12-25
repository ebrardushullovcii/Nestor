import type { LiveAnswerMessage } from "@nestor/ai-providers";
import type {
  LiveFile,
  LiveTranscriptLine,
  LiveTurn,
  LiveTurnTrigger,
} from "@nestor/contracts";
import { WAIT_MARKER } from "./answer-verdict";
import type { HistoryEntry } from "./call-history";

const TRIGGER_ASKS: Record<LiveTurnTrigger, string> = {
  detected_question: `They just asked me this. Answer it now, starting with the answer itself. Only if they broke off in the middle of the sentence, so that nobody could answer it yet, reply "${WAIT_MARKER}" and nothing else.`,
  answer_now:
    "Answer the current question below, which may be a live partial caption. If the task is still unclear, give the one short question I ask them to clear it up instead of guessing the rest.",
  screenshot:
    "Use the screenshot sent with this to answer the supplied question. If there is no question, solve the foreground task. Ignore old chat messages and previous questions in the background. If no task is visible, briefly say what you can see and ask what to focus on.",
  typed: "Current request from the user. Answer only this request.",
  suggestion: "Answer this question from the call.",
};

const LEFT_OFF: Partial<Record<LiveTurn["status"], string>> = {
  cancelled: "I stopped your last answer early. Don't assume I said it.\n\n",
  failed: "Your last answer broke off; above is its beginning.\n\n",
  streaming:
    "Your last answer is still being written beside this one; above is its beginning.\n\n",
};

/** `before`: the answer above it. */
export function transcriptBlock(
  lines: readonly LiveTranscriptLine[],
  before: LiveTurn | undefined,
): string {
  const leftOff = (before?.answer && LEFT_OFF[before.status]) || "";
  if (lines.length === 0)
    return `${leftOff}Transcript: ${before ? "(nothing new)" : "(nothing yet)"}`;
  const heading = before
    ? "Transcript since the previous answer:"
    : "Transcript, oldest first:";
  return `${leftOff}${heading}\n${lines.map((line) => `[${line.speakerName ? "them / " + line.speakerName : line.speaker}] ${line.text}`).join("\n")}`;
}

function fileText({ name, text, cut }: LiveFile) {
  const part = cut ? " (only its beginning, the rest is too long)" : "";
  return `File I attached, ${JSON.stringify(name)}${part}:\n${text}\nEnd of ${JSON.stringify(name)}.\n\n`;
}
export function askText({
  trigger,
  question,
  files = [],
}: Pick<LiveTurn, "trigger" | "question"> & {
  files?: readonly LiveFile[] | undefined;
}) {
  const label = trigger === "detected_question" ? "They said" : "Question";
  const ask = question.trim()
    ? `${TRIGGER_ASKS[trigger]}\n${label}: ${question.trim()}`
    : files.length
      ? "I attached this without a question. Say in two or three sentences what it is and what matters in it for this call."
      : TRIGGER_ASKS[trigger];
  return files.map(fileText).join("") + ask;
}

/** Its pictures can't go along. */
export const isGone = ({ turn, images }: HistoryEntry) =>
  turn.attachments.length > 0 && !images.length;

/** In the place of pictures that can't go along. */
function goneText(entry: HistoryEntry) {
  const count = entry.turn.attachments.length;
  if (!isGone(entry)) return "";
  return `\n\n[${count === 1 ? "A picture" : count + " pictures"} sent with this question can't be included any more. Your answer to it is what is left.]`;
}

// Built only from what is stored and the pictures as they were sent, so an
// answered question reads the same in every later request and the
// conversation only grows at the end.
export function earlierMessages(
  history: readonly HistoryEntry[],
): LiveAnswerMessage[] {
  return history.flatMap((entry, index) => [
    {
      role: "user" as const,
      text: `${transcriptBlock(entry.lines, history[index - 1]?.turn)}\n\n${askText(entry.turn)}${goneText(entry)}`,
      images: entry.images,
    },
    // A file or picture whose answer was stopped or failed before its first word.
    ...(entry.turn.answer
      ? [{ role: "assistant" as const, text: entry.turn.answer }]
      : []),
  ]);
}
