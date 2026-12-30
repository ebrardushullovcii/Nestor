import { useMemo } from "react";
import {
  BellRing,
  CalendarDays,
  ClipboardCheck,
  Compass,
  FileText,
  House,
  Settings,
  UserRound,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { JobStageCounts } from "@nestor/contracts";

import { toDestinationBadgeCount } from "./destination-counts";

/**
 * Inventory counts describe workspace volume and are the bare number: a plain
 * number beside a destination name means "this is how much is in there".
 * Attention counts describe work waiting on the user, so they are never bare —
 * they carry a filled marker and a noun ("2 to review"), because a bare
 * attention number beside "Companies" read as an inventory count and was wrong
 * by an order of magnitude.
 */
export type ScreenCountKind = "attention" | "inventory";
export interface ShellScreenDefinition {
  id: string;
  label: string;
  count: number | null;
  countKind: ScreenCountKind;
  /** What the count counts ("to review"): its description and tooltip. */
  countNoun?: string | undefined;
  /**
   * The count covers part of its screen (Shortlisted's To review tab,
   * Applications' sent ones): the full sidebar shows the noun at rest
   * ("2 to review"), so it never reads as the screen's whole total.
   */
  countScoped?: boolean;
  /**
   * The destination carries a count, even while it is zero or loading:
   * its rail item keeps the taller slot with room for the figure.
   */
  carriesCount?: boolean;
  icon: LucideIcon;
}

export function useShellDestinations(
  stageCounts: JobStageCounts | null,
  needsYouCount: number,
) {
  // Every badge is the job store's own count for the list its destination
  // shows, so a badge and its page cannot disagree.
  const screenDefinitions = useMemo<readonly ShellScreenDefinition[]>(() => {
    return [
      {
        id: "home",
        label: "Home",
        count: null,
        countKind: "inventory",
        icon: House,
      },
      {
        id: "profile",
        label: "Profile",
        count: null,
        countKind: "inventory",
        icon: UserRound,
      },
      {
        id: "discovery",
        label: "Find jobs",
        count: toDestinationBadgeCount(stageCounts?.found ?? 0),
        countKind: "inventory",
        countNoun: "found",
        carriesCount: true,
        icon: Compass,
      },
      {
        id: "review-queue",
        label: "Shortlisted",
        // Unapproved shortlisted jobs still waiting for review (excluding ones
        // already handed off to Apply unless Aggressive approval is due).
        count: toDestinationBadgeCount(
          stageCounts?.shortlistedToReview ?? stageCounts?.shortlisted ?? 0,
        ),
        countKind: "inventory",
        countNoun: "to review",
        carriesCount: true,
        countScoped: true,
        icon: ClipboardCheck,
      },
      {
        id: "applications",
        label: "Applications",
        // Every sent application, at any hiring stage and archived or not:
        // the same count, from the same rule, as Home's "sent in all".
        count: toDestinationBadgeCount(
          stageCounts?.sentInAll ?? stageCounts?.applied ?? 0,
        ),
        countKind: "inventory",
        // "sent", as Home's "407 sent in all": Applications' "All" chip also
        // counts unsent, queued and failed ones, so "total" read as a
        // contradiction of it.
        countNoun: "sent",
        carriesCount: true,
        countScoped: true,
        icon: FileText,
      },
      {
        id: "schedule",
        label: "Schedule",
        // Every open entry still ahead, the agenda's dated rows: "this week"
        // misread on a Sunday night, and passed ones are never counted.
        count: toDestinationBadgeCount(stageCounts?.scheduleThisWeek ?? 0),
        countKind: "inventory",
        countNoun: "upcoming",
        carriesCount: true,
        countScoped: true,
        icon: CalendarDays,
      },
      {
        id: "actions",
        label: "Needs you",
        count: toDestinationBadgeCount(needsYouCount),
        countKind: "attention",
        countNoun: "unresolved",
        carriesCount: true,
        icon: BellRing,
      },
      {
        id: "settings",
        label: "Settings",
        count: null,
        countKind: "inventory",
        icon: Settings,
      },
    ];
  }, [stageCounts, needsYouCount]);

  const actionScreen = screenDefinitions.find(
    (screen) => screen.id === "actions",
  );
  const primaryScreens = useMemo(
    () =>
      screenDefinitions.filter((screen) =>
        [
          "home",
          "profile",
          "discovery",
          "review-queue",
          "applications",
          "schedule",
        ].includes(screen.id),
      ),
    [screenDefinitions],
  );
  // The sidebar's scrolling list is the journey alone. Settings is not a step
  // of it, so it is pinned at the foot of the sidebar with the
  // keyboard-shortcuts reference beside it, outside the scroll region.
  const settingsScreen = screenDefinitions.find(
    (screen) => screen.id === "settings",
  );
  return { actionScreen, primaryScreens, settingsScreen };
}
