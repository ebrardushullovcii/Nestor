import type {
  LiveCvKind,
  LiveSourceFacts,
  LiveSources,
} from "@nestor/contracts";
import { Check, Plus } from "lucide-react";
import type { ReactNode } from "react";
import {
  FILTER_CHIP_ACTIVE_CLASS,
  FILTER_CHIP_CLASS,
} from "@renderer/components/ui/chip";
import { TextLink } from "@renderer/components/ui/text-link";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { useOpenSettings } from "../settings/open-settings";
import { useLiveValue } from "../state/live-store";

/** On is a tick, the tint and a heavier name; off is a plus and nothing around it. */
function SourceChip(props: {
  label: string;
  tip: string;
  on: boolean;
  set: (on: boolean) => void;
}) {
  const { on } = props;
  const Icon = on ? Check : Plus;
  return (
    <HintTip content={props.tip}>
      <button
        type="button"
        aria-pressed={on}
        className={cn(
          FILTER_CHIP_CLASS,
          "gap-1 px-2.5",
          on
            ? FILTER_CHIP_ACTIVE_CLASS
            : "border-transparent bg-foreground/6 hover:bg-foreground/12",
        )}
        onClick={() => props.set(!on)}
      >
        <Icon
          aria-hidden
          className={cn("size-3.5 shrink-0", on && "text-primary")}
        />
        {props.label}
      </button>
    </HintTip>
  );
}

const CV_TIPS: Record<LiveCvKind, string> = {
  sent: "The CV this employer got from you, with your answers on their form.",
  base: "Your base CV.",
};

function CvChip(props: {
  cv: LiveSourceFacts["cv"] | undefined;
  linked: boolean;
  on: boolean;
  set: (on: boolean) => void;
}) {
  const { cv, linked } = props;
  const open = useOpenSettings();
  if (cv === null)
    return (
      <span className="inline-flex h-8 items-center gap-1.5 px-1 text-(length:--text-small) text-foreground-soft">
        No CV saved
        <TextLink onClick={() => open("cv")}>Add your CV</TextLink>
      </span>
    );
  const base = linked
    ? "Your base CV. The text of a CV sent for this job isn’t saved here."
    : CV_TIPS.base;
  return (
    <SourceChip
      label="Your CV"
      tip={cv === "base" ? base : CV_TIPS.sent}
      on={props.on}
      set={props.set}
    />
  );
}

const rounds = (count: number) =>
  count === 1
    ? "The summary of your last call for this job."
    : `The summaries of your last ${count} calls for this job.`;

const examplesTip = (count: number) =>
  count === 1
    ? "The example from your work that you saved."
    : `All ${count} examples from your work that you saved.`;

/**
 * What answers may use besides the call, one tap each. What this call can't
 * have isn't shown: a posting without a job, or rounds that never were.
 */
export function SourceChips(props: {
  value: LiveSources;
  change: (patch: Partial<LiveSources>) => void;
  facts: LiveSourceFacts | undefined;
  linked: boolean;
  /** What stands there without any examples, and beside them. */
  examples?: (count: number) => ReactNode;
}) {
  const { value, change, facts, linked } = props;
  const count =
    useLiveValue(({ settings }) => settings.interviewTools.stories.length) ?? 0;
  return (
    <div
      role="group"
      aria-label="Nestor will use"
      className="flex min-w-0 flex-wrap items-center gap-1.5"
    >
      {linked ? (
        <SourceChip
          label="Job posting"
          tip="The posting saved for this job."
          on={value.posting}
          set={(posting) => change({ posting })}
        />
      ) : null}
      <CvChip
        cv={facts?.cv}
        linked={linked}
        on={value.resume}
        set={(resume) => change({ resume })}
      />
      <SourceChip
        label="This prep chat"
        tip="The last six questions and answers from the prep chat."
        on={value.prep}
        set={(prep) => change({ prep })}
      />
      {count ? (
        <SourceChip
          label="My examples"
          tip={examplesTip(count)}
          on={value.examples}
          set={(examples) => change({ examples })}
        />
      ) : null}
      {props.examples?.(count)}
      {linked && facts?.rounds ? (
        <SourceChip
          label="Earlier rounds"
          tip={rounds(facts.rounds)}
          on={value.summaries}
          set={(summaries) => change({ summaries })}
        />
      ) : null}
    </div>
  );
}
