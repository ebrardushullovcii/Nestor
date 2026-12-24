import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { Spinner } from "@renderer/components/ui/spinner";
import { AiAction } from "../shell/ai-action";
import { QuietButton } from "../shell/quiet-button";

/** One thing the AI writes about the job: its text, or the button that asks for it. */
export function BriefPart(props: {
  title: string;
  label: string;
  /** What the AI reads for it. */
  note: string;
  text: string | null | undefined;
  /** Stands there until it is written. */
  children?: ReactNode;
  pin: ReactNode;
  ready: boolean;
  pending: boolean;
  disabled: boolean;
  write: () => void;
}) {
  const { title, text, ready, pending, disabled, write } = props;
  return (
    <section className="grid min-w-0 content-start gap-2">
      <div className="flex min-h-6 items-center gap-1">
        <h3 className="mr-1 text-sm leading-5 font-semibold">{title}</h3>
        {text && pending ? (
          <Spinner className="size-3.5" aria-label="Writing it again" />
        ) : text && ready ? (
          <QuietButton
            icon={RefreshCw}
            aria-label={props.label + " again"}
            hint={"Write it again. " + props.note}
            disabled={disabled}
            onClick={write}
          />
        ) : null}
        {props.pin}
      </div>
      {text ? (
        <div className="max-w-[75ch] text-sm leading-6" aria-live="polite">
          <AssistantMarkdown content={text} />
        </div>
      ) : (
        <>
          {props.children}
          <AiAction
            label={props.label}
            again={props.label}
            note={props.note}
            ready={ready}
            disabled={disabled}
            pending={pending}
            done={false}
            onClick={write}
          />
        </>
      )}
    </section>
  );
}
