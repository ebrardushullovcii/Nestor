import {
  LiveSourcesFor,
  LiveAddNoteInputSchema,
  LiveExportInputSchema,
  type LiveAddNoteInput,
  type LiveExportInput,
  type LiveExportResult,
  type LiveNote,
  type LiveOverview,
  type LiveHistoryQuery,
  type LiveLinkJob,
  LiveLinkJobSchema,
  type LiveSession,
  type LiveSessionRecord,
} from "@nestor/contracts";
import { isoAt, type LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import type { afterCall } from "./after-call";
import type { SavedPictures } from "./saved-pictures";
import { exportSession } from "./session-export";

/** Past calls: list, read, annotate, export and delete. */
export interface SessionReview {
  readonly pictures?: SavedPictures | undefined;
  readonly linkJob: (input: LiveLinkJob) => void;
  readonly summarize: (sessionId: string) => void;
  readonly reviewAnswers: (sessionId: string) => void;
  readonly completedRounds: () => Set<string>;
  readonly overview: () => LiveOverview;
  readonly listSessions: (query?: LiveHistoryQuery) => LiveSession[];
  readonly getSession: (sessionId: string) => LiveSessionRecord | null;
  readonly addNote: (input: LiveAddNoteInput) => LiveNote;
  readonly exportSession: (input: LiveExportInput) => LiveExportResult;
  readonly deleteSession: (sessionId: string) => void;
}

export function createSessionReview(
  services: LiveServices,
  deps: {
    session: Pick<SessionController, "current" | "link">;
    resolveJob:
      | ((
          id: number,
          resume: boolean,
        ) => { job: NonNullable<LiveSession["job"]> })
      | undefined;
  },
  written: ReturnType<typeof afterCall>,
): SessionReview {
  const record = (sessionId: string) => {
    const found = services.store.readRecord(sessionId);
    if (!found) throw new Error("That call no longer exists.");
    return found;
  };
  return {
    pictures: services.pictures,
    completedRounds: () => services.store.completedRounds(),
    overview() {
      const now = services.clock();
      const today = new Date(now);
      const month = new Date(today.getFullYear(), today.getMonth(), 1);
      return services.store.overview(month.toISOString(), now);
    },
    listSessions: (query) => services.store.listSessions(query),
    getSession(sessionId) {
      const found = services.store.readRecord(sessionId);
      return found && written.shown(found);
    },
    summarize: written.summarize,
    reviewAnswers: written.review,
    linkJob(input) {
      const { sessionId, jobId, roundKey } = LiveLinkJobSchema.parse(input);
      const session = services.store.getSession(sessionId);
      // The running call changes what its answers know as well.
      if (sessionId === deps.session.current()?.id)
        return deps.session.link(jobId, roundKey);
      if (!session) throw new Error("That call no longer exists.");
      const job = jobId ? deps.resolveJob?.(jobId, false).job : undefined;
      if (jobId && !job) throw new Error("Job Finder is unavailable.");
      services.store.linkJob(sessionId, job, roundKey);
      const sources = services.store.sources.read(sessionId);
      const linked = { before: !!session.job, now: !!job };
      if (sources)
        services.store.sources.save(sessionId, {
          ...LiveSourcesFor(sources, linked),
          // It is over: linking a job now doesn't mean it had them.
          projects: sources.projects,
        });
      services.emit({ type: "history" });
    },
    addNote(input) {
      const parsed = LiveAddNoteInputSchema.parse(input);
      const note: LiveNote = {
        id: services.newId(),
        ...parsed,
        createdAt: isoAt(services.clock()),
      };
      services.store.appendNote(note);
      return note;
    },
    exportSession(input) {
      const parsed = LiveExportInputSchema.parse(input);
      return exportSession(record(parsed.sessionId), parsed.format);
    },
    deleteSession(sessionId) {
      if (sessionId === deps.session.current()?.id)
        throw new Error("End the call before deleting it.");
      written.cancel(sessionId);
      services.store.deleteSession(sessionId);
      services.pictures?.removeCall(sessionId);
      services.emit({ type: "history" });
    },
  };
}
