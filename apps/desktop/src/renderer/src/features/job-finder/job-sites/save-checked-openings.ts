import { openingKey } from "./source-openings";

import type { CheckedOpeningsProps as Props } from "./checked-opening-types";
import type { useCheckedOpenings } from "./use-checked-openings";

export function saveCheckedOpenings(
  {
    opening,
    perform,
    setNotice,
  }: Pick<Props, "opening" | "perform" | "setNotice">,
  {
    selection: { selected, boards },
    filters: { setQuery, setPeriod, show },
    saving: { setProgress },
  }: ReturnType<typeof useCheckedOpenings>,
) {
  const { setPicks } = opening;
  return () =>
    void perform("save selected openings", async () => {
      let added = 0;
      let existing = 0;
      let processed = 0;
      try {
        for (const [board, urls] of boards) {
          setProgress(`Saving jobs · Site ${++processed} of ${boards.size}…`);
          const result = await opening.saveBoard(board, urls).catch(() => null);
          const confirmed = new Set(result?.saved.map((job) => job.url));
          for (const job of result?.saved ?? []) {
            if (job.added) added++;
            else existing++;
          }
          const remaining = urls.filter((url) => !confirmed.has(url));
          if (remaining.length) {
            const failures = new Map(
              result?.failed?.map(({ url, reason }) => [url, reason]),
            );
            const missing = new Set(result?.missing);
            setPicks((prev) => {
              const next = new Map(prev);
              for (const url of remaining) {
                const key = openingKey(board, url);
                const pick = prev.get(key);
                if (!pick) continue;
                const problem =
                  failures.get(url) ??
                  (missing.has(url)
                    ? "The site didn’t return this opening. Check the listing or retry."
                    : "Couldn’t save from this site. Try again.");
                next.set(key, { ...pick, problem });
              }
              return next;
            });
          }
        }
        const left = selected - added - existing;
        setNotice(
          [
            added && `${added} saved to Found.`,
            existing && `${existing} already saved. No stage changes.`,
            left && `${left} couldn’t be saved. Retry the remaining selection.`,
          ]
            .filter(Boolean)
            .join(" "),
        );
        setQuery("");
        setPeriod("any");
        show(left ? "selected" : "saved");
      } finally {
        setProgress("");
      }
    });
}
