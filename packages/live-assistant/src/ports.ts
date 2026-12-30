import type { LiveAnswerModel } from "@nestor/ai-providers";
import type {
  CandidateProject,
  LiveAssistantEvent,
  LiveAssistantSettings,
  LiveAssistantStatus,
  LiveCallPicture,
  LiveCaptionTiming,
  LiveCvKind,
  LiveDeveloperRoute,
  LiveDeveloperSettings,
  LiveImageInput,
  LiveJobFacts,
  LiveJobLink,
  LiveKeepPicture,
  LiveModelSettings,
  LiveModelTask,
  LiveOpening,
  LiveSightProblem,
  LiveSpeechWorkerInput,
  LiveSpeechWorkerOutput,
  LiveTurn,
} from "@nestor/contracts";
import type { LiveAssistantStore } from "@nestor/db";

export interface LiveAssistantDeps {
  readonly meeting?: MeetingSource;
  readonly store: LiveAssistantStore;
  /** Without it no pictures are kept. */
  readonly pictures?: PictureFiles;
  readonly resolveJob?: ResolveJob;
  readonly readCv?: ReadCv;
  readonly readProjects?: ReadProjects;
  readonly routes: LiveRouteFactories;
  /** The window in front of them. It goes out at once, so never more than that. */
  readonly captureScreen: () => Promise<LiveImageInput>;
  /** False when this computer surely has no connection. */
  readonly online?: (() => boolean) | undefined;
  readonly clock?: (() => number) | undefined;
  readonly newId?: (() => string) | undefined;
}

interface MeetingSource {
  /** The shared views in order, for a task that scrolls or is still unfolding. */
  collect(options: {
    signal: AbortSignal;
    unfolding: boolean;
    /** No longer than this, with what there is by then. */
    within?: number | undefined;
  }): Promise<readonly LiveImageInput[]>;
  /** The clear shared view on screen at that moment, when one was kept. */
  view?(at: number): LiveImageInput | undefined;
  /** Why there can be no picture right now. Every part of a call uses this answer. */
  blocked(): LiveSightProblem | undefined;
  /** Changes when another meeting replaces this one, even with the same title. */
  readonly connection?: number;
  selected(): boolean;
  sharing(): boolean;
  /** `wholeTab` ignores `cropPresentation` for this one picture. */
  capture(wholeTab?: boolean): Promise<LiveImageInput>;
  /** Unknown evidence is distinct from competing speaker signals. */
  speaker(
    start: string,
    end: string,
  ): string | { readonly mixed: true } | undefined;
}

/** What every part of the core shares: storage, the event stream, time and ids. */
export interface LiveServices {
  readonly meeting?: MeetingSource | undefined;
  readonly store: LiveAssistantStore;
  readonly pictures?: SavedPictures | undefined;
  readonly readCv: ReadCv;
  readonly readProjects: ReadProjects;
  readonly emit: (event: LiveAssistantEvent) => void;
  readonly settings: () => LiveAssistantSettings;
  readonly online: () => boolean;
  /** Milliseconds since the epoch. */
  readonly clock: () => number;
  readonly newId: () => string;
}

export interface LiveRouteFactories {
  readonly transcription: (
    settings: LiveAssistantSettings,
  ) => LiveRoute<StreamingEngine>;
  readonly answer: (choice: LiveAnswerChoice) => LiveRoute<LiveAnswerModel>;
}

/** A transcription engine or answer model built from settings, or why it can't be. */
export type LiveRoute<T> =
  | {
      readonly ok: true;
      readonly value: T;
      readonly label: string;
      readonly local?: LiveDeveloperRoute;
      /** The company and key it asks with, only to notice another. Never leaves main. */
      readonly access?: string;
      /** The company refused that key when it was last asked with it. */
      readonly refused?: boolean;
    }
  | {
      readonly ok: false;
      readonly label: string;
      readonly detail: string;
      readonly local?: LiveDeveloperRoute;
    };

export interface LiveAnswerChoice {
  /** The one chosen under AI model for that task. */
  readonly model: LiveModelSettings;
  /** A development build can have another tool answer at each of these. */
  readonly stage: "live" | "afterCall";
  readonly task?: Exclude<LiveModelTask, "chat">;
  readonly developer: LiveDeveloperSettings;
}

/** Rebuilt on configuration changes outside popup preferences; read on every chunk and question. */
export interface LiveRoutes {
  readonly engine: () => StreamingEngine | null;
  readonly model: (
    task?: LiveAnswerTask,
    audioFor?: LiveModelTask,
  ) => LiveAnswerModel | null;
  readonly status: (
    task?: LiveModelTask,
  ) => Omit<LiveAssistantStatus, "hotkeyConflicts">;
  readonly rebuild: (settings: LiveAssistantSettings) => boolean;
}

/** What a model is wanted for. Practice has no model of its own to choose. */
type LiveAnswerTask = LiveModelTask | "practice";

export interface StreamingEngine {
  label: string;
  launch: LaunchSpeech;
}

export type LaunchSpeech = (on: {
  message: (output: LiveSpeechWorkerOutput) => void;
  exit: (reason: string) => void;
}) => SpeechProcess;

/** One process that turns sound into words. */
interface SpeechProcess {
  send(this: void, input: LiveSpeechWorkerInput): void;
  /** `now`: it no longer answers, so asking it to close is no use. */
  stop(this: void, now: boolean): void;
}

/** What the recognizer has of the current phrase. */
export interface Heard {
  readonly timing?: LiveCaptionTiming | undefined;
  readonly alternateTerm?: string | undefined;
  readonly revision?: { before: string; revised: string } | undefined;
  readonly text: string;
  /** Its average certainty, 0 to 1, when known. */
  readonly confidence?: number | undefined;
  /** started: a voice, no words yet. settled: a pause, the phrase may go on. */
  readonly phase?: "started" | "settled" | undefined;
}

export type PictureFile = Pick<
  LiveCallPicture,
  "id" | "sessionId" | "mimeType"
>;

/** Where the pictures themselves are. The store has a row about each. */
export interface PictureFiles {
  /** Makes it smaller where that costs no detail, and says what it wrote. */
  readonly write: (
    place: Omit<PictureFile, "mimeType">,
    image: LiveImageInput,
  ) => Pick<LiveCallPicture, "mimeType" | "byteSize">;
  /** Null when it is gone. */
  readonly read: (file: PictureFile) => Uint8Array | null;
  readonly remove: (file: PictureFile) => void;
  readonly removeCall: (sessionId: string) => void;
  /** Removes every other picture. Returns the ids of those that have no file. */
  readonly tidy: (saved: readonly PictureFile[]) => readonly string[];
}

/** What a call needs of them, and what the person can do with them. */
export interface SavedPictures {
  /** Never throws: an answer doesn't depend on it. */
  readonly save: (turn: LiveTurn, images: readonly LiveImageInput[]) => void;
  readonly read: (id: string) => LiveImageInput | null;
  readonly keep: (input: LiveKeepPicture) => void;
  readonly remove: (id: string) => void;
  readonly removeAll: () => void;
  /** The running call has some in memory, which must not go out again. */
  readonly whenAllRemoved: (then: () => void) => void;
  /** The call is deleted, and its rows with it. */
  readonly removeCall: (sessionId: string) => void;
  readonly used: () => { count: number; bytes: number };
  /** What is too old or was left behind goes. What can't be deleted now goes next time. */
  readonly clean: () => void;
  readonly close: () => void;
}

/** The person's CV as text, with their answers on the form where one was sent. */
export interface LiveCv {
  readonly kind: LiveCvKind;
  readonly text: string;
}

/** For a job what its employer received, else the base CV. Null without any. */
type ReadCv = (jobId?: number) => LiveCv | null;

/** The projects in the Job Finder profile, as they are there now. */
type ReadProjects = () => readonly CandidateProject[];

/** `context`: the posting and the CV as one text, as asked for. */
export type ResolveJob = (
  id: number,
  resume: boolean,
  includePosting?: boolean,
) => Resolved;

export type Resolved = {
  job: LiveJobLink;
  context: string;
  prep: JobPreparation;
};

export interface JobPreparation {
  facts: LiveJobFacts;
  posting: string;
  openings: (
    signal: AbortSignal,
  ) => Promise<{ roles: LiveOpening[]; source: string; partial: boolean }>;
}
