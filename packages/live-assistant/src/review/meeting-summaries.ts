import type { LiveSessionRecord } from "@nestor/contracts";
import type { LiveRoutes } from "../live-routes";
import type { LiveServices } from "../live-services";
import { callRuns } from "./call-runs";
import { readCall } from "./call-parts";
import { inOrder, isInterview, spokenRow } from "./call-text";
import { summaryMessage, summaryPrompt } from "./summary-prompt";

/** What was said in a finished call, in Markdown. */
export function createMeetingSummaries(
  services: LiveServices,
  routes: LiveRoutes,
) {
  const runs = callRuns(services);
  const save = (id: string, text: string, error: string | null) =>
    services.store.saveSummary(id, text, error);
  async function write(record: LiveSessionRecord, signal: AbortSignal) {
    const { id } = record.session;
    const model = routes.model("summary");
    if (!model)
      throw new Error(
        routes.status("summary").answer.detail ??
          "Set up an answer model first.",
      );
    const interview = isInterview(record.session);
    const rows = inOrder(record.lines).map((line) =>
      spokenRow(line, interview),
    );
    const text = await readCall<(typeof rows)[number], string>(
      { model, signal },
      rows,
      (part) =>
        model.answer({
          conversationKey: "live-summary:" + id,
          signal,
          system: summaryPrompt(interview),
          messages: [{ role: "user", text: summaryMessage(record, part) }],
          onText: () => undefined,
        }),
    );
    if (!text.trim()) throw new Error("The model returned an empty summary.");
    return text.trim();
  }
  return {
    /** The record with the summary as it stands now. */
    shown(record: LiveSessionRecord): LiveSessionRecord {
      if (!runs.pending(record.session.id)) return record;
      const text = record.summary?.text ?? "";
      return { ...record, summary: { text, error: null, pending: true } };
    },
    start: (id: string) => {
      const record = services.store.readRecord(id);
      if (!record?.session.endedAt) throw new Error("Select a finished call.");
      const { lines, notes, turns } = record;
      if (!lines.length && !notes.length && !turns.some((t) => t.question))
        return;
      runs.start(id, {
        write: (signal) => write(record, signal),
        save: (text) => save(id, text, null),
        failed: (reason) => save(id, record.summary?.text ?? "", reason),
      });
    },
    cancel: runs.cancel,
    shutdown: runs.shutdown,
  };
}
