import { randomUUID } from "node:crypto";
import {
  LiveTabResponseSchema,
  type LiveTabCommand,
  type LiveTabResponse,
} from "@nestor/contracts";
import type { CompanionRelay } from "../../services/browser/companion/companion-relay";

export interface MeetingLink {
  send(command: LiveTabCommand): void;
  /** Lets go of the tab, unless another took its place. The call can still connect one. */
  close(): boolean;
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
    /** The tab went away, connected or not yet. */
    closed: () => void;
    /** The browser is gone, not only the tab. */
    ended: () => void;
  },
) {
  let listener: ((data: LiveTabResponse) => void) | undefined;
  let tab = 0;
  let closed = false;
  /** A tab that connects before the browser heard this is one it lets go of. */
  let lettingGo = 0;
  const channel = relay.openMeeting(randomUUID(), (value) => {
    if (closed) return;
    if (value === null) return end();
    const parsed = LiveTabResponseSchema.safeParse(value);
    if (!parsed.success) return;
    const { data } = parsed;
    if (data.type === "connected") connected(data);
    else if (data.type === "closed") {
      lost(data);
      events.closed();
    } else if (audio || !isSound(data)) listener?.(data);
  });
  function lost(closed: LiveTabResponse = { type: "closed" }) {
    const receive = listener;
    listener = undefined;
    receive?.(closed);
  }
  async function letGo(command: LiveTabCommand) {
    tab++;
    listener = undefined;
    lettingGo++;
    await channel.send(command).finally(() => lettingGo--);
  }
  function connected(info: ConnectedTab) {
    if (lettingGo) return;
    // A click can replace the tab or add to it. The old link goes quiet.
    listener = undefined;
    const mine = ++tab;
    const current = () => !closed && mine === tab;
    events.connected(
      {
        send(command) {
          if (current()) void channel.send(command).catch(() => lost());
        },
        close: () => current() && release(),
        listen(receive) {
          if (current()) listener = receive;
        },
      },
      info,
    );
  }
  function release() {
    void letGo({ type: "release" }).catch(() => undefined);
    return true;
  }
  function end() {
    if (closed) return;
    closed = true;
    events.ended();
    lost();
  }
  return {
    ready: channel.send({ type: "arm", audio }),
    /** The browser lets go of the tab, but still knows which one it was. */
    hear(sound: boolean) {
      audio = sound;
      return letGo({ type: "arm", audio });
    },
    release,
    connect: (wanted: WantedTab) =>
      channel.send({ type: "connect", ...wanted }),
    close() {
      closed = true;
      listener = undefined;
      channel.close();
    },
  };
}

const isSound = ({ type }: LiveTabResponse) => type === "audio";
