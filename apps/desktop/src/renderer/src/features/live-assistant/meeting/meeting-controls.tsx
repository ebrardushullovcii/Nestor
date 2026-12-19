import { BrowserOptions, MeetingPeople } from "./browser-options";
import { ShareSettings } from "./share-settings";
import {
  LIVE_TAB_AUDIO,
  type LiveMeetingState,
  type LiveAssistantSettings,
} from "@nestor/contracts";
import { useState } from "react";
import { MonitorUp } from "lucide-react";
import { Switch } from "@renderer/components/ui/switch";
import { useLiveValue } from "../state/live-store";
import { QuestionTiming } from "../session/question-timing";
import { WindowChooser } from "./meeting-source";
const bridge = () => window.nestor.liveAssistant;
type Questions = LiveAssistantSettings["questions"];
export function MeetingControls({ questions: q }: { questions: Questions }) {
  const suggested = useLiveValue(
    (view) => view.meetingOptions?.suggestions.length,
  );
  const [failed, setFailed] = useState(false);
  function save(questions: Partial<Questions>) {
    setFailed(false);
    void bridge()
      .updateSettings({ questions })
      .catch(() => setFailed(true));
  }
  return (
    <details className="min-w-0 border-t border-(--surface-panel-border) pt-2 text-xs">
      <summary className="cursor-pointer font-medium">
        Meeting window &amp; automation
        {suggested ? (
          <span className="ml-1 text-muted-foreground">
            · {suggested} found
          </span>
        ) : null}
      </summary>
      <div className="mt-2 grid min-w-0 gap-2">
        <WindowChooser />
        <MeetingPeople />
        <BrowserOptions questions={q} save={save} compact />
        <label className="flex items-center justify-between gap-1">
          Visual questions
          <select
            aria-label="Visual questions"
            className="min-w-0 rounded-md border border-(--surface-panel-border) bg-(--surface-panel) px-1 py-1"
            value={q.visuals}
            onChange={(e) =>
              save({ visuals: e.target.value as Questions["visuals"] })
            }
          >
            <option value="manual">Manual</option>
            <option value="suggest">Suggest</option>
            <option value="automatic">Automatic</option>
          </select>
        </label>
        {q.visuals !== "manual" ? (
          <p className="text-muted-foreground">
            Reads sharing labels.{" "}
            {q.visuals === "automatic"
              ? "In Automatic answer mode, sends this source to AI for visual questions during detected shares."
              : "Choose whether to send an image with each visual question."}
          </p>
        ) : null}
        <ShareSettings questions={q} save={save} compact />
        <label className="flex items-center justify-between">
          Speaker names
          <Switch
            aria-label="Speaker names"
            checked={q.speakerNames}
            onCheckedChange={(speakerNames) => save({ speakerNames })}
          />
        </label>
        {q.speakerNames ? <SpeakerFallbacks questions={q} save={save} /> : null}
        {q.mode !== "manual" ? (
          <QuestionTiming questions={q} save={save} />
        ) : null}
        {failed ? <p role="alert">Couldn’t save. Please try again.</p> : null}
      </div>
    </details>
  );
}

export function MeetingIndicator() {
  const meeting = useLiveValue((view) => view.meeting);
  const auto = useLiveValue(
    (view) =>
      view.session?.status === "active" &&
      view.settings.questions.mode === "automatic" &&
      view.settings.questions.visuals === "automatic",
  );
  const waitingForAudio = useLiveValue(
    ({ settings: { capture }, session }) =>
      session?.status === "active" &&
      capture.systemAudio &&
      capture.application?.id === LIVE_TAB_AUDIO.id,
  );
  const pairing = useLiveValue((view) => !!view.meetingOptions?.pairingUntil);
  if (waitingForAudio && !hasTabAudio(meeting))
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {pairing
          ? "Click Nestor on your meeting tab"
          : "Call audio waiting · Connect a browser tab in Quick settings"}
      </p>
    );
  if (!meeting)
    return pairing ? (
      <p className="text-xs text-muted-foreground">
        Choosing tab · Screenshots blocked
      </p>
    ) : null;
  return (
    <div
      className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
      title={meeting.detail ?? meeting.title}
    >
      <MonitorUp className="size-3 shrink-0" />
      <span className="truncate">
        {[
          shareStatus(meeting),
          meeting.speaker && meeting.speaker + " speaking",
          auto && !meeting.detail ? "Auto images armed" : null,
          meeting.disconnected
            ? "Disconnected"
            : meeting.detail
              ? "Check window"
              : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </div>
  );
}

function SpeakerFallbacks({
  questions: q,
  save,
}: {
  questions: Questions;
  save: (questions: Partial<Questions>) => void;
}) {
  const enabled = useLiveValue((view) => view.settings.capture.systemAudio);
  if (!enabled)
    return (
      <p className="text-muted-foreground">
        Enable call audio to use speaker names.
      </p>
    );
  return (
    <div className="grid gap-2 pl-2 border-l border-(--surface-panel-border)">
      <p className="text-muted-foreground">
        Saves speaker labels with transcripts. AI context may include names.
      </p>
      <label className="flex items-center justify-between">
        Caption names
        <Switch
          aria-label="Caption names"
          checked={q.captionNames}
          onCheckedChange={(captionNames) => save({ captionNames })}
        />
      </label>
      <label className="flex items-center justify-between">
        Active tile border
        <Switch
          aria-label="Active tile border"
          checked={q.visualSpeaker}
          onCheckedChange={(visualSpeaker) => save({ visualSpeaker })}
        />
      </label>
      <p className="text-muted-foreground">
        Fallbacks when speaker labels are missing. Border detection can sample
        the window locally.
      </p>
    </div>
  );
}
function shareStatus(meeting: LiveMeetingState) {
  if (meeting.loading) return "Presentation loading…";
  if (meeting.sharing && meeting.presenter)
    return [
      meeting.presenter + " presenting",
      meeting.resolution,
      meeting.viewCount ? meeting.viewCount + " saved views" : null,
    ]
      .filter(Boolean)
      .join(" · ");
  if (meeting.viewCount === undefined)
    return meeting.sharing ? "Sharing detected" : meeting.title;
  if (!meeting.viewCount) return "Following share · Waiting for a clear view";
  return (
    "Following share · " +
    meeting.viewCount +
    (meeting.viewCount === 1 ? " view" : " views")
  );
}

function hasTabAudio(meeting: LiveMeetingState | null | undefined) {
  return meeting?.kind === "tab" && !meeting.disconnected;
}
