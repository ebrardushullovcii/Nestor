import { randomUUID } from "node:crypto";
import {
  LiveTabResponseSchema,
  type LiveTabCommand,
  type LiveTabResponse,
} from "@nestor/contracts";
import type { CompanionRelay } from "../../services/browser/companion/companion-relay";

export interface MeetingLink {
  send(command: LiveTabCommand): void;
  /** Lets go of the tab. The call can still connect another. */
  close(): void;
  listen(receive: (data: LiveTabResponse) => void): void;
}
export type ConnectedTab = Omit<
  Extract<LiveTabResponse, { type: "connected" }>,
  "type"
>;

/** Any meeting tab, one of an app, or only the one that was lost. */
export type WantedTab = Omit<
  Extract<LiveTabCommand, { type: "connect" }>,
  "type"
>;
export const wantedAgain = ({ meeting }: ConnectedTab): WantedTab => ({
  lost: meeting ? { meeting } : {},
});

/**
 * The call's line to the paired browser, open from start to end. A meeting tab
 * connects when Nestor asks for it, or whenever the person clicks the Nestor
 * icon on one. Neither has a time limit.
 */
export function callLink(
  relay: Pick<CompanionRelay, "openMeeting">,
  audio: boolean,
  events: {
    connected: (link: MeetingLink, tab: ConnectedTab) => void;
    /** The tab went away before it was connected. */
    refused: () => void;
    /** The browser is gone, not only the tab. */
    ended: () => void;
  },
) {
  let listener: ((data: LiveTabResponse) => void) | undefined;
  let tab = 0;
  let closed = false;
  const channel = relay.openMeeting(randomUUID(), (value) => {
    if (closed) return;
    if (value === null) return end();
    const parsed = LiveTabResponseSchema.safeParse(value);
    if (!parsed.success) return;
    const { data } = parsed;
    if (data.type === "connected") connected(data);
    else if (data.type === "closed") {
      if (listener) lost();
      else events.refused();
    } else if (audio || !isSound(data)) listener?.(data);
  });
  function lost() {
    const receive = listener;
    listener = undefined;
    receive?.({ type: "closed" });
  }
  function connected(info: ConnectedTab) {
    // A click can replace the tab or add to it. The old link goes quiet.
    listener = undefined;
    const mine = ++tab;
    const current = () => !closed && mine === tab;
    events.connected(
      {
        send(command) {
          if (current()) void channel.send(command).catch(lost);
        },
        close() {
          if (!current()) return;
          tab++;
          listener = undefined;
          void channel.send({ type: "release" }).catch(() => undefined);
        },
        listen(receive) {
          if (current()) listener = receive;
        },
      },
      info,
    );
  }
  function end() {
    if (closed) return;
    closed = true;
    lost();
    events.ended();
  }
  return {
    ready: channel.send({ type: "arm", audio }),
    connect: (wanted: WantedTab) =>
      channel.send({ type: "connect", ...wanted }),
    close() {
      closed = true;
      listener = undefined;
      channel.close();
    },
  };
}

const isSound = ({ type }: LiveTabResponse) =>
  type === "audio" || type === "participantAudio";
