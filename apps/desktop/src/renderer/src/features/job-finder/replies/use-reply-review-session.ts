import { type TrackerReplyChange } from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { useAutomaticReplyChecks } from "./automatic-reply-checks";
import type { SettledMatch, SettledChange } from "./reply-review-types";

export function useReplyReviewSession({ open }: { open: boolean }) {
  const [showLoading, setShowLoading] = useState(false);
  const [items, setItems] = useState<TrackerReplyChange[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [matchError, setMatchError] = useState("");
  // Settled replies stay as inert confirmation rows in place for this dialog
  // session so lower cards and Assign/Dismiss buttons never snap upward under
  // the cursor.
  const [settled, setSettled] = useState<Record<number, SettledMatch>>({});
  const [sessionOrder, setSessionOrder] = useState<number[]>([]);
  const cardRefs = useRef(new Map<number, HTMLLIElement>());
  // Undone changes stay as inert confirmation rows in place for this dialog
  // session so lower rows and Undo buttons never slide under the cursor.
  const [settledChanges, setSettledChanges] = useState<
    Record<string, SettledChange>
  >({});
  const [changeOrder, setChangeOrder] = useState<string[]>([]);
  const changeRefs = useRef(new Map<string, HTMLLIElement>());
  const revision = useRef(0);
  const session = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++revision.current;
    try {
      const rows = await window.nestor.tracker.run("list_reply_changes", {});
      if (current === revision.current) {
        setItems(rows);
        setError("");
      }
    } catch {
      if (current === revision.current)
        setError("Couldn’t load reply changes.");
    }
  }, []);
  useEffect(() => {
    if (!open) {
      setItems(null);
      setError("");
      setNotice("");
      setMatchError("");
      setSettled({});
      setSessionOrder([]);
      cardRefs.current.clear();
      setSettledChanges({});
      setChangeOrder([]);
      changeRefs.current.clear();
      setBusy(false);
      setShowLoading(false);
      return;
    }
    const stop = window.nestor.jobs.onChange((change) => {
      if (change.cause === "tracker" || change.deliveryChanged) void refresh();
    });
    void refresh();
    return () => {
      session.current++;
      revision.current++;
      stop();
    };
  }, [open, refresh]);

  return {
    setSettled,
    setSessionOrder,
    items,
    setChangeOrder,
    session,
    changeRefs,
    setBusy,
    setNotice,
    setSettledChanges,
    revision,
    setItems,
    refresh,
    setError,
    cardRefs,
    setMatchError,
    sessionOrder,
    settled,
    busy,
    matchError,
    changeOrder,
    settledChanges,
    error,
    setShowLoading,
    notice,
    showLoading,
  };
}

export function useReplyReviewLoading({
  items,
  error,
  mail,
  boards,
  open,
  setShowLoading,
}: {
  items: TrackerReplyChange[] | null;
  error: string;
  mail: ReturnType<typeof useAutomaticReplyChecks>;
  boards: ReturnType<typeof useAutomaticReplyChecks>;
  open: boolean;
  setShowLoading: (value: boolean) => void;
}) {
  const loading = !items && !error;
  // Read all three panels in parallel. A fast local read paints a single
  // complete dialog. A slow read still gets an accessible, closable dialog.
  const ready =
    !loading &&
    Boolean(mail.schedule || mail.error) &&
    Boolean(boards.schedule || boards.error);
  useEffect(() => {
    if (!open || ready) return;
    const timer = window.setTimeout(() => setShowLoading(true), 120);
    return () => window.clearTimeout(timer);
  }, [open, ready]);

  return { loading, ready };
}

export function automaticChecksPausedTogether({
  mail,
  boards,
}: {
  mail: ReturnType<typeof useAutomaticReplyChecks>;
  boards: ReturnType<typeof useAutomaticReplyChecks>;
}) {
  const pausedTogether = Boolean(
    mail.schedule?.enabled &&
    boards.schedule?.enabled &&
    mail.schedule.paused &&
    boards.schedule.paused &&
    !mail.schedule.checking &&
    !boards.schedule.checking &&
    !mail.error &&
    !boards.error,
  );

  return { pausedTogether };
}
