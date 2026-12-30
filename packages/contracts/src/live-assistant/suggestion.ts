import type { LiveSightProblem } from "./events";

/** The meeting picture that goes with a question about the screen. */
export type LiveSuggestionPicture =
  | { readonly state: "taking" }
  /** `id` reads the pictures through `readTurnImages`. */
  | { readonly state: "ready"; readonly id: string }
  /** The question still sends, as text. */
  | ({ readonly state: "missing" } & LiveSightProblem);

/** Something they finished saying, offered to the person to send, edit or dismiss. Never stored. */
export interface LiveSuggestion {
  readonly startedAt?: string;
  readonly spans?: readonly { startedAt: string; heardAt: string }[];
  /** The recognizer was unsure; it may not have been English. */
  readonly unclear?: boolean;
  readonly closing?: boolean;
  readonly speakerName?: string;
  readonly mixed?: boolean;
  /** Set when the question is about the screen and pictures are on. */
  readonly picture?: LiveSuggestionPicture;
  /** Answered aloud, followed by a newer question, or old: a quiet line now. */
  readonly passed?: boolean;
  /** The AI decided that it needs no answer. Offered until they ask something else. */
  readonly skipped?: boolean;
  readonly update?: boolean;
  readonly continued?: boolean;
  /** The task changed while the person was already answering it. */
  readonly changed?: boolean;
  /** The captions were behind, so this was asked a while ago. */
  readonly late?: boolean;
  /** Identifies the same stretch of call audio across chunks, edits and replies. */
  readonly utteranceId?: string;
  readonly id: string;
  readonly text: string;
  readonly heardAt: string;
}

/** What pressing Answer asks at this moment, and the card that shows it. */
export interface LiveCurrentQuestion {
  readonly text: string;
  readonly heardAt?: string;
  readonly card?: string;
  /** Answer was pressed, and its answer is not on screen yet. */
  readonly pressed?: boolean;
  /** Said behind a question that was pressed for, too late to go with it. */
  readonly adds?: boolean;
  /** They are still in its last sentence. */
  readonly unfinished?: boolean;
  /** A pause has ended the caption, but this question is still open. */
  readonly waitingFor?: "continuation" | "check";
}
