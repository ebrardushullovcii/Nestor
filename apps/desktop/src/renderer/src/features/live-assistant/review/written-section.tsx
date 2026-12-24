import { RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { Panel } from "@renderer/components/ui/panel";
import { Spinner } from "@renderer/components/ui/spinner";
import { Problem, useAttempt } from "../shell/attempt";
import { LoadingNote } from "../shell/loading-note";

/** Small, so that what is written below it stands out. */
export const SECTION_TITLE =
  "text-(length:--text-title) font-semibold text-(--text-headline)";

interface WrittenProps {
  title: string;
  /** How far the AI is with it. Nothing when it was never asked. */
  state: { pending: boolean; error: string | null } | undefined;
  /** There is something to read, also while it is written again. */
  written: boolean;
  /** "Writing the summary…" */
  writing: string;
  /** The button for another try at it. */
  redo: string;
  /** An AI model is set up. */
  ready: boolean;
  write: () => Promise<void>;
  /** In its place until it is asked for the first time. */
  before: (write: () => void) => ReactNode;
  children: ReactNode;
}

/** Beside the title once there is something to read. */
function WrittenAction(props: {
  pending: boolean;
  writing: string;
  redo: string;
  again: (() => void) | undefined;
}) {
  const { pending } = props;
  if (!pending && !props.again) return null;
  return (
    // One button for both, so the keyboard stays on it.
    <Button
      size="sm"
      variant="ghost"
      pending={pending}
      className="aria-busy:text-foreground-soft"
      onClick={props.again}
    >
      {pending ? <Spinner aria-hidden /> : <RotateCcw />}
      {pending ? props.writing : props.redo}
    </Button>
  );
}

function useWriting({ state, ready, write }: WrittenProps) {
  const { attempt, problem } = useAttempt();
  const pending = !!state?.pending;
  return {
    pending,
    failed: pending ? "" : problem || state?.error || "",
    write: () => void attempt(write),
    again: ready ? () => void attempt(write) : undefined,
  };
}

/** What the AI writes after a call: asked for, on its way, failed, or there to read. */
export function WrittenSection(props: WrittenProps) {
  const { title, written, writing, children } = props;
  const { pending, failed, write, again } = useWriting(props);
  return (
    <section aria-label={title} className="grid min-w-0 gap-3">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h2 className={SECTION_TITLE}>{title}</h2>
        {written ? (
          <WrittenAction
            pending={pending}
            writing={writing}
            redo={props.redo}
            again={failed ? undefined : again}
          />
        ) : null}
      </div>
      {failed ? <Failed text={failed} again={again} /> : null}
      {written ? children : null}
      {!written && pending ? <Writing text={writing} /> : null}
      {written || pending || failed ? null : props.before(write)}
    </section>
  );
}

function Failed(props: { text: string; again: (() => void) | undefined }) {
  return (
    <Panel className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <Problem text={props.text} />
      {props.again ? (
        <Button size="sm" variant="soft" onClick={props.again}>
          Try again
        </Button>
      ) : null}
    </Panel>
  );
}

const LINES = ["w-11/12", "w-4/5", "w-2/3"];

/** Lines where the text will be, so the page has its shape already. */
function Writing({ text }: { text: string }) {
  return (
    <Panel className="grid gap-4 px-5 py-4">
      <LoadingNote className="text-sm text-foreground-soft">{text}</LoadingNote>
      <div aria-hidden className="grid gap-3 pb-1">
        {LINES.map((width) => (
          <span key={width} className={`h-3 rounded-sm bg-skeleton ${width}`} />
        ))}
      </div>
    </Panel>
  );
}
