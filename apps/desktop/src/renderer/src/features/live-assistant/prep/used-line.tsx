import { ArrowUpRight, Pencil, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { TextLink } from "@renderer/components/ui/text-link";
import { useOpenSettings } from "../shared/open-settings";
import { QuietButton } from "../shared/quiet-button";
import { SourceChips, useExampleCount, type ChipProps } from "./source-chips";
import { MyExamples } from "./my-examples";
import { useSourceFacts } from "./use-source-facts";

const PROJECTS = "/job-finder/profile?section=background&focus=projects";

/** Profile links leave the call page. Work examples can be added right here. */
function ProfileLinks({ facts }: Pick<ChipProps, "facts">) {
  const openSettings = useOpenSettings();
  if (!facts || (facts.cv && facts.projects)) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 text-(length:--text-small) text-foreground-soft">
      Job Finder
      {!facts.cv ? (
        <TextLink
          className="inline-flex h-8 items-center gap-1"
          onClick={() => openSettings("cv")}
        >
          Add CV <ArrowUpRight aria-hidden className="size-3.5" />
        </TextLink>
      ) : null}
      {!facts.projects ? (
        <TextLink asChild className="inline-flex h-8 items-center gap-1">
          <Link to={PROJECTS}>
            Add projects <ArrowUpRight aria-hidden className="size-3.5" />
          </Link>
        </TextLink>
      ) : null}
    </span>
  );
}

/** The line above the prep chat. */
export function UsedLine(props: ChipProps) {
  const { facts, change } = props;
  const examples = useExampleCount();
  const [open, show] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  // The first example puts another button in place of the one that was pressed.
  useEffect(() => {
    if (opened.current && !open) button.current?.focus();
    opened.current = open;
  }, [open]);
  return (
    <div
      data-slot="used-line"
      className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5"
    >
      <span className="font-medium">Use in answers</span>
      <SourceChips
        {...props}
        editExamples={
          <QuietButton
            ref={button}
            icon={Pencil}
            className="-ml-1"
            aria-label="Edit my examples"
            onClick={() => show(true)}
          />
        }
        add={
          <>
            {!examples ? (
              <Button
                ref={button}
                type="button"
                variant="soft"
                size="sm"
                onClick={() => show(true)}
              >
                <Plus aria-hidden /> Add work example
              </Button>
            ) : null}
            <ProfileLinks facts={facts} />
          </>
        }
      />
      {open ? (
        <Dialog open title="My examples" size="md" onClose={() => show(false)}>
          <MyExamples
            added={() => change({ examples: true })}
            close={() => show(false)}
          />
        </Dialog>
      ) : null}
    </div>
  );
}

/** Before a call, for the job it is about. */
export function UsedBeforeCall(
  props: Pick<ChipProps, "value" | "change"> & { jobId: number | null },
) {
  const { jobId, ...rest } = props;
  const facts = useSourceFacts(jobId);
  return <UsedLine {...rest} facts={facts} linked={jobId !== null} />;
}
