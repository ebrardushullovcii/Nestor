import {
  type JobDetail,
  type TrackerRow,
  type TrackerChange,
} from "@nestor/contracts";

import { X } from "lucide-react";
import { type FormEvent } from "react";
import { Input } from "@renderer/components/ui/input";
import type { ApplicationDraft } from "./timeline/application-event-draft";

export function ApplicationTags({
  row,
  run,
  job,
  addTag,
  editDraft,
  tag,
}: {
  row: TrackerRow;
  run: (work: () => Promise<TrackerChange>, done: string) => Promise<boolean>;
  job: JobDetail;
  addTag: (event: FormEvent) => Promise<void>;
  editDraft: (patch: Partial<ApplicationDraft>) => void;
  tag: string;
}) {
  return (
    <>
      {/* Laid out like Status above it: a label column, then the field at
    the same width, so the detail's two fields share one right edge. */}
      <div className="flex flex-wrap items-center gap-2">
        <span
          aria-hidden="true"
          className="w-12 shrink-0 text-(length:--text-small) text-foreground-soft"
        >
          Tags
        </span>
        {row.tags.map((value) => (
          <span
            className="inline-flex h-8 items-center gap-0.5 rounded-full border border-(--surface-panel-border) pr-0.5 pl-2.5 text-(length:--text-small)"
            key={value}
          >
            {value}
            {/* A 24px target inside the 32px chip, not the bare 12px ×. */}
            <button
              aria-label={`Remove tag ${value}`}
              className="inline-flex size-6 items-center justify-center rounded-full text-foreground-muted outline-none hover:bg-accent hover:text-foreground focus-ring"
              onClick={() =>
                void run(
                  () =>
                    window.nestor.tracker.run("set_tags", {
                      selection: { ids: [job.id] },
                      remove: [value],
                    }),
                  `Removed ${value}`,
                )
              }
              type="button"
            >
              <X aria-hidden className="size-3" />
            </button>
          </span>
        ))}
        <form
          className="min-w-0 max-w-full"
          onSubmit={(event) => void addTag(event)}
        >
          <Input
            aria-label="Add a tag"
            className="w-48 max-w-full"
            onChange={(event) => editDraft({ tag: event.target.value })}
            placeholder="Add a tag"
            size="toolbar"
            value={tag}
          />
        </form>
      </div>
    </>
  );
}
