import { randomUUID } from "node:crypto";
import {
  LiveTabResponseSchema,
  type LiveTabCommand,
  type LiveTabResponse,
} from "@nestor/contracts";
import type { CompanionRelay } from "../../services/browser/companion/companion-relay";

export interface MeetingLink {
  readonly features?: number;
  send(command: LiveTabCommand): void;
  close(): void;
  listen(receive: (data: LiveTabResponse) => void): void;
}

// Arm a single toolbar click on the pinned profile. The invitation belongs
// to this call only. Browser pairing itself lives in Browser Companion.
export function pairTab(
  relay: Pick<CompanionRelay, "openMeeting">,
  audio: boolean,
  events: {
    connected: (link: MeetingLink, title: string) => void;
    expired: () => void;
  },
) {
  let listener: ((data: LiveTabResponse) => void) | undefined;
  let closed = false;
  const channel = relay.openMeeting(randomUUID(), (value) => {
    if (closed) return;
    const parsed = LiveTabResponseSchema.safeParse(value);
    if (!parsed.success || parsed.data.type === "closed") return end();
    const data = parsed.data;
    if (data.type === "connected") {
      if (listener) return end();
      clearTimeout(timer);
      events.connected(
        { ...link, features: data.features ?? 2 },
        data.app + " · " + (channel.browserName ?? "Browser") + " tab",
      );
    } else if (
      listener &&
      ((data.type !== "audio" && data.type !== "participantAudio") || audio)
    )
      listener(data);
  });
  const timer = setTimeout(end, 120000);
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    channel.close();
  }
  function end() {
    if (closed) return;
    close();
    if (listener) listener({ type: "closed" });
    else events.expired();
  }
  const link: MeetingLink = {
    send(command) {
      if (!closed) void channel.send(command).catch(end);
    },
    close,
    listen(receive) {
      listener = receive;
    },
  };
  const ready = channel.send({ type: "arm", audio }).catch((error: unknown) => {
    end();
    throw error;
  });
  return { close, ready };
}
