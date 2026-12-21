import {
  ChevronRight,
  Mic,
  AudioLines,
  MessagesSquare,
  type LucideIcon,
} from "lucide-react";
import { Card, CardHeader, CardContent } from "@renderer/components/ui/card";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@renderer/components/ui/item";
import { cn } from "@renderer/lib/cn";
import { cva } from "class-variance-authority";
import type { SetupProps, Step } from "./call-setup";

export function audioLabel({
  settings,
  status,
}: Pick<SetupProps, "settings" | "status">) {
  const { microphone, systemAudio } = settings.capture;
  if (!status.transcription.ready) return "Audio off";
  if (systemAudio && settings.capture.application)
    return (
      (microphone ? "Microphone and " : "") + settings.capture.application.label
    );
  if (microphone && systemAudio) return "Microphone and system audio";
  if (microphone) return "Microphone only";
  return systemAudio ? "System audio only" : "Audio off";
}

/** A setup row's icon and detail turn amber when something needs attention. */
const overviewToneVariants = cva("", {
  variants: {
    warning: { true: "text-(--warning-text)", false: "text-foreground-soft" },
  },
  defaultVariants: { warning: false },
});

function OverviewRow(props: {
  icon: LucideIcon;
  label: string;
  detail: string;
  warning?: boolean;
  onClick: () => void;
}) {
  return (
    <Item asChild>
      <button type="button" onClick={props.onClick}>
        <ItemMedia>
          <props.icon
            className={cn(
              "size-4 shrink-0",
              overviewToneVariants({ warning: props.warning }),
            )}
          />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{props.label}</ItemTitle>
          <ItemDescription
            className={cn(
              "line-clamp-none text-(length:--text-small) break-words",
              overviewToneVariants({ warning: props.warning }),
            )}
          >
            {props.detail}
          </ItemDescription>
        </ItemContent>
        <ChevronRight className="size-4 shrink-0 text-foreground-muted" />
      </button>
    </Item>
  );
}

const modes = {
  suggest: "Suggest questions",
  automatic: "Answer automatically",
  manual: "Answer on request",
};
export function CallOverview({
  settings,
  status,
  select,
  configure,
}: SetupProps & { select: (step: Step) => void }) {
  return (
    <Card className="min-w-0 bg-(--surface-panel)">
      <CardHeader className="gap-0 border-b border-(--surface-panel-border)">
        <h2 className="text-base font-semibold">Call overview</h2>
      </CardHeader>
      <CardContent className="grid gap-0.5 p-2">
        <OverviewRow
          icon={Mic}
          label="Audio sources"
          detail={audioLabel({ settings, status })}
          onClick={() => select("Audio")}
        />
        <OverviewRow
          icon={AudioLines}
          label="Transcription"
          warning={!status.transcription.ready}
          detail={
            status.transcription.ready
              ? status.transcription.label
              : "Set up transcription"
          }
          onClick={() => select("Audio")}
        />
        <OverviewRow
          icon={MessagesSquare}
          label={
            settings.questions.smart && settings.questions.mode !== "manual"
              ? settings.questions.mode === "automatic"
                ? "Smart automatic answers"
                : "Smart suggestions"
              : modes[settings.questions.mode]
          }
          warning={!status.answer.ready}
          detail={
            status.answer.ready ? status.answer.label : "Set up an AI provider"
          }
          onClick={() =>
            status.answer.ready ? select("Answers") : configure("model")
          }
        />
      </CardContent>
    </Card>
  );
}
