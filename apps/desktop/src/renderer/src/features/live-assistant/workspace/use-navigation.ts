import type { LiveJobLink, LiveSession } from "@nestor/contracts";
import { useCallback, useEffect, useState } from "react";
import { entryKey, type RoundEntry } from "../schedule/round-entries";
import { addedRound, type Plans } from "./use-plans";

export type LiveTab =
  | "interviews"
  | "schedule"
  | "prep"
  | "call"
  | "review"
  | "settings";

const NEW_ROUND = "New round";
/** The page shown, and what lies over it until another is chosen. */
function usePages() {
  const [page, setPage] = useState<LiveTab | null>(null);
  const [settingsOpen, showSettings] = useState(false);
  const [drawer, showDrawer] = useState(false);
  const [past, history] = useState<LiveJobLink | null>(null);
  const [preparing, prepare] = useState(false);
  const select = useCallback((next: LiveTab) => {
    showDrawer(false);
    history(null);
    showSettings(next === "settings");
    if (next === "settings") return;
    prepare(false);
    setPage(next);
  }, []);
  return {
    page,
    select,
    settingsOpen,
    showSettings,
    drawer,
    showDrawer,
    past,
    history,
    preparing,
    prepare,
  };
}

export function useNavigation(
  { rounds, setRounds }: Plans,
  session: LiveSession | null,
  choose: (entry?: RoundEntry) => void,
) {
  const pages = usePages();
  const { page, select } = pages;
  const [reviewed, setReviewed] = useState<LiveSession>();
  const [starting, setStarting] = useState(false);
  const [opening, countOpening] = useState(0);
  const review = useCallback(
    (record: LiveSession) => {
      setReviewed(record);
      countOpening((count) => count + 1);
      select("review");
    },
    [select],
  );
  const open = useCallback(
    (item?: RoundEntry) => {
      countOpening((count) => count + 1);
      if (session && (!item || session.roundKey === entryKey(item)))
        return select("call");
      choose(item);
      select(session ? "prep" : "call");
    },
    [session, choose, select],
  );
  /** Opens the round and starts its call, with whatever was prepared for it. */
  const begin = useCallback(
    (item: RoundEntry) => {
      open(item);
      setStarting(true);
    },
    [open],
  );
  /** Opens the job's still unnamed round before it makes another. */
  const add = useCallback(
    (job: LiveJobLink) => {
      const unnamed = rounds.find(
        (round) => round.job.id === job.id && round.name === NEW_ROUND,
      );
      const round = unnamed ?? {
        id: crypto.randomUUID(),
        job,
        name: NEW_ROUND,
      };
      if (!unnamed) setRounds((old) => [...old, round]);
      open(addedRound(round));
    },
    [open, rounds, setRounds],
  );
  useEffect(() => {
    if (session?.id) select("call");
  }, [session?.id, select]);
  const tab = page ?? (session ? "call" : "interviews");
  return {
    ...pages,
    review,
    reviewed,
    /** The saved call on screen got another job; it stays where it is. */
    relinked: setReviewed,
    open,
    begin,
    /** Counts what was opened, so that opening the same again is noticed. */
    opening,
    starting,
    setStarting,
    add,
    tab,
  };
}
