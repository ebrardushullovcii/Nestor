import { desktopPlatform } from "@renderer/components/workspace/platform";
import { useOpenSettings } from "../shared/open-settings";
import { SlidersHorizontal } from "lucide-react";
import { LiveMeetingPlace } from "@nestor/contracts";
import { Link } from "react-router-dom";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { formatDateTime } from "@renderer/lib/format-date";
import { RoundOffer } from "../schedule/round-offer";
import { SetupNeeded } from "../readiness/setup-needed";
import { askForSound } from "../transcription/audio-sample";
import { CallType, DraftJob } from "./call-details";
import { useAudioLabel } from "./audio-and-answers";
import type { FormProps } from "./use-start-call";
import type { RoundEntry } from "../schedule/round-entries";

/** When and where, what the call will hear, and what to set or check before it. */
export function PrepBar(
  props: FormProps & { setup: boolean; showSetup: (open: boolean) => void },
) {
  const { workspace, settings, status, setup, showSetup } = props;
  const { draft, change, entry, nav } = workspace;
  const audio = useAudioLabel(settings, status.transcription.ready);
  const role = draft.job?.title;
  // Without a name for the round, the role is the page's title.
  const named = !!draft.title && draft.title !== role;
  return (
    <div className="grid shrink-0 gap-2 border-b border-(--border-subtle) px-4 py-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {/* Two lines, also while the second one is missing: what it says comes and goes. */}
        <div className="grid min-h-10 min-w-60 flex-1 content-center">
          {entry ? (
            <RoundFacts
              entry={entry}
              title={named ? role : undefined}
              starting={!nav.active}
            />
          ) : null}
          {entry ? null : <WhichInterview workspace={workspace} />}
          {!nav.active && audio ? (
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
        <div className="flex flex-wrap items-center gap-2">
          <CallType draft={draft} change={change} />
          <SetupLinks active={!!nav.active} setup={setup} />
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
        <SetupNeeded
          interview={draft.interview}
          ask={askForSound}
          setupOpen={setup}
        />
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

const applicationOf = ({ id, company, title }: RoundEntry["job"]) => ({
  jobId: id,
  company,
  title,
});

function When({ dueAt, job, eventId, round }: RoundEntry) {
  if (dueAt) return formatDateTime(dueAt);
  // Interview dates live with the application, where reminders read them too.
  return (
    <>
      No date yet ·{" "}
      <Link
        className="font-medium text-primary underline-offset-4 hover:underline focus-ring rounded-sm"
        {...(eventId === null
          ? {
              to: "/job-finder/schedule",
              state: { setDate: { ...applicationOf(job), round } },
            }
          : { to: "/job-finder/applications?jobId=" + job.id })}
      >
        Set a date
      </Link>
    </>
  );
}

/** The role, when the round is and where, with the way to its missing date. */
function RoundFacts(props: {
  entry: RoundEntry;
  title?: string | undefined;
  starting: boolean;
}) {
  const { entry, title } = props;
  const place = LiveMeetingPlace(entry.place);
  return (
    <p className="text-(length:--text-small) leading-5 text-foreground-soft select-text [overflow-wrap:anywhere]">
      {title ? title + " · " : null}
      <When {...entry} />
      {place ? " · " + place.label : null}
      {place?.url && props.starting
        ? " · Join the meeting, then start Live Assistant here."
        : null}
    </p>
  );
}

function SetupLinks({ active, setup }: { active: boolean; setup: boolean }) {
  const openSettings = useOpenSettings();
  return (
    <>
      {!active ? (
        <Button
          type="button"
          variant="soft"
          size="sm"
          onClick={() => openSettings("tests")}
        >
          Test my setup
        </Button>
      ) : null}
      {setup && desktopPlatform() === "darwin" ? (
        <Button
          type="button"
          variant="soft"
          size="sm"
          onClick={() => openSettings("permissions")}
        >
          Permissions
        </Button>
      ) : null}
    </>
  );
}
