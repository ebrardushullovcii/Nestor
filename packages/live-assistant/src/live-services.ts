import type {
  LiveAssistantEvent,
  LiveAudioChunkInput,
  LiveImageInput,
  LiveAssistantSettings,
} from "@nestor/contracts";
import type { LiveAssistantStore } from "@nestor/db";

import type { LiveRouteFactories } from "./live-routes";
import type { ResolveJob } from "./session/session-controller";

export interface LiveSharedViews {
  readonly images: readonly LiveImageInput[];
  readonly version: string;
  readonly lifetime: AbortSignal;
  readonly current: () => boolean;
  readonly preview: (image: LiveImageInput) => LiveImageInput;
}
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
  collect?(options: {
    signal: AbortSignal;
    after?: string;
    unfolding: boolean;
  }): Promise<LiveSharedViews>;
  selected(): boolean;
  sharing(): boolean;
  capture(): Promise<LiveImageInput>;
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
    emit: (event) => listeners.forEach((listener) => listener(event)),
    settings,
    clock: deps.clock ?? Date.now,
    newId: deps.newId ?? (() => globalThis.crypto.randomUUID()),
  };
}
