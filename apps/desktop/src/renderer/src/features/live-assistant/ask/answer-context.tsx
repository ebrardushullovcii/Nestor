import type { LiveAnswerContext, LiveCompaction } from "@nestor/contracts";
import { useState } from "react";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { cn } from "@renderer/lib/utils";
import { Progress } from "@renderer/components/ui/progress";
import { FADING_DIALOG } from "../shared/fading-dialog";
import { useCloseWhileTyping } from "../shared/use-close-while-typing";
import { useLiveValue } from "../state/live-store";
import { failureText } from "../shared/attempt";

function hasEarlier({ last }: LiveAnswerContext) {
  return last?.earlierLines || last?.earlierTurns;
}

const CV_NAMES = { sent: "The CV you sent them", base: "Your base CV" };
const counted = (what: string, count: number) =>
  count + " " + what + (count === 1 ? "" : "s");

/** What the last answer was given. */
const usedSources = (last: NonNullable<LiveAnswerContext["last"]>) => [
  last.posting && "Job posting",
  last.cv && CV_NAMES[last.cv],
  last.projects && counted("project", last.projects) + " of yours",
  last.prep && counted("prep answer", last.prep),
  last.examples && counted("example", last.examples) + " of yours",
  last.summaries && counted("earlier round", last.summaries),
];

/** What the next one will be given. */
const chosenSources = (now: LiveAnswerContext) => [
  now.posting && "Job posting",
  now.resume && now.facts.cv && CV_NAMES[now.facts.cv],
  now.projects &&
    now.facts.projects &&
    counted("project", now.facts.projects) + " of yours",
  now.prep && "Recent prep chat",
  now.examples && "Your examples",
  now.summaries &&
    now.facts.rounds &&
    counted("earlier round", now.facts.rounds),
];

function ContextSources({ context }: { context: LiveAnswerContext }) {
  const { last } = context;
  const notes = useLiveValue((view) => !!view.session?.context.trim());
  const instructions = useLiveValue(
    (view) => !!view.settings.answer.instructions.trim(),
  );
  const sources = [
    notes && "About this call",
    (last?.instructions ?? instructions) && "Standing instructions",
    ...(last ? usedSources(last) : chosenSources(context)),
    last?.images ? counted("picture", last.images) : null,
  ].filter(Boolean);
  return (
    <p className="text-foreground-soft">
      {sources.join(" · ") || "Nothing else"}
    </p>
  );
}

function SummaryProgress(props: {
  compaction: LiveCompaction;
  used: boolean | undefined;
}) {
  const { state, lines, turns } = props.compaction;
  const descriptions = {
    waiting:
      "The oldest part is shortened in the background when a long call nears the limit.",
    updating: "Shortening in the background. You can keep asking.",
    ready: "The older part is shortened and ready.",
    failed: "Shortening failed. It tries again shortly.",
    unavailable: "Check the background model in Settings › AI.",
  };
  return (
    <div className="grid gap-1 border-t border-(--border) pt-3">
      <p className="font-medium">Older part of the call</p>
      <div role="status" className="text-foreground-soft">
        {descriptions[state]}
        {lines > 0 || turns > 0 ? (
          <p>
            Shortened · {counted("line", lines)} · {counted("Q&A", turns)}
          </p>
        ) : null}
        {props.used ? <p>Used in the last answer.</p> : null}
      </div>
    </div>
  );
}

function ContextDetails({ context }: { context: LiveAnswerContext }) {
  const { compaction, last } = context;
  return (
    <div className="grid gap-3 text-(length:--text-small) leading-5">
      <p className="font-medium [overflow-wrap:anywhere]">
        {last ? "Last request · " + last.model : "No live question sent yet"}
      </p>
      {last ? <WindowCount usage={last} /> : null}
      <p className="text-muted-foreground">
        {last
          ? `${counted("transcript line", last.lines)} and ${counted("earlier answer", last.turns)} sent in full.`
          : "Live answers include the whole call so far."}{" "}
        {hasEarlier(context)
          ? "The oldest part was left out to stay within the limit. Review keeps the complete call."
          : null}
      </p>
      <p className="text-foreground-soft">
        {context.includeMySpeech
          ? "What you say yourself is sent too."
          : "What you say yourself is not sent."}
      </p>
      <div>
        <CompactContext look="soft" context={context} />
      </div>
      {compaction ? (
        <SummaryProgress compaction={compaction} used={last?.usedSummary} />
      ) : null}
      <div className="grid gap-1 border-t border-(--border) pt-3">
        <p className="font-medium">
          {last ? "Also sent" : "Sent with each answer"}
        </p>
        <ContextSources context={context} />
      </div>
      <p className="text-xs text-muted-foreground">
        Pictures you sent earlier go along, if the model reads pictures, until
        the older part is shortened.
      </p>
    </div>
  );
}

/**
 * How full the answer model's context is, as a ring under the chat box that
 * opens what the last answer was sent. From half full on the button that
 * shortens it stands beside it; before, it is only in there.
 */
export function AnswerContext() {
  const context = useLiveValue((view) => view.answerContext);
  const [open, show] = useState(false);
  useCloseWhileTyping(open, () => show(false));
  if (!context) return null;
  const share = context.last ? contextShare(context.last) : 0;
  const busy = context.compaction?.state === "updating";
  const full = !!context.last && worthShortening(context.last);
  const label = busy
    ? "Shortening the older part of the call"
    : `${share}% of the context used. Click for details`;
  return (
    <div className="-mr-1 ml-auto flex shrink-0 items-center">
      <HintTip content={label} side="top">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          // The focus line stays inside, clear of the name beside it.
          className={cn(
            "gap-1 px-1 font-normal tabular-nums focus-visible:-outline-offset-2",
            context.last && nearing(context.last)
              ? "text-(--warning-text)"
              : "text-muted-foreground",
          )}
          aria-label={label}
          aria-haspopup="dialog"
          onClick={() => show(true)}
        >
          <ContextRing share={share} busy={busy} />
          {full ? share + "%" : null}
        </Button>
      </HintTip>
      {full ? <CompactContext context={context} /> : null}
      {open ? (
        <Dialog
          title="What the AI is given"
          size="sm"
          className={FADING_DIALOG}
          open
          onClose={() => show(false)}
        >
          <ContextDetails context={context} />
        </Dialog>
      ) : null}
    </div>
  );
}

/** How much of the answer model's live window the last request used. */
type Usage = { chars: number; limit: number };
/** Past 1 while a summary is still being written. */
const windowShare = ({ chars, limit }: Usage) => chars / limit;
/** From 70% a summary is prepared, so the meter turns to a warning. */
const nearing = (usage: Usage) => windowShare(usage) >= 0.7;

/** Before that there is nothing to do about it, so only the circle shows. */
const worthShortening = (usage: Usage) => windowShare(usage) >= 0.5;

const percent = (usage: Usage) => Math.round(windowShare(usage) * 100) + "%";
const thousands = (chars: number) => Math.round(chars / 1000) + "k";

const contextShare = (usage: Usage) => Math.round(windowShare(usage) * 100);

/** A small pie of the context used; it spins while the older part is compacted. */
function ContextRing({ share, busy }: { share: number; busy: boolean }) {
  const r = 5;
  const length = 2 * Math.PI * r;
  const filled = busy ? 0.3 : Math.min(share / 100, 1);
  return (
    <svg
      viewBox="0 0 14 14"
      className={cn("size-4! -rotate-90", busy && "motion-safe:animate-spin")}
      aria-hidden
    >
      <circle
        cx="7"
        cy="7"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.65"
        strokeWidth="1.5"
      />
      {filled > 0 ? (
        <circle
          cx="7"
          cy="7"
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeDasharray={length}
          strokeDashoffset={length * (1 - filled)}
        />
      ) : null}
    </svg>
  );
}

function WindowCount({ usage }: { usage: Usage }) {
  const near = nearing(usage);
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span>Call history</span>
        <span
          className={cn(
            "tabular-nums",
            near ? "text-(--warning-text)" : "text-muted-foreground",
          )}
        >
          {thousands(usage.chars)} / {thousands(usage.limit)} characters ·{" "}
          {percent(usage)}
        </span>
      </div>
      <Progress
        aria-hidden
        value={Math.min(windowShare(usage), 1) * 100}
        tone={near ? "warning" : "default"}
      />
      {usage.chars > usage.limit ? (
        <p className="text-xs text-muted-foreground">
          Over the limit while the summary is written. Up to{" "}
          {thousands(Math.round(usage.limit * 1.3))} is kept before the oldest
          part is left out.
        </p>
      ) : null}
    </div>
  );
}

/** Below this there is nothing older to shorten. */
const ENOUGH = 4_000;

const HINTS = {
  short: "Nothing to shorten yet. The call is still short.",
  ready:
    "Shortens the older part of the call for the AI. Your transcript stays whole.",
  done: "The older part is shortened. The next answer uses it, and the circle goes down then.",
};

const PROBLEMS = {
  failed: "Couldn’t shorten it. Try again.",
  unavailable: "Check the background model in Settings › AI.",
};
type Failure = keyof typeof PROBLEMS;

/** Presses the button, and says what came of it until the next answer. */
function useCompacting({ last, compaction }: LiveAnswerContext) {
  const [refused, refuse] = useState("");
  /** What the last answer was sent when they pressed it. */
  const [pressed, press] = useState("");
  const sent = JSON.stringify(last);
  const state = compaction?.state;
  const result = pressed === sent ? state : undefined;
  const run = () => {
    refuse("");
    press(sent);
    window.nestor.liveAssistant
      .compactContext()
      .catch((reason: unknown) => refuse(failureText(reason, PROBLEMS.failed)));
  };
  const failed =
    refused ||
    (result && result in PROBLEMS ? PROBLEMS[result as Failure] : "");
  return {
    run,
    failed,
    busy: state === "updating",
    done: result === "ready" && !refused,
  };
}

const SHORTEN = (
  <span>
    Shorten<span className="@max-[18rem]:hidden"> call memory</span>
  </span>
);

/** Shortens the older part of the call now, instead of near the limit. */
function CompactContext({
  context,
  look = "ghost",
}: {
  context: LiveAnswerContext;
  /** `soft` where it stands alone, so it looks like a button. */
  look?: "ghost" | "soft";
}) {
  const { run, failed, busy, done } = useCompacting(context);
  const enough = (context.last?.chars ?? 0) >= ENOUGH;
  const hint = HINTS[done ? "done" : enough ? "ready" : "short"];
  return (
    <HintTip content={failed || hint} side="top" align="end">
      <Button
        type="button"
        size="xs"
        variant={look}
        className={cn("px-1.5", failed && "text-destructive")}
        disabled={!enough || done}
        pending={busy}
        aria-label="Shorten call memory"
        onClick={run}
      >
        {failed ? "Couldn’t shorten" : done ? "Shortened" : SHORTEN}
      </Button>
    </HintTip>
  );
}
