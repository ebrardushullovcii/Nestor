import type { LiveAudioChunkInput } from "@nestor/contracts";

/** A final caption for one stretch of speech, ready to store and group. */
export interface TranscribedChunk {
  readonly recovered?: { speakerName?: string | undefined };
  readonly mixed?: boolean;
  /** The recognizer was unsure of its own words, as with another language. */
  readonly unclear?: boolean;
  readonly utteranceId?: string;
  readonly chunk: LiveAudioChunkInput;
  /** null: the chunk held no speech. */
  readonly text: string | null;
  readonly engine: string;
  readonly engineMs: number;
}
