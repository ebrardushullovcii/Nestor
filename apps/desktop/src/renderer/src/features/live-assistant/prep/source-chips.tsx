import type {
  LiveCvKind,
  LiveSourceFacts,
  LiveSources,
} from "@nestor/contracts";
import { Check, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { FILTER_CHIP_CLASS } from "@renderer/components/ui/chip";
import { TextLink } from "@renderer/components/ui/text-link";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { useOpenSettings } from "../shared/open-settings";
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
          "gap-1 border-transparent px-2.5",
          on
            ? "bg-accent-tint font-medium text-foreground hover:bg-accent-tint"
            : "bg-foreground/6 hover:bg-foreground/12",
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

/** Stands last, so the chips stay together. */
function NoCv() {
  const open = useOpenSettings();
  return (
    <span className="inline-flex h-8 items-center gap-1.5 text-(length:--text-small) text-foreground-soft">
      No CV saved
      <TextLink onClick={() => open("cv")}>Add your CV</TextLink>
    </span>
  );
}

function cvTip(cv: LiveCvKind | undefined, linked: boolean) {
  if (!cv) return "Use your saved CV if available.";
  if (cv === "sent") return CV_TIPS.sent;
  return linked
    ? "Your base CV. The text of a CV sent for this job isn’t saved here."
    : CV_TIPS.base;
}

const projectsTip = (count: number) =>
  count === 1
    ? "The project in your Job Finder profile."
    : `The ${count} projects in your Job Finder profile.`;

const rounds = (count: number) =>
  count === 1
    ? "The summary of your last call for this job."
    : `The summaries of your last ${count} calls for this job.`;

const examplesTip = (count: number) =>
  count === 1
    ? "The example from your work that you saved."
    : `All ${count} examples from your work that you saved.`;

export interface ChipProps {
  value: LiveSources;
  change: (patch: Partial<LiveSources>) => void;
  facts: LiveSourceFacts | undefined;
  linked: boolean;
}

export const useExampleCount = () =>
  useLiveValue(({ settings }) => settings.interviewTools.stories.length) ?? 0;

/**
 * What answers may use besides the call, one tap each. What this call can't
 * have isn't shown: a posting without a job, or rounds that never were.
 */
export function SourceChips(
  props: ChipProps & {
    /** Stands beside "My examples". */
    editExamples?: ReactNode;
    /** Stands last, for what there isn't yet. Else only a missing CV is named. */
    add?: ReactNode;
  },
) {
  const { value, change, facts, linked, add } = props;
  const cv = facts?.cv;
  const projects = facts?.projects;
  const held = facts?.rounds;
  const count = useExampleCount();
  return (
    <div
      role="group"
      aria-label="Choose what Nestor uses"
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
      {cv === null ? null : (
        <SourceChip
          label="Your CV"
          tip={cvTip(cv, linked)}
          on={value.resume}
          set={(resume) => change({ resume })}
        />
      )}
      {projects ? (
        <SourceChip
          label="My projects"
          tip={projectsTip(projects)}
          on={value.projects}
          set={(on) => change({ projects: on })}
        />
      ) : null}
      <SourceChip
        label="This prep chat"
        tip="Include up to six recent prep exchanges in live answers. Prep chat itself keeps its history."
        on={value.prep}
        set={(prep) => change({ prep })}
      />
      {count ? (
        <>
          <SourceChip
            label="My examples"
            tip={examplesTip(count)}
            on={value.examples}
            set={(examples) => change({ examples })}
          />
          {props.editExamples}
        </>
      ) : null}
      {linked && held ? (
        <SourceChip
          label="Earlier rounds"
          tip={rounds(held)}
          on={value.summaries}
          set={(summaries) => change({ summaries })}
        />
      ) : null}
      {add ?? (cv === null ? <NoCv /> : null)}
    </div>
  );
}
