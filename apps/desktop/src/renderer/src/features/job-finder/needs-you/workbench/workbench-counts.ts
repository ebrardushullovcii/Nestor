import type { NeedsYouTriage } from "@nestor/contracts";
import { employerRows } from "../answers/role-answers/employer-review-card";
import type { NeedsWorkbenchProps } from "../needs-view-props";

export function workbenchCounts({
  known,
  triage,
  standalone,
  props,
}: {
  known: boolean | null;
  triage: NeedsYouTriage | null;
  standalone: number;
  props: NeedsWorkbenchProps;
}) {
  const total = known
    ? triage!.total + standalone + props.applicationCount!
    : null;
  // What the Workbench shows and the badge counts: one per card.
  const work = triage ? workbenchWorkload(triage) : null;
  const actionable =
    work && known ? work.cards + standalone + props.applicationCount! : null;
  // Distinct applications across both paused-form items and application-level
  // needs (ready to send / uncertain sends), used identically in the subtitle
  // and the By application tab so the two figures always agree.
  const byApplicationKnown =
    work !== null &&
    (props.applicationIds !== undefined
      ? props.applicationIds !== null
      : props.applicationCount !== null);
  const byApplicationCount = work
    ? props.applicationIds
      ? new Set([...work.blockedIds, ...props.applicationIds]).size
      : work.blocked + (props.applicationCount ?? 0)
    : 0;
  const applicationBreakdown = (() => {
    if (!work || !byApplicationKnown || byApplicationCount <= 0) return null;
    const ready = props.readyCount ?? 0;
    const unconfirmed = props.unconfirmedCount ?? 0;
    if (
      byApplicationCount === work.blocked &&
      ready === 0 &&
      unconfirmed === 0
    ) {
      return `holding up ${byApplicationCount.toLocaleString()} ${byApplicationCount === 1 ? "application" : "applications"}`;
    }
    const parts = [
      work.blocked > 0 ? `${work.blocked.toLocaleString()} paused` : null,
      ready > 0 ? `${ready.toLocaleString()} ready` : null,
      unconfirmed > 0 ? `${unconfirmed.toLocaleString()} to check` : null,
    ].filter(Boolean);
    const totalLabel = `${byApplicationCount.toLocaleString()} ${byApplicationCount === 1 ? "application" : "applications"}`;
    return parts.length > 1
      ? `${totalLabel} (${parts.join(", ")})`
      : `across ${totalLabel}`;
  })();
  return {
    total,
    work,
    actionable,
    byApplicationKnown,
    byApplicationCount,
    applicationBreakdown,
  };
}

/**
 * The Workbench in the units it shows: its cards (an answer card covers
 * every item and application it links) and the distinct applications they
 * hold up. Parked items are neither.
 */
export function workbenchWorkload(triage: NeedsYouTriage) {
  const pageItems = triage.onPage.flatMap((group) => group.items);
  const blocked = new Set<number>();
  for (const unit of [
    ...triage.answerOnce,
    ...pageItems,
    ...triage.writeUpload,
  ])
    for (const role of unit.applications) blocked.add(role.id);
  return {
    cards:
      triage.answerOnce.length + pageItems.length + employerRows(triage).length,
    blocked: blocked.size,
    blockedIds: blocked,
  };
}
