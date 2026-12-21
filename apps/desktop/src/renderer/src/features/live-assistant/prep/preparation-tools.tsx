import { useState } from "react";
import {
  LIVE_TAB_AUDIO,
  LIVE_TECHNICAL_INTERVIEWS,
  type LiveAssistantSettings,
  type LiveAssistantStatus,
  type LiveReadiness,
} from "@nestor/contracts";
import { BookOpenText, ClipboardCheck, MessageSquareText } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { AudioTest } from "../settings/audio-test";
import type { CallWorkspace } from "../state/use-call-workspace";
import { StoryLibrary } from "./story-library";
import { PracticeRound } from "./practice-round";

interface Props {
  workspace: CallWorkspace;
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
}
const titles = ["Readiness check", "My examples", "Mock interview"] as const;
const icons = {
  "Readiness check": ClipboardCheck,
  "My examples": BookOpenText,
  "Mock interview": MessageSquareText,
};
export function PreparationTools({ workspace, settings, status }: Props) {
  const [active, choose] = useState<(typeof titles)[number]>();
  if (workspace.nav.active) return null;
  const { draft, change } = workspace;
  return (
    <div className="flex flex-wrap gap-2">
      {titles.map((label) => {
        const Icon = icons[label];
        return (
          <Button
            key={label}
            variant="ghost"
            size="sm"
            type="button"
            className="text-xs"
            onClick={() => choose(label)}
          >
            <Icon />
            {label}
          </Button>
        );
      })}
      {active ? (
        <Dialog open title={active} size="md" onClose={() => choose(undefined)}>
          {active === "Readiness check" ? (
            <Readiness
              settings={settings}
              status={status}
              technical={LIVE_TECHNICAL_INTERVIEWS.includes(draft.interview)}
            />
          ) : null}
          {active === "My examples" ? (
            <StoryLibrary
              stories={settings.interviewTools.stories}
              draft={draft}
              change={change}
            />
          ) : null}
          {active === "Mock interview" ? <PracticeRound draft={draft} /> : null}
        </Dialog>
      ) : null}
    </div>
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
}: Pick<Props, "settings" | "status"> & { technical: boolean }) {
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
        <p className="text-xs text-muted-foreground">
          Checks system permissions and shortcut availability. Sends one short
          AI test if configured. No call content is sent.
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

function AudioReadiness({
  settings,
  status,
}: Pick<Props, "settings" | "status">) {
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
        <p>Connect the meeting tab after starting to check tab audio.</p>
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
