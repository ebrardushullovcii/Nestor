import { useState, type ReactNode } from "react";
import {
  LIVE_TAB_AUDIO,
  LIVE_TECHNICAL_INTERVIEWS,
  type LiveInterview,
  type LiveAssistantSettings,
  type LiveAssistantStatus,
  type LiveReadiness,
} from "@nestor/contracts";
import { ClipboardCheck, type LucideIcon } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { AudioTest } from "../settings/audio-test";
import type { CallWorkspace } from "../state/use-call-workspace";
import { StoryLibrary } from "./story-library";
import { PracticeRound } from "./practice-round";

type Props = {
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
};

function Tool(props: {
  icon?: LucideIcon;
  label: string;
  children: ReactNode;
}) {
  const { icon: Icon, label } = props;
  const [open, show] = useState(false);
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        type="button"
        onClick={() => show(true)}
      >
        {Icon ? <Icon /> : null}
        {label}
      </Button>
      {open ? (
        <Dialog open title={label} size="md" onClose={() => show(false)}>
          {props.children}
        </Dialog>
      ) : null}
    </>
  );
}

/** Beside the call's audio and setup, which it checks. */
export function ReadinessCheck({
  settings,
  status,
  interview,
}: Props & { interview: LiveInterview }) {
  return (
    <Tool icon={ClipboardCheck} label="Readiness check">
      <Readiness
        settings={settings}
        status={status}
        technical={LIVE_TECHNICAL_INTERVIEWS.includes(interview)}
      />
    </Tool>
  );
}

/** With the prep chat's own suggestions: practise answers, and pick examples to use. */
export function PrepTools({
  workspace,
  settings,
}: {
  workspace: CallWorkspace;
  settings: LiveAssistantSettings;
}) {
  const { draft, change } = workspace;
  return (
    <>
      <Tool label="Practice with me">
        <PracticeRound draft={draft} />
      </Tool>
      <Tool label="My examples">
        <StoryLibrary
          stories={settings.interviewTools.stories}
          draft={draft}
          change={change}
        />
      </Tool>
    </>
  );
}

function permissions(result: LiveReadiness, settings: LiveAssistantSettings) {
  const { capture } = settings;
  return [
    capture.microphone && "Microphone access — " + result.microphone,
    capture.systemAudio && "Screen capture access — " + result.screen,
    result.shortcuts.length
      ? "Unavailable shortcuts — " + result.shortcuts.join(", ")
      : "No conflicts among configured shortcuts",
  ]
    .filter(Boolean)
    .join("\n");
}

function Readiness({
  settings,
  status,
  technical,
}: Props & { technical: boolean }) {
  const [result, report] = useState("");
  const [busy, pending] = useState(false);
  const [ai, answer] = useState("");
  const route = technical
    ? (status.overrides?.technical ?? status.answer)
    : status.answer;
  async function check() {
    const bridge = window.nestor.liveAssistant;
    pending(true);
    answer("");
    try {
      const access = await bridge.readiness();
      report(permissions(access, settings));
    } catch {
      report("Couldn’t check permissions and shortcuts.");
    }
    try {
      if (!route.ready) return;
      const reply = await bridge.testModel(technical ? "technical" : "chat");
      answer("AI responded in " + reply.latencyMs + " ms");
    } catch {
      answer("AI connection failed. Check your model settings.");
    } finally {
      pending(false);
    }
  }
  return (
    <div className="grid gap-4 text-sm">
      <section className="grid gap-1">
        <h3 className="font-semibold">Connection and shortcuts</h3>
        <p>{route.ready ? route.label : route.detail}</p>
        <p className="text-xs text-foreground-soft">
          Checks permissions and shortcuts, and asks your AI one short test
          question.
        </p>
        <Button
          variant="outline"
          className="mt-1 justify-self-start"
          size="sm"
          pending={busy}
          onClick={() => void check()}
        >
          Run checks
        </Button>
        <div role="status" className="whitespace-pre-line text-xs leading-5">
          {[result, ai].filter(Boolean).join("\n")}
        </div>
      </section>
      <AudioReadiness settings={settings} status={status} />
    </div>
  );
}

function AudioReadiness({ settings, status }: Props) {
  const tab = settings.capture.application?.id === LIVE_TAB_AUDIO.id;
  return (
    <section className="grid gap-1">
      <h3 className="font-semibold">Audio and transcription</h3>
      <p>
        {status.transcription.ready
          ? status.transcription.label
          : status.transcription.detail}
      </p>
      {!settings.capture.microphone && !settings.capture.systemAudio ? (
        <p>Audio is off. Only typed questions and images are available.</p>
      ) : null}
      {tab && settings.capture.systemAudio ? (
        <p>
          Tab audio starts when you click the Nestor icon on the meeting tab
          during the call.
        </p>
      ) : null}
      {status.transcription.ready ? (
        <AudioTest
          settings={
            tab
              ? {
                  ...settings,
                  capture: { ...settings.capture, systemAudio: false },
                }
              : settings
          }
        />
      ) : null}
    </section>
  );
}
