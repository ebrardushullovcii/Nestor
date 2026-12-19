import { LIVE_ANSWER_WINDOW, type LiveAnswerContext } from "@nestor/contracts";
import {
  Layers,
  History,
  LoaderCircle,
  CircleAlert,
  Layers2,
} from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { AutomationLink } from "../settings/automation";
import { useLiveValue } from "../state/live-store";

function Count({
  label,
  used,
  limit,
}: {
  label: string;
  used: number;
  limit: number;
}) {
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span>{label}</span>
        <span className="tabular-nums text-muted-foreground">
          {used} / {limit}
        </span>
      </div>
      <div
        aria-hidden
        className="h-1 overflow-hidden rounded-full bg-(--border)"
      >
        <div
          className="h-full rounded-full bg-primary"
          style={{ width: (used / limit) * 100 + "%" }}
        />
      </div>
    </div>
  );
}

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
    resume && "Base résumé",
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
      {sources.join(" · ") || "No additional context selected"}
    </p>
  );
}

function SummaryProgress({
  context,
  close,
}: {
  context: LiveAnswerContext;
  close: () => void;
}) {
  const { compaction, last } = context;
  const descriptions = {
    waiting: "Ready to summarize when enough conversation builds up.",
    updating: "Updating in the background. You can keep asking questions.",
    ready: "Summary ready for live answers.",
    failed: "Update failed. The next update will retry after a short delay.",
    unavailable: "Set up a model under AI model → Compaction.",
  };
  return (
    <div className="grid gap-1 border-t border-(--border) pt-3">
      <p className="font-medium">Live summary</p>
      <div role="status" className="text-foreground-soft">
        {compaction
          ? descriptions[compaction.state]
          : "Off. Older messages stay in Review."}
        {compaction && (compaction.lines > 0 || compaction.turns > 0) ? (
          <p>
            Summarized · {compaction.lines} lines · {compaction.turns} Q&As
          </p>
        ) : null}
        {last?.usedSummary ? <p>Included in the last request.</p> : null}
      </div>
      <AutomationLink name="autoCompact" onOpen={close} />
    </div>
  );
}

function contextIndicator(context: LiveAnswerContext) {
  const state = context.compaction?.state;
  if (state === "updating") return { label: "Summarizing", Icon: LoaderCircle };
  if (state === "failed" || state === "unavailable")
    return { label: "Summary issue", Icon: CircleAlert };
  if (state === "ready") return { label: "Summary ready", Icon: Layers2 };
  if (hasEarlier(context)) return { label: "Recent context", Icon: History };
  return { label: "Context", Icon: Layers };
}

function ContextDetails({
  context,
  close,
}: {
  context: LiveAnswerContext;
  close: () => void;
}) {
  const { last } = context;
  return (
    <div className="grid gap-3 text-[13px] leading-5">
      <p className="font-medium [overflow-wrap:anywhere]">
        {last ? "Last request · " + last.model : "No live question sent yet"}
      </p>
      <Count
        label="Transcript lines"
        used={last?.lines ?? 0}
        limit={LIVE_ANSWER_WINDOW.lines}
      />
      <Count
        label="Earlier Q&As"
        used={last?.turns ?? 0}
        limit={LIVE_ANSWER_WINDOW.turns}
      />
      <p className="text-muted-foreground">
        {hasEarlier(context)
          ? "Only recent messages were included in full. Review keeps the complete call."
          : "Live answers use recent transcript lines and completed answers."}
      </p>
      <p className="text-foreground-soft">
        {context.includeMySpeech
          ? "Live AI context includes microphone speech."
          : "Microphone speech stays out of live AI context."}
      </p>
      <SummaryProgress context={context} close={close} />
      <div className="grid gap-1 border-t border-(--border) pt-3">
        <p className="font-medium">
          {last ? "Additional context" : "Selected for live answers"}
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

export function AnswerContext({ compact = false }: { compact?: boolean }) {
  const context = useLiveValue((view) => view.answerContext);
  const [open, show] = useState(false);
  if (!context) return null;
  const { label, Icon } = contextIndicator(context);
  return (
    <>
      <Button
        type="button"
        size={compact ? "icon-xs" : "xs"}
        variant="ghost"
        className={
          label !== "Context" ? "text-primary" : "text-muted-foreground"
        }
        aria-label="Live answer context"
        aria-haspopup="dialog"
        title={label + " · View live answer context"}
        onClick={() => show(true)}
      >
        <Icon
          className={
            Icon === LoaderCircle ? "motion-safe:animate-spin" : undefined
          }
        />
        {compact ? null : label}
      </Button>
      {open ? (
        <Dialog
          title="Live answer context"
          size="sm"
          open
          onClose={() => show(false)}
        >
          <ContextDetails context={context} close={() => show(false)} />
        </Dialog>
      ) : null}
    </>
  );
}
