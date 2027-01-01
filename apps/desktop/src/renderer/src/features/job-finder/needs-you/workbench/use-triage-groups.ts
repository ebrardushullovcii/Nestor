import type { NeedsYouTriage } from "@nestor/contracts";
import { useMemo } from "react";
import { employerRows } from "../answers/role-answers/employer-review-card";
import {
  cardOrder,
  isEligibilityChoice,
  isEmployerChoice,
  isWritingOrUpload,
  olderGroup,
  olderItem,
  units,
} from "./cards/triage-card-order";

export function useTriageGroups({ triage }: { triage: NeedsYouTriage }) {
  const now = useMemo(() => Date.now(), [triage]);
  const writes = useMemo(() => employerRows(triage), [triage]);
  const all = useMemo(() => units(triage, writes, now), [triage, now, writes]);
  const recentGroups = triage.answerOnce.filter((g) => !olderGroup(g, now));
  const olderGroups = triage.answerOnce.filter((g) => olderGroup(g, now));
  const recentWrites = writes.filter((i) => !olderItem(i, now));
  const olderWrites = writes.filter((i) => olderItem(i, now));
  const recentPages = triage.onPage.filter(
    (group) => !group.items.every((item) => olderItem(item, now)),
  );
  const olderPages = triage.onPage.filter((group) =>
    group.items.every((item) => olderItem(item, now)),
  );
  const employerChoices = recentWrites.filter(isEmployerChoice);
  const eligibilityChoices = recentWrites.filter(isEligibilityChoice);
  const writeItems = recentWrites.filter(isWritingOrUpload);
  // Cards in the order they are shown, for moving focus to the next one.
  const order = cardOrder(triage, writes);
  const nextAfter = (key: string) => {
    const index = order.indexOf(key);
    return order[index + 1] ?? order[index - 1] ?? null;
  };
  return {
    writes,
    all,
    recentGroups,
    olderGroups,
    recentWrites,
    olderWrites,
    recentPages,
    olderPages,
    employerChoices,
    eligibilityChoices,
    writeItems,
    nextAfter,
  };
}
