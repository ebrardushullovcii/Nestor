import { Pencil } from "lucide-react";
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { Link } from "react-router-dom";
import { Dialog } from "@renderer/components/ui/dialog";
import { TextLink } from "@renderer/components/ui/text-link";
import { HintTip } from "@renderer/components/ui/tooltip";
import { useOpenSettings } from "../shared/open-settings";
import { QuietButton } from "../shared/quiet-button";
import { SourceChips, useExampleCount, type ChipProps } from "./source-chips";
import { MyExamples } from "./my-examples";
import { useSourceFacts } from "./use-source-facts";

/** "Add your CV, your projects or an example": what isn't there yet, in one line. */
function AddMissing({ parts }: { parts: (ReactElement | false)[] }) {
  const missing = parts.filter((part) => part !== false);
  if (!missing.length) return null;
  const last = missing.length - 1;
  return (
    <span className="text-(length:--text-small) leading-5 text-foreground-soft">
      Add{" "}
      {missing.map((part, i) => (
        <Fragment key={part.key}>
          {i ? (i === last ? " or " : ", ") : null}
          {part}
        </Fragment>
      ))}
    </span>
  );
}

/** Taller than its words, without moving the line. */
const EASY_TO_HIT = "py-1.5";
const PROJECTS = "/job-finder/profile?section=background&focus=projects";

/** The line above the prep chat. */
export function UsedLine(props: ChipProps) {
  const { facts, change } = props;
  const examples = useExampleCount();
  const openSettings = useOpenSettings();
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
      <span className="font-medium">Choose what Nestor uses</span>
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
          <AddMissing
            parts={[
              facts?.cv === null && (
                <TextLink
                  key="cv"
                  className={EASY_TO_HIT}
                  onClick={() => openSettings("cv")}
                >
                  your CV
                </TextLink>
              ),
              facts?.projects === 0 && (
                <HintTip
                  key="projects"
                  content="Answers can use them, also when they aren’t in your CV."
                >
                  <TextLink asChild className={EASY_TO_HIT}>
                    <Link to={PROJECTS}>your projects</Link>
                  </TextLink>
                </HintTip>
              ),
              !examples && (
                <HintTip
                  key="example"
                  content="Stories from your work that answers can use."
                >
                  <TextLink
                    ref={button}
                    className={EASY_TO_HIT}
                    onClick={() => show(true)}
                  >
                    an example
                  </TextLink>
                </HintTip>
              ),
            ]}
          />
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
