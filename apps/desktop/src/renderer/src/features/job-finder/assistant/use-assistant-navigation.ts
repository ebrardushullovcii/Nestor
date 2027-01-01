import { ASSISTANT_NAVIGATION_STATE } from "@nestor/contracts";
import { useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { useAssistant } from "../shared/tools/assistant-provider";
import { waitForDisplayedDestination } from "./navigation-display";

export function useAssistantNavigation(
  assistant: ReturnType<typeof useAssistant>,
) {
  const navigate = useNavigate();
  const location = useLocation();
  const displayedLocation = useRef(location);
  displayedLocation.current = location;
  // Every screen the Assistant opens, whether its reply asked for it or a
  // card button was pressed, is shown, not left under a browser sheet from
  // earlier research. Hide keeps every tab, so the page is one press away.
  const showScreen = async (route: string) => {
    assistant?.setNarrowView("page");
    const browser = window.nestor?.browser;
    const sheet = await browser?.getState().catch(() => null);
    if (sheet && sheet.phase !== "closed" && sheet.presentation !== "minimized")
      await browser?.command({ type: "minimize" }).catch(() => undefined);
    await navigate(route, { state: ASSISTANT_NAVIGATION_STATE });
  };

  const onOpenRoute = async (route: string) => {
    await showScreen(route);
    return waitForDisplayedDestination(
      route,
      () =>
        `${displayedLocation.current.pathname}${displayedLocation.current.search}${displayedLocation.current.hash}`,
    );
  };

  return { location, showScreen, onOpenRoute };
}
