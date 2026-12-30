import type { LiveVoiceCommand, LiveVoiceState } from "@nestor/contracts";
import { AudioLines, Mic, Square, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Popover } from "radix-ui";
import { Switch } from "@renderer/components/ui/switch";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { Button } from "@renderer/components/ui/button";
import { InputGroupButton } from "@renderer/components/ui/input-group";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/utils";
import { useLiveValue } from "../state/live-store";
import { answerRoute } from "../models/answer-route";
import {
  INPUTS,
  BUFFER_LABEL,
  audioModelHint,
} from "../session/question-input";
import { Problem, useAttempt } from "../shared/attempt";
import { useOpenSettings } from "../shared/open-settings";
import { useBackToQuestion } from "./cursor";

type Draft = NonNullable<LiveVoiceState["draft"]>;
const command = (input: LiveVoiceCommand) =>
  window.nestor.liveAssistant.voice(input);

function AudioSetup({ close }: { close: () => void }) {
  const openSettings = useOpenSettings();

  return (
    <>
      <p>{audioModelHint}</p>
      <Button
        size="sm"
        variant="soft"
        onClick={() => {
          close();
          openSettings("model");
        }}
      >
        AI settings
      </Button>
    </>
  );
}

function AudioNote() {
  const source =
    useLiveValue((v) => v.settings?.capture.application?.label) ??
    "all computer sound";
  const mode = useLiveValue((v) => v.settings?.questions.mode);
  const when =
    mode === "automatic"
      ? "automatically"
      : mode === "suggest"
        ? "when you accept"
        : "when you ask";
  return (
    <>
      Your AI gets clips from {source} {when} in audio modes. Ask permission
      first.
    </>
  );
}

interface Actions {
  sessionId: string;
  run: (command: LiveVoiceCommand) => Promise<void>;
}

function InputSelector({
  selected,
  systemAudio,
  sessionId,
  run,
}: Actions & { selected: LiveVoiceState["input"]; systemAudio: boolean }) {
  return (
    <SegmentedControl
      label="Question input"
      value={selected}
      options={INPUTS.map(({ value, label }) => ({
        value,
        label:
          value === "transcript"
            ? "Transcript"
            : value === "audio"
              ? "Audio"
              : "Both",
        ariaLabel: label,
        disabled: value !== "transcript" && !systemAudio,
      }))}
      className="w-full"
      segmentClassName="grow"
      onValueChange={(input) => void run({ action: "input", input, sessionId })}
    />
  );
}

function Attachments({
  sessionId,
  run,
  canAttach,
  microphone,
}: Actions & { canAttach: boolean; microphone: boolean }) {
  return (
    <div className="grid gap-1 border-t border-(--surface-panel-border) pt-2 [@media(max-height:460px)]:pt-1">
      {canAttach ? (
        <Button
          type="button"
          size="sm"
          variant="soft"
          onClick={() => void run({ sessionId, action: "latest" })}
        >
          <AudioLines />
          Attach latest question
        </Button>
      ) : null}
      <Button
        type="button"
        variant="soft"
        size="sm"
        disabled={!microphone}
        onClick={() => void run({ sessionId, action: "record" })}
      >
        <Mic />
        Record voice message
      </Button>
      <p
        className={cn(
          "text-xs text-foreground-soft",
          microphone && "[@media(max-height:460px)]:hidden",
        )}
      >
        {microphone
          ? "Up to 60 seconds. Send when ready."
          : "Microphone is off in Audio & access."}
      </p>
    </div>
  );
}

function NextAudio({ next, sessionId, run }: Actions & { next: boolean }) {
  return (
    <Button
      type="button"
      size="sm"
      variant={next ? "soft" : "outline"}
      onClick={() => void run({ sessionId, action: "next", enabled: !next })}
    >
      {next ? <X /> : <AudioLines />}
      {next ? "Cancel next audio" : "Use audio for next question"}
    </Button>
  );
}

function Choices({ close }: { close: () => void }) {
  const session = useLiveValue((v) => v.session);
  const settings = useLiveValue((v) => v.settings);
  const supported = useLiveValue(
    (v) => answerRoute(v.status, v.session?.interview).audioInput,
  );
  const { input: selected, next } = useLiveValue((v) => v.voice) ?? {
    input: "transcript",
  };
  const { attempt, problem } = useAttempt();
  if (!session) return null;
  if (!settings) return null;
  const sessionId = session.id;
  const run = async (input: LiveVoiceCommand) => {
    if (await attempt(() => command(input))) close();
  };
  if (!supported) return <AudioSetup close={close} />;
  const { systemAudio, microphone } = settings.capture;
  return (
    <>
      <p className="font-medium [@media(max-height:460px)]:hidden">
        Question input for this call
      </p>
      <InputSelector
        selected={selected}
        systemAudio={systemAudio}
        run={run}
        sessionId={sessionId}
      />
      <p className="text-xs text-foreground-soft">
        {systemAudio ? (
          <AudioNote />
        ) : (
          "Turn on Call audio in Audio & access to attach questions."
        )}
      </p>
      <Problem text={problem} />
      {systemAudio && selected !== "audio" ? (
        <NextAudio next={Boolean(next)} sessionId={sessionId} run={run} />
      ) : null}
      {systemAudio && selected === "transcript" ? (
        <label className="flex gap-2 items-center justify-between text-(length:--text-small)">
          {BUFFER_LABEL}
          <Switch
            aria-label={BUFFER_LABEL}
            checked={settings.questions.keepRecentAudio}
            onCheckedChange={(keepRecentAudio) =>
              void attempt(() =>
                window.nestor.liveAssistant.updateSettings({
                  questions: { keepRecentAudio },
                }),
              )
            }
          />
        </label>
      ) : null}
      <Attachments
        sessionId={sessionId}
        run={run}
        microphone={microphone}
        canAttach={
          systemAudio &&
          (selected !== "transcript" || settings.questions.keepRecentAudio)
        }
      />
    </>
  );
}

export function VoiceButton() {
  const [open, setOpen] = useState(false);
  const active = useLiveValue((v) => v.session?.status === "active");
  const draft = useLiveValue((v) => v.voice?.draft);
  const input = useLiveValue((v) => v.voice?.input) ?? "transcript";
  const next = useLiveValue((v) => v.voice?.next);
  const back = useBackToQuestion();
  const label =
    "Question audio · " +
    (next
      ? "Next question only"
      : INPUTS.find((option) => option.value === input)?.label);
  if (!active || draft) return null;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <InputGroupButton
          type="button"
          size={next ? "sm" : "icon-sm"}
          variant={next || input !== "transcript" ? "soft" : "ghost"}
          aria-label={label}
          title={label}
        >
          <AudioLines />
          {next ? <span className="text-xs">1×</span> : null}
        </InputGroupButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          aria-label="Question audio"
          {...back}
          className={cn(
            POPOVER_SURFACE_CLASS,
            "static grid w-72 max-w-[calc(100vw-1rem)] max-h-[var(--radix-popover-content-available-height)] gap-1 overflow-y-auto p-3 text-sm",
            // The smallest popup has room for every choice, not for every word.
            "[@media(max-height:460px)]:gap-0.5 [@media(max-height:460px)]:p-2",
          )}
        >
          <Choices close={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function RecordingTime({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="tabular-nums">
      Recording · {Math.max(0, Math.floor((now - since) / 1000))}s / 60s
    </span>
  );
}

function VoiceChip({ draft, sessionId }: { draft: Draft; sessionId: string }) {
  const { attempt, problem } = useAttempt();
  const { id, recordingSince, label, seconds } = draft;
  const change = (action: "stop" | "remove") =>
    void attempt(() => command({ sessionId, id, action }));
  return (
    <>
      <div className="flex min-w-0 items-center gap-1 rounded-(--radius-small) bg-(--surface-well) px-2 py-1 text-xs">
        {recordingSince !== undefined ? (
          <>
            <RecordingTime since={recordingSince} />
            <Button
              type="button"
              variant="soft"
              size="xs"
              aria-label="Stop recording"
              onClick={() => change("stop")}
            >
              <Square />
              Stop
            </Button>
          </>
        ) : (
          <>
            <AudioLines className="size-4 shrink-0" />
            <span className="truncate" title={label}>
              {label}
            </span>
            <span className="shrink-0 tabular-nums">{seconds}s</span>
          </>
        )}
        <Button
          type="button"
          className="ml-auto"
          variant="ghost"
          size="icon-xs"
          aria-label="Remove audio"
          onClick={() => change("remove")}
        >
          <X />
        </Button>
      </div>
      <Problem text={problem} />
    </>
  );
}

export function VoiceAttachment() {
  const voice = useLiveValue((v) => v.voice);
  const sessionId = useLiveValue((v) => v.session?.id);
  if (!sessionId || !voice) return null;
  return voice.draft ? (
    <VoiceChip draft={voice.draft} sessionId={sessionId} />
  ) : voice.problem ? (
    <VoiceProblem text={voice.problem} />
  ) : null;
}

function VoiceProblem({ text }: { text: string }) {
  const [dismissed, dismiss] = useState(false);
  const micWarning = useLiveValue((v) => !!v.sound?.me.problem);
  if (dismissed) return null;
  return (
    <div className="flex items-center gap-1">
      <Problem text={micWarning ? "No voice message recorded." : text} />
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label="Dismiss audio message"
        onClick={() => dismiss(true)}
      >
        <X />
      </Button>
    </div>
  );
}
