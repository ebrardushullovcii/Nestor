import type { LiveJobLink } from "@nestor/contracts";
import { useEffect, useState } from "react";

/** Recent applications first; with words, every job that matches them. */
export function useJobSearch() {
  const [{ text, cursor }, ask] = useState<{ text: string; cursor?: string }>({
    text: "",
  });
  const [found, setFound] = useState<{
    text: string;
    rows: LiveJobLink[];
    next: string | null;
  }>();
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setBusy(true);
    setFailed(false);
    const load = async () => {
      try {
        const { rows, nextCursor } =
          await window.nestor.liveAssistant.searchJobs({ text, cursor });
        if (!current) return;
        setFound((old) => ({
          text,
          rows: cursor ? [...(old?.rows ?? []), ...rows] : rows,
          next: nextCursor,
        }));
      } catch {
        if (current) setFailed(true);
      } finally {
        if (current) setBusy(false);
      }
    };
    const timer = setTimeout(() => void load(), text ? 180 : 0);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [text, cursor]);
  const next = found?.next;
  return {
    text,
    /** The last ones found stay until the new ones are there. */
    found,
    busy,
    failed,
    search: (words: string) => ask({ text: words }),
    more: next ? () => ask({ text, cursor: next }) : undefined,
  };
}
