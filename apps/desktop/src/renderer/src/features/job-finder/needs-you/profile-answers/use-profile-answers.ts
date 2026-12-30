import type {
  ProfileOverview,
  SavedFormAnswerSummary,
} from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { describeError } from "../task/task-answer-copy";

type FactField =
  | "applicationFacts.noticePeriod"
  | "applicationFacts.contractB2bPreference";

export const TEXT_FACTS: readonly {
  field: FactField;
  label: string;
  hint: string;
  multiline?: boolean;
}[] = [
  {
    field: "applicationFacts.noticePeriod",
    label: "Notice period",
    hint: "In your words, e.g. One month.",
  },
  {
    field: "applicationFacts.contractB2bPreference",
    label: "Contract or B2B work",
    hint: "Whether and how you take contract work.",
    multiline: true,
  },
];

export const STANDING = "applicationFacts.standingFacts";

export function useProfileFacts() {
  const [overview, setOverview] = useState<ProfileOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      setOverview(await window.nestor.jobs.run("get_profile", {}));
      setError(null);
    } catch (reason) {
      setError(describeError(reason));
    }
  }, []);
  useEffect(() => {
    void refresh();
    return window.nestor.jobs.onChange((change) => {
      if (change.cause === "profile") void refresh();
    });
  }, [refresh]);
  return { overview, error, refresh };
}

export const PAGE = 200;

export function useSavedAnswers(text: string) {
  const [rows, setRows] = useState<SavedFormAnswerSummary[] | null>(null);
  const [total, setTotal] = useState(0);
  const [siteScopedTotal, setSiteScopedTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const shown = useRef(PAGE);
  const refresh = useCallback(async () => {
    const read = ++latest.current;
    try {
      // Keeps every row already shown, page by page.
      const all: SavedFormAnswerSummary[] = [];
      let after = 0;
      let page;
      do {
        page = await window.nestor.needsYou.run("list_form_answers", {
          text,
          after,
          limit: PAGE,
        });
        all.push(...page.rows);
        after = page.nextCursor ?? 0;
      } while (page.nextCursor !== null && all.length < shown.current);
      const scoped = await window.nestor.needsYou.run("list_form_answers", {
        text,
        limit: 1,
        siteScoped: true,
      });
      if (read === latest.current) {
        setRows(all);
        setTotal(page.total);
        setNextCursor(page.nextCursor);
        setSiteScopedTotal(scoped.total);
        setError(null);
      }
    } catch (reason) {
      if (read === latest.current) setError(describeError(reason));
    }
  }, [text]);
  const loadMore = useCallback(() => {
    shown.current += PAGE;
    void refresh();
  }, [refresh]);
  useEffect(() => {
    shown.current = PAGE;
    void refresh();
    return window.nestor.jobs.onChange((change) => {
      if (change.cause === "saved_answers" || change.cause === "application")
        void refresh();
    });
  }, [refresh]);
  return {
    rows,
    total,
    siteScopedTotal,
    nextCursor,
    error,
    refresh,
    loadMore,
  };
}

export const siteLabel = (origin: string) => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};
