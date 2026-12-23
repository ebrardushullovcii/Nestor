import { LIVE_MISSING_SOUND, type LiveTranscriptLine } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import type { SoundSpan } from "./sound-backlog";
import type { TranscribedChunk } from "./transcribed-chunk";

export function speechLink(
  result: Pick<
    TranscribedChunk,
    "chunk" | "mixed" | "utteranceId" | "recovered"
  >,
  identify: () => string,
  services: LiveServices,
) {
  const { chunk } = result;
  if (chunk.speaker !== "them") return { speaker: undefined, link: {} };
  const speaker = result.mixed
    ? { mixed: true as const }
    : services.settings().questions.speakerNames
      ? services.meeting?.speaker(chunk.startedAt, chunk.endedAt)
      : undefined;
  return {
    speaker,
    link: {
      utteranceId: result.utteranceId ?? identify(),
      ...(typeof speaker === "string" ? { speakerName: speaker } : {}),
      ...(result.recovered?.speakerName
        ? { speakerName: result.recovered.speakerName }
        : {}),
    },
  };
}

/** Never a silent gap: the transcript says where words are missing. */
export function storeGap(
  services: LiveServices,
  session: SessionController,
  span: SoundSpan,
) {
  const open = session.current();
  if (!open) return;
  const ms = Date.parse(span.endedAt) - Date.parse(span.startedAt);
  const length =
    ms < 90_000
      ? Math.max(1, Math.round(ms / 1000)) + " seconds"
      : Math.round(ms / 60_000) + " minutes";
  const line: LiveTranscriptLine = {
    ...span,
    id: services.newId(),
    sessionId: open.id,
    seq: session.nextLineSeq(),
    speaker: "them",
    text: `[About ${length} missing here]`,
    engine: LIVE_MISSING_SOUND,
    engineMs: 0,
  };
  services.store.appendLine(line);
  services.emit({ type: "line", line });
}

export function storeLine(
  services: LiveServices,
  {
    session,
    onOwn,
  }: { session: SessionController; onOwn: (line: LiveTranscriptLine) => void },
  state: {
    result: TranscribedChunk;
    link: ReturnType<typeof speechLink>["link"];
  },
) {
  const { result, link } = state;
  const { chunk } = result;
  const line: LiveTranscriptLine = {
    id: services.newId(),
    ...link,
    sessionId: chunk.sessionId,
    seq: session.nextLineSeq(),
    speaker: chunk.speaker,
    text: result.text!,
    startedAt: chunk.startedAt,
    endedAt: chunk.endedAt,
    engine: result.engine,
    engineMs: result.engineMs,
  };
  services.store.appendLine(line);
  services.emit({ type: "line", line });
  if (chunk.speaker === "me") onOwn(line);
  return line;
}
