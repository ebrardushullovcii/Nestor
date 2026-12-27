import type {
  LiveAssistantEvent,
  LiveAssistantSettings,
} from "@nestor/contracts";
import { savedPictures } from "./pictures/saved-pictures";
import type { LiveAssistantDeps, LiveServices } from "./ports";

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
