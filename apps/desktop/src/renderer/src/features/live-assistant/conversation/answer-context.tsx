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
} from "./context-meter";

function hasEarlier({ last }: LiveAnswerContext) {
  return last?.earlierLines || last?.earlierTurns;
}

function jobSources({
  posting,
  resume,
  prep,
  summaries,
  last,
}: LiveAnswerContext) {
  return [
    posting && "Job posting",
    resume && "What I sent them",
    prep && (last ? "Prep exchanges (" + last.prep + ")" : "Recent prep chat"),
    summaries &&
      (last
        ? "Prior summaries (" + last.summaries + ")"
        : "Previous interview summaries"),
  ];
}

function ContextSources({ context }: { context: LiveAnswerContext }) {
  const { last } = context;
  const notes = useLiveValue((view) => !!view.session?.context.trim());
  const instructions = useLiveValue(
    (view) => !!view.settings.answer.instructions.trim(),
  );
  const sources = [
    notes && "About this call",
    (last?.instructions ?? instructions) && "Standing instructions",
    ...jobSources(context),
    last?.images ? "Images (" + last.images + ")" : null,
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
    updating: "Compacting in the background. You can keep asking.",
    ready: "The older part is shortened and ready.",
    failed: "Compacting failed. It tries again shortly.",
    unavailable: "Set up an AI in Settings › AI model.",
  };
  return (
    <div className="grid gap-1 border-t border-(--border) pt-3">
      <p className="font-medium">Older part of the call</p>
      <div role="status" className="text-foreground-soft">
        {descriptions[state]}
        {lines > 0 || turns > 0 ? (
          <p>
            Shortened · {lines} lines · {turns} Q&As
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
          ? `${last.lines} transcript lines and ${last.turns} earlier answers sent in full.`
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
        Only images attached to this question are sent. Attach them again to
        reuse them.
      </p>
    </div>
  );
}

/**
 * How full the answer model's context is, and the button that shortens it.
 * One line under the chat box; the ring opens what the last answer was sent.
 */
export function AnswerContext() {
  const context = useLiveValue((view) => view.answerContext);
  const [open, show] = useState(false);
  if (!context) return null;
  const share = context.last ? contextShare(context.last) : 0;
  const busy = context.compaction?.state === "updating";
  const label = busy
    ? "Compacting the older part of the call"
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
          {share}%
        </Button>
      </HintTip>
      <CompactContext context={context} />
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
