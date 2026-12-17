/** One recorded chunk of one speaker's audio. */
export interface LiveAudioChunk {
  readonly speaker: "me" | "them";
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly language: string;
}

/**
 * Speech to text, chosen in Settings. Returns the chunk's text, or null when
 * it held no words. Throws when the engine itself failed.
 */
export interface LiveTranscriptionEngine {
  readonly id: string;
  readonly label: string;
  transcribe(
    chunk: LiveAudioChunk,
    signal: AbortSignal,
  ): Promise<string | null>;
}
