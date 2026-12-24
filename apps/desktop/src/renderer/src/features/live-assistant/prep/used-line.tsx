import { Pencil, Plus } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { HintTip } from "@renderer/components/ui/tooltip";
import { QuietButton } from "../shell/quiet-button";
import { SourceChips } from "./source-chips";
import { StoryLibrary } from "./story-library";
import { useSourceFacts } from "./use-source-facts";

type ChipProps = ComponentProps<typeof SourceChips>;

/** Adds the first example, or opens the ones there are. */
function Examples({ count, use }: { count: number; use: () => void }) {
  const [open, show] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  // The first example puts another button in place of the one that was pressed.
  useEffect(() => {
    if (opened.current && !open) button.current?.focus();
    opened.current = open;
  }, [open]);
  return (
    <>
      {count ? (
        <QuietButton
          ref={button}
          icon={Pencil}
          className="-ml-1"
          aria-label="Edit my examples"
          onClick={() => show(true)}
        />
      ) : (
        <HintTip content="Stories from your work that answers can use.">
          <Button
            ref={button}
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => show(true)}
          >
            <Plus />
            Add an example
          </Button>
        </HintTip>
      )}
      {open ? (
        <Dialog open title="My examples" size="md" onClose={() => show(false)}>
          <StoryLibrary added={use} close={() => show(false)} />
        </Dialog>
      ) : null}
    </>
  );
}

/** The line above the prep chat. */
export function UsedLine(props: Omit<ChipProps, "examples">) {
  return (
    <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5">
      <span className="font-medium">Choose what Nestor uses</span>
      <SourceChips
        {...props}
        examples={(count) => (
          <Examples
            count={count}
            use={() => props.change({ examples: true })}
          />
        )}
      />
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
