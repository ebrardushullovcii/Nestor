import { SlidersHorizontal } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { RoundFacts } from "../schedule/round-facts";
import { RoundOffer } from "../schedule/round-offer";
import { MicrophoneRefused } from "../settings/privacy-access";
import { SetupNeeded } from "../settings/setup-needed";
import { askForSound } from "../transcription/audio-sample";
import { CallType } from "./call-details";
import { useAudioLabel } from "./call-setup";
import { DraftJob } from "./draft-job";
import type { FormProps } from "./use-call-setup";

/** When and where, what the call will hear, and what to set or check before it. */
export function PrepBar(
  props: FormProps & { setup: boolean; showSetup: (open: boolean) => void },
) {
  const { workspace, settings, status, setup, showSetup } = props;
  const { draft, change, entry, nav } = workspace;
  const audio = useAudioLabel(settings);
  const role = draft.job?.title;
  // Without a name for the round, the role is the page's title.
  const named = !!draft.title && draft.title !== role;
  return (
    <div className="grid shrink-0 gap-2 border-b border-(--border-subtle) px-4 py-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="grid min-w-60 flex-1">
          {entry ? (
            <RoundFacts entry={entry} title={named ? role : undefined} />
          ) : null}
          {entry ? null : <WhichInterview workspace={workspace} />}
          {!nav.active && status.transcription.ready ? (
            <p
              className={cn(
                "text-(length:--text-small) leading-5 text-foreground-soft",
                audio.warning && "text-(--warning-text)",
              )}
            >
              {audio.text}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <CallType draft={draft} change={change} />
          <Button
            size="sm"
            variant="soft"
            className="aria-expanded:bg-foreground/18"
            aria-expanded={setup}
            onClick={() => showSetup(!setup)}
          >
            <SlidersHorizontal />
            Call setup
          </Button>
        </div>
      </div>
      {nav.active ? null : (
        <>
          <SetupNeeded interview={draft.interview} ask={askForSound} />
          <MicrophoneRefused settings={settings} />
        </>
      )}
    </div>
  );
}

/** What the header can't say of a call that is no scheduled round. */
function WhichInterview({ workspace }: Pick<FormProps, "workspace">) {
  const { draft, change, history, isRound, nav } = workspace;
  if (draft.job)
    return (
      <DraftJob
        draft={draft}
        change={change}
        entry={undefined}
        history={history}
        historyVersion={nav.historyVersion}
      />
    );
  if (nav.active) return null;
  const { entries, now } = nav.schedule;
  return <RoundOffer entries={entries} at={now} accept={isRound} />;
}
