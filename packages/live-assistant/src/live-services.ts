import type {
  LiveAssistantEvent,
  LiveImageInput,
  LiveAssistantSettings,
  LiveSightProblem,
} from "@nestor/contracts";
import type { LiveAssistantStore } from "@nestor/db";

import type { LiveRouteFactories } from "./live-routes";
import {
  savedPictures,
  type PictureFiles,
  type SavedPictures,
} from "./review/saved-pictures";
import type { ReadCv, ReadProjects } from "./session/call-sources";
import type { ResolveJob } from "./session/session-controller";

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

export const isoAt = (ms: number): string => new Date(ms).toISOString();

export function servicesFor(
  deps: Pick<
    LiveAssistantDeps,
    | "store"
    | "clock"
    | "newId"
    | "meeting"
    | "online"
    | "pictures"
    | "readCv"
    | "readProjects"
  >,
  listeners: ReadonlySet<(event: LiveAssistantEvent) => void>,
  settings: () => LiveAssistantSettings,
): LiveServices {
  const services = {
    store: deps.store,
    meeting: deps.meeting,
    readCv: deps.readCv ?? (() => null),
    readProjects: deps.readProjects ?? (() => []),
    // A window that can't show something must not stop the call itself.
    emit: (event: LiveAssistantEvent) =>
      listeners.forEach((listener) => {
        try {
          listener(event);
        } catch (error) {
          console.error(`[Live Assistant] "${event.type}" failed.`, error);
        }
      }),
    settings,
    online: deps.online ?? (() => true),
    clock: deps.clock ?? Date.now,
    newId: deps.newId ?? (() => globalThis.crypto.randomUUID()),
  };
  return {
    ...services,
    pictures: deps.pictures && savedPictures(services, deps.pictures),
  };
}

export function subscribeTo(
  listeners: Set<(event: LiveAssistantEvent) => void>,
): (listener: (event: LiveAssistantEvent) => void) => () => void {
  return (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
}
