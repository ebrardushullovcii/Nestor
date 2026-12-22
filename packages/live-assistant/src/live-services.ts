import type {
  LiveAssistantEvent,
  LiveAudioChunkInput,
  LiveImageInput,
  LiveAssistantSettings,
  LiveSightProblem,
} from "@nestor/contracts";
import type { LiveAssistantStore } from "@nestor/db";

import type { LiveRouteFactories } from "./live-routes";
import type { ResolveJob } from "./session/session-controller";

interface MeetingSource {
  overlapping?(start: string, end: string): readonly string[] | undefined;
  readonly overlap?: {
    write(chunk: LiveAudioChunkInput): void;
    clear(): void;
    recover(
      chunk: LiveAudioChunkInput,
      signal: AbortSignal,
      names: readonly string[],
    ): Promise<
      readonly { text: string; speakerName?: string | undefined }[] | undefined
    >;
  };
  /** The shared views in order, for a task that scrolls or is still unfolding. */
  collect(options: {
    signal: AbortSignal;
    unfolding: boolean;
  }): Promise<readonly LiveImageInput[]>;
  /** The clear shared view on screen at that moment, when one was kept. */
  view?(at: number): LiveImageInput | undefined;
  /** Why there can be no picture right now. Every part of a call uses this answer. */
  blocked(): LiveSightProblem | undefined;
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

export interface LiveAssistantDeps {
  readonly meeting?: MeetingSource;
  readonly store: LiveAssistantStore;
  readonly resolveJob?: ResolveJob;
  readonly routes: LiveRouteFactories;
  readonly captureScreen: () => Promise<LiveImageInput>;
  readonly clock?: (() => number) | undefined;
  readonly newId?: (() => string) | undefined;
}

/** What every part of the core shares: storage, the event stream, time and ids. */
export interface LiveServices {
  readonly meeting?: MeetingSource | undefined;
  readonly store: LiveAssistantStore;
  readonly emit: (event: LiveAssistantEvent) => void;
  readonly settings: () => LiveAssistantSettings;
  /** Milliseconds since the epoch. */
  readonly clock: () => number;
  readonly newId: () => string;
}

export const isoAt = (ms: number): string => new Date(ms).toISOString();

export function servicesFor(
  deps: Pick<LiveAssistantDeps, "store" | "clock" | "newId" | "meeting">,
  listeners: ReadonlySet<(event: LiveAssistantEvent) => void>,
  settings: () => LiveAssistantSettings,
): LiveServices {
  return {
    store: deps.store,
    meeting: deps.meeting,
    // A window that can't show something must not stop the call itself.
    emit: (event) =>
      listeners.forEach((listener) => {
        try {
          listener(event);
        } catch (error) {
          console.error(`[Live Assistant] "${event.type}" failed.`, error);
        }
      }),
    settings,
    clock: deps.clock ?? Date.now,
    newId: deps.newId ?? (() => globalThis.crypto.randomUUID()),
  };
}
