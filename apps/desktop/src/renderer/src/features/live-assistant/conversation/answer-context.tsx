import { HintTip } from "@renderer/components/ui/tooltip";
import type { LiveAnswerContext, LiveCompaction } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { cn } from "@renderer/lib/utils";
import { useLiveValue } from "../state/live-store";
import {
  CompactContext,
  ContextRing,
  WindowCount,
  contextShare,
  nearing,
  worthShortening,
} from "./context-meter";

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
    unavailable: "Set up an AI in Settings › AI model.",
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
  if (!context) return null;
  const share = context.last ? contextShare(context.last) : 0;
  const busy = context.compaction?.state === "updating";
  const full = !!context.last && worthShortening(context.last);
  const label = busy
    ? "Shortening the older part of the call"
    : `${share}% of the context used. Click for details`;
  return (
    <div className="ml-auto flex shrink-0 items-center">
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
          {full ? (
            <span className="beside-left-out:hidden">{share}%</span>
          ) : null}
        </Button>
      </HintTip>
      {full ? <CompactContext context={context} /> : null}
      {open ? (
        <Dialog
          title="What the AI is given"
          size="sm"
          open
          onClose={() => show(false)}
        >
          <ContextDetails context={context} />
        </Dialog>
      ) : null}
    </div>
  );
}
