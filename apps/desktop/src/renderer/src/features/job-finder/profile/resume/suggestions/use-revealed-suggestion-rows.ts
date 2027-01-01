import { useEffect, useState } from "react";
import type { ProfileFormRecordOrigin } from "../../editing/review/profile-editor-review-candidates";

/**
 * Imported record suggestions are drafted in the form but are not part of
 * the saved profile, so a list shows them only once the person asks to edit
 * one (through its review item) or has already changed it. A row asked for
 * stays shown for as long as the list is mounted, so moving to another
 * review item does not snatch away a row the person was reading.
 */
export function useRevealedSuggestionRows(focusRecordId: string | null) {
  const [revealedIds, setRevealedIds] = useState<ReadonlySet<string>>(
    () => new Set(focusRecordId ? [focusRecordId] : []),
  );

  useEffect(() => {
    if (!focusRecordId) return;
    setRevealedIds((current) =>
      current.has(focusRecordId)
        ? current
        : new Set([...current, focusRecordId]),
    );
  }, [focusRecordId]);

  return (recordId: string, origin: ProfileFormRecordOrigin): boolean =>
    origin !== "suggestion" ||
    recordId === focusRecordId ||
    revealedIds.has(recordId);
}

export const SUGGESTION_STATUS_LABEL = "Suggestion · not saved yet";
