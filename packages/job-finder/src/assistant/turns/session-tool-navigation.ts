import { type LiveTurn, type SessionHostContext } from "../session-state/session-host-state";
import { randomUUID } from "node:crypto";
import {
  matchesJobFinderNavigationSearch,
  type AssistantNavigationDisplay,
} from "@nestor/contracts";
import { type AssistantTurnSession } from "./tool-kit";

export function turnNavigationTools(
  this: Pick<SessionHostContext, "ports" | "navigationRequests" | "emit">,
  live: LiveTurn,
  conversationId: string,
  getSession: () => AssistantTurnSession,
): Pick<AssistantTurnSession, "openInApp"> {
  return {
    openInApp: async (route) => {
      const session = getSession();
      session.assertCurrent();
      await this.ports.prepareAppNavigation?.();
      session.assertCurrent();
      const navigationRequestId = randomUUID();
      let resolve!: (display: AssistantNavigationDisplay) => void;
      const displayed = new Promise<AssistantNavigationDisplay>((done) => {
        resolve = done;
      });
      const unverified: AssistantNavigationDisplay = {
        displayedRoute: null,
        section: null,
        overlay: "none",
        status: "blocked",
        reason: "The displayed destination was not acknowledged.",
      };
      const timeout = setTimeout(() => resolve(unverified), 4_000);
      const stopped = () =>
        resolve({
          ...unverified,
          reason: "Navigation stopped before it was acknowledged.",
        });
      session.signal?.addEventListener("abort", stopped, { once: true });
      this.navigationRequests.set(navigationRequestId, {
        conversationId,
        resolve,
      });
      try {
        await this.emit(conversationId, live.turn.id, {
          type: "open_route",
          route,
          navigationRequestId,
        });
        const result = await displayed;
        const expected = new URL(route, "https://nestor.local");
        const actual = result.displayedRoute
          ? new URL(result.displayedRoute, "https://nestor.local")
          : null;
        const matches =
          actual?.pathname === expected.pathname &&
          (!expected.hash || actual.hash === expected.hash) &&
          matchesJobFinderNavigationSearch(expected, actual);
        const section =
          (expected.pathname === "/job-finder/settings"
            ? expected.hash.slice(1) || null
            : expected.searchParams.get("section")) ??
          (expected.searchParams.get("view") === "tracker" ? "tracker" : null);
        if (
          result.status === "displayed" &&
          (!matches ||
            result.overlay !== "none" ||
            (section && result.section !== section))
        )
          return {
            ...result,
            status: "blocked",
            reason: "The requested destination is not visible.",
          };
        return result;
      } finally {
        clearTimeout(timeout);
        session.signal?.removeEventListener("abort", stopped);
        this.navigationRequests.delete(navigationRequestId);
      }
    },
  };
}
