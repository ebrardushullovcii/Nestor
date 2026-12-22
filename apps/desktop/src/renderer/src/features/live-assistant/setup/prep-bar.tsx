import { SlidersHorizontal } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { ReadinessCheck } from "../prep/preparation-tools";
import { meetingPlace } from "../schedule/meeting-place";
import type { RoundEntry } from "../schedule/schedule";
import { CallType } from "./call-details";
import { audioLabel } from "./call-setup";
import type { FormProps } from "./use-call-setup";

function startTime({ dueAt }: RoundEntry) {
  if (!dueAt) return "No date yet";
  return new Date(dueAt).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/** When and where, what the call will hear, and what to set or check before it. */
export function PrepBar(
  props: FormProps & { setup: boolean; showSetup: (open: boolean) => void },
) {
  const { workspace, setup, showSetup } = props;
  const { draft, change, entry, nav } = workspace;
  const audio = audioLabel(props);
  const facts = entry
    ? [draft.job?.title, startTime(entry), meetingPlace(entry.place)?.label]
    : [];
  return (
    <div className="grid shrink-0 gap-2 border-b border-(--border-subtle) px-4 py-3">
      {entry ? (
        <p className="text-(length:--text-small) leading-5 text-foreground-soft [overflow-wrap:anywhere]">
          {facts.filter(Boolean).join(" · ")}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <CallType compact draft={draft} change={change} />
        <Button
          size="sm"
          variant={setup ? "secondary" : "outline"}
          aria-expanded={setup}
          onClick={() => showSetup(!setup)}
        >
          <SlidersHorizontal />
          Call setup
        </Button>
        {nav.active ? null : (
          <>
            <ReadinessCheck {...props} interview={draft.interview} />
            <span
              className={cn(
                "text-(length:--text-small) text-foreground-soft",
                audio.warning && "text-(--warning-text)",
              )}
            >
              {audio.text}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
