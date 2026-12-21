import type { LiveAnswerContext } from "@nestor/contracts";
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
import {
  ContextMeter,
  SummarizeNow,
  WindowCount,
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
    waiting:
      "Summarizes the oldest part in the background when a long call nears the limit.",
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
          : "Off. When a long call passes the limit, the oldest part is left out."}
        {compaction && (compaction.lines > 0 || compaction.turns > 0) ? (
          <p>
            Summarized · {compaction.lines} lines · {compaction.turns} Q&As
          </p>
        ) : null}
        {last?.usedSummary ? <p>Included in the last request.</p> : null}
      </div>
      <SummarizeNow context={context} />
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

function triggerTone(label: string, last: LiveAnswerContext["last"]) {
  if (last && nearing(last)) return "text-(--warning-text)";
  return label !== "Context" ? "text-primary" : "text-muted-foreground";
}

/** The header button: state icon, and how full the live window is. */
function ContextTrigger({
  context,
  compact,
  open,
}: {
  context: LiveAnswerContext;
  compact: boolean;
  open: () => void;
}) {
  const { label, Icon } = contextIndicator(context);
  const { last } = context;
  const spinning = Icon === LoaderCircle;
  const usage = last ? ` · ${Math.round(last.chars / 1000)}k characters` : "";
  return (
    <Button
      type="button"
      size={compact && !last ? "icon-xs" : "xs"}
      variant="ghost"
      className={triggerTone(label, last)}
      aria-label="Live answer context"
      aria-haspopup="dialog"
      title={label + usage + " · View live answer context"}
      onClick={open}
    >
      {compact && last && !spinning ? null : (
        <Icon className={spinning ? "motion-safe:animate-spin" : undefined} />
      )}
      {compact ? null : label}
      {last ? <ContextMeter usage={last} full={!compact} /> : null}
    </Button>
  );
}

export function AnswerContext({ compact = false }: { compact?: boolean }) {
  const context = useLiveValue((view) => view.answerContext);
  const [open, show] = useState(false);
  if (!context) return null;
  return (
    <>
      <ContextTrigger
        context={context}
        compact={compact}
        open={() => show(true)}
      />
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
