import type { Dispatch, SetStateAction } from "react";
import type { RecommendationChoice } from "./recommended-source-choices";
import { type SiteBatch } from "./recommended-sources-draft";

export function recommendedSourceWrites({
  selected,
  summary,
  perform,
  setBatches,
  setNotice,
  sync,
}: {
  selected: RecommendationChoice[];
  summary: string;
  perform: (action: string, operation: () => Promise<void>) => Promise<void>;
  setBatches: Dispatch<SetStateAction<SiteBatch[]>>;
  setNotice: (notice: string | null) => void;
  sync: () => Promise<void>;
}) {
  const add = () =>
    perform("add job sites", async () => {
      if (!selected.length) return;
      const result = await window.nestor.jobs.run("add_recommended_sites", {
        sources: selected.map(({ site }) => {
          const entry = { ...site };
          delete entry.example;
          return entry;
        }),
        requestSummary: summary,
      });
      if (result.added.length) {
        setBatches((items) => [
          ...items,
          { added: result.added, undoId: result.undoId },
        ]);
      }
      const notes = [];
      if (result.skippedDuplicates.length)
        notes.push(
          `Already in Job sites · ${result.skippedDuplicates.map((site) => site.label).join(", ")}.`,
        );
      if (result.invalid.length)
        notes.push(`Couldn’t add ${result.invalid.join(", ")}.`);
      setNotice(notes.join(" ") || null);
      await sync();
    });
  const undo = (batch: SiteBatch) =>
    perform("undo this addition", async () => {
      if (batch.undoId === null) return;
      const result = await window.nestor.jobs.run("undo_site_change", {
        undoId: batch.undoId,
      });
      setBatches((items) => items.filter((item) => item !== batch));
      setNotice(
        result.skipped
          ? `Removed ${result.changed}. Kept ${result.skipped} later changes.`
          : "Addition undone. Your saved jobs are unchanged.",
      );
      await sync();
    });

  return { add, undo };
}
