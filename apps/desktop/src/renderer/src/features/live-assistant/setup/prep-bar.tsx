import { SlidersHorizontal } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { RoundFacts } from "../schedule/round-facts";
import { AccessNeeded } from "../settings/privacy-access";
import { SetupNeeded } from "../settings/setup-needed";
import { CallType } from "./call-details";
import { audioLabel } from "./call-setup";
import { CheckOffer } from "./check-offer";
import type { FormProps } from "./use-call-setup";

/** When and where, what the call will hear, and what to set or check before it. */
export function PrepBar(
  props: FormProps & { setup: boolean; showSetup: (open: boolean) => void },
) {
  const { workspace, settings, status, setup, showSetup } = props;
  const { draft, change, entry, nav } = workspace;
  const audio = audioLabel(props);
  return (
    <div className="grid shrink-0 gap-2 border-b border-(--border-subtle) px-4 py-3">
      {entry ? <RoundFacts entry={entry} title={draft.job?.title} /> : null}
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
        {!nav.active && status.transcription.ready ? (
          <span
            className={cn(
              "text-(length:--text-small) text-foreground-soft",
              audio.warning && "text-(--warning-text)",
            )}
          >
            {audio.text}
          </span>
        ) : null}
      </div>
      {nav.active ? null : (
        <>
          <SetupNeeded status={status} interview={draft.interview} />
          <AccessNeeded settings={settings} />
          <CheckOffer settings={settings} />
        </>
      )}
    </div>
  );
}
