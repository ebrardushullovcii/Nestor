import type { LiveAnswerContext } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Progress } from "@renderer/components/ui/progress";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { failureText } from "../shell/attempt";

/** How much of the answer model's live window the last request used. */
type Usage = { chars: number; limit: number };
/** Past 1 while a summary is still being written. */
const windowShare = ({ chars, limit }: Usage) => chars / limit;
/** From 70% a summary is prepared, so the meter turns to a warning. */
export const nearing = (usage: Usage) => windowShare(usage) >= 0.7;

/** Before that there is nothing to do about it, so only the circle shows. */
export const worthShortening = (usage: Usage) => windowShare(usage) >= 0.5;

const percent = (usage: Usage) => Math.round(windowShare(usage) * 100) + "%";
const thousands = (chars: number) => Math.round(chars / 1000) + "k";

export const contextShare = (usage: Usage) =>
  Math.round(windowShare(usage) * 100);

/** A small pie of the context used; it spins while the older part is compacted. */
export function ContextRing({ share, busy }: { share: number; busy: boolean }) {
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
        strokeOpacity="0.3"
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

export function WindowCount({ usage }: { usage: Usage }) {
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
  unavailable: "Set up an AI in Settings › AI model.",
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
export function CompactContext({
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
        className={cn(
          "px-1.5 beside-left-out:hidden",
          failed && "text-destructive",
        )}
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
