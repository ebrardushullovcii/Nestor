import { savedSettings, storedSettings } from "./stored-settings";
import {
  type LiveHistoryQuery,
  type LiveAssistantSettings,
  type LiveNote,
  type LiveSession,
  type LiveSessionRecord,
  type LiveSessionStatus,
  type LiveTranscriptLine,
  type LiveTurn,
} from "@nestor/contracts";
import { importLegacyLiveAssistant } from "./legacy-import";
import {
  lineValues,
  readSummary,
  toLine,
  toNote,
  toTurn,
  turnValues,
  type Row,
} from "./rows";
import { historyQuery, previousSummaries } from "./history";
import { contextBatch, tailQuery } from "./context-batch";
import { interviewReview, lookupSession } from "./call-reflections";
import { callPrep, prepChat } from "./prep-chat";
import { callPictures } from "./call-pictures";
import { callReviews } from "./call-reviews";
import { callSources } from "./call-sources";
import { callPlans } from "./call-plans";
import { callOverview } from "./call-overview";
import { forgetBackup } from "./backup";
import { prepareStatements, SESSION_SELECT } from "./statements";
import { openLiveAssistantDatabase, readTogether } from "./schema";
import { waitingWrites } from "./waiting-writes";

/**
 * Live Assistant's own SQLite file. Transcript lines and notes are only ever
 * appended; a turn is inserted once and finished once; a session row changes
 * its status, end time and optional job link. Summaries are replaceable.
 */
export interface LiveAssistantStore {
  readonly interviews: ReturnType<typeof interviewReview>;
  readonly reviews: ReturnType<typeof callReviews>;
  readonly pictures: ReturnType<typeof callPictures>;
  readonly sources: ReturnType<typeof callSources>;
  readonly plans: ReturnType<typeof callPlans>;
  readonly previousSummaries: ReturnType<typeof previousSummaries>;
  readonly contextBatch: ReturnType<typeof contextBatch>;
  readonly prepChat: ReturnType<typeof prepChat>;
  readonly overview: ReturnType<typeof callOverview>;
  /** Catalog terms from recent edits. Deleting a call forgets its contributions. */
  readonly recentSpeechTerms: () => string[];
  readonly rememberSpeechTerm: (turnId: string, term: string) => void;
  readSettings(): LiveAssistantSettings;
  writeSettings(settings: LiveAssistantSettings): void;
  insertSession(session: LiveSession): void;
  setSessionStatus(
    sessionId: string,
    status: LiveSessionStatus,
    endedAt: string | null,
  ): void;
  /** Marks every active or paused session interrupted (the app stopped mid-call). */
  interruptOpenSessions(at: string): void;
  appendLine(line: LiveTranscriptLine): void;
  insertTurn(turn: LiveTurn): void;
  finishTurn(turn: LiveTurn): void;
  appendNote(note: LiveNote): void;
  /** `roundKey`: the scheduled round it was. Without a job there is none. */
  linkJob(id: string, job: LiveSession["job"], roundKey?: string): void;
  saveSummary(id: string, text: string, error: string | null): void;
  getSession(sessionId: string): LiveSession | null;
  /** Newest first. */
  completedRounds(): Set<string>;
  listSessions(query?: LiveHistoryQuery): LiveSession[];
  /** The last `lines` lines and `turns` turns, oldest first. */
  readonly readTail: ReturnType<typeof tailQuery>;
  readRecord(sessionId: string): LiveSessionRecord | null;
  deleteSession(sessionId: string): void;
  /** Told when nothing could be saved for a while, and when it could again. */
  readonly watchSaving: ReturnType<typeof waitingWrites>["watch"];
  close(): void;
}

interface LiveAssistantStoreOptions {
  readonly filePath: string;
  /** The retired workspace file; imported once, never changed. */
  readonly legacyFilePath?: string | undefined;
}

const rows = (
  statement: { all(...args: Array<string | number>): unknown[] },
  ...args: Array<string | number>
) => statement.all(...args) as Row[];

/** What a call writes while it runs. It never fails because the file is in use. */
function writing(
  q: ReturnType<typeof prepareStatements>,
  { write }: ReturnType<typeof waitingWrites>,
): Pick<
  LiveAssistantStore,
  | "writeSettings"
  | "insertSession"
  | "setSessionStatus"
  | "interruptOpenSessions"
  | "appendLine"
  | "insertTurn"
  | "finishTurn"
  | "appendNote"
  | "linkJob"
  | "saveSummary"
> {
  return {
    writeSettings: (settings) =>
      write(() => q.writeSettings.run(savedSettings(settings))),
    insertSession: (s) =>
      write(() =>
        q.insertSession.run(
          s.id,
          s.status,
          s.title,
          s.context,
          s.startedAt,
          s.endedAt,
          s.job ? JSON.stringify(s.job) : null,
          s.interview ?? null,
          s.roundKey ?? null,
        ),
      ),
    linkJob: (id, job, roundKey) =>
      write(() =>
        q.linkJob.run(
          job ? JSON.stringify(job) : null,
          (job && roundKey) ?? null,
          id,
        ),
      ),
    setSessionStatus: (id, status, endedAt) =>
      write(() => q.setStatus.run(status, endedAt, id)),
    interruptOpenSessions: (at) => write(() => q.interrupt.run(at)),
    appendLine: (line) => write(() => q.appendLine.run(...lineValues(line))),
    insertTurn: (turn) => write(() => q.insertTurn.run(...turnValues(turn))),
    finishTurn: (t) =>
      write(() =>
        q.finishTurn.run(
          t.question,
          t.answer,
          t.status,
          t.error,
          t.firstTokenMs,
          t.totalMs,
          t.id,
        ),
      ),
    saveSummary: (id, text, error) =>
      write(() => q.saveSummary.run(id, text, error)),
    appendNote: (n) =>
      write(() =>
        q.appendNote.run(n.id, n.sessionId, n.lineId, n.body, n.createdAt),
      ),
  };
}

export function createLiveAssistantStore(
  options: LiveAssistantStoreOptions,
): LiveAssistantStore {
  const database = openLiveAssistantDatabase(options.filePath);
  if (options.legacyFilePath)
    importLegacyLiveAssistant(database, options.legacyFilePath);
  // From here on nothing waits for another program that holds the file.
  database.exec("PRAGMA busy_timeout = 0");
  const q = prepareStatements(database);
  const writes = waitingWrites(database);
  const interviews = interviewReview(database);
  const getSession = lookupSession(q.getSession);
  const prep = prepChat(database);
  const saved = callReviews(database);
  const reviews: typeof saved = {
    ...saved,
    // Minutes of work, so it waits for a busy file like the call does.
    save: (...review) => writes.write(() => saved.save(...review)),
  };
  const pictures = callPictures(database, writes.write);
  const sources = callSources(database, writes.write);
  return {
    interviews,
    reviews,
    pictures,
    sources,
    plans: callPlans(database, writes.write),
    recentSpeechTerms: () =>
      q.recentSpeechTerms.all().map((row) => String(row.term)),
    rememberSpeechTerm: (id, term) =>
      writes.write(() => q.rememberSpeechTerm.run(id, term)),
    previousSummaries: previousSummaries(database),
    prepChat: prep,
    overview: callOverview(database, SESSION_SELECT),
    contextBatch: contextBatch(database),
    readSettings: () => {
      const row = q.readSettings.get() as Row | undefined;
      return storedSettings(row && String(row.value));
    },
    ...writing(q, writes),
    getSession,
    completedRounds: () =>
      new Set(rows(q.completed).map((row) => String(row.round_key))),
    listSessions: historyQuery(database, SESSION_SELECT),
    readTail: tailQuery(database),
    readRecord: (id) => {
      return readTogether(database, () => {
        const session = getSession(id);
        if (!session) return null;
        const review = reviews.read(id);
        const used = sources.read(id);
        return {
          ...readSummary(q.summary.get(id)),
          ...(review ? { review: { ...review, pending: false } } : {}),
          ...(used ? { sources: used } : {}),
          ...interviews.afterwards(id),
          session,
          lines: rows(q.allLines, id).map(toLine),
          turns: rows(q.allTurns, id).map(toTurn),
          notes: rows(q.allNotes, id).map(toNote),
          pictures: pictures.ofCall(id),
        };
      });
    },
    deleteSession: (id) => {
      // First: a call that can't go everywhere stays, and the person is told.
      forgetBackup(options.filePath);
      prep.clear(callPrep(id));
      q.deleteSession.run(id);
    },
    watchSaving: writes.watch,
    close: () => {
      writes.close();
      database.close();
    },
  };
}
