import { AudioLines, X } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import { Button } from "@renderer/components/ui/button";
import { CallReference } from "../session/call-reference";
import { callStatus } from "../session/call-status";
import { TranscriptList } from "../session/transcript-list";
import { useLiveValue } from "../state/live-store";
import type { LiveSession } from "@nestor/contracts";
import { PopupChat } from "./popup-chat";
import { PopupToolbar } from "./popup-toolbar";
import { usePopupView } from "./use-popup-view";

const drag = { WebkitAppRegion: "drag" } as CSSProperties;

function RecentTranscript() {
  const captions = useLiveValue((view) => view.captions);
  const lines = useLiveValue((view) => view.lines);
  return (
    <TranscriptList
      captions={captions}
      lines={lines?.slice(-4) ?? []}
      empty="No speech yet."
    />
  );
}

function ChatHeader({ title }: { title: string }) {
  const status = useLiveValue(callStatus);
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <header className="flex shrink-0 items-center gap-2">
        <div
          style={drag}
          className="flex min-w-0 flex-1 items-center gap-2 py-1 text-xs"
        >
          <span className="truncate font-medium">{title}</span>
          <span className="shrink-0 text-muted-foreground">{status}</span>
        </div>
        <Button
          size="icon-xs"
          variant={expanded ? "secondary" : "ghost"}
          aria-label="Recent transcript"
          title="Recent transcript"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <AudioLines />
        </Button>
      </header>
      {expanded ? (
        <section
          aria-label="Recent transcript"
          className="max-h-[22vh] shrink-0 overflow-y-auto border-b border-(--surface-panel-border) pb-2 [overflow-wrap:anywhere]"
        >
          <RecentTranscript />
        </section>
      ) : null}
    </>
  );
}

function ChatReference({ context }: { context: string }) {
  const brief = useLiveValue((view) => view.brief);
  const ready = useLiveValue((view) => view.status.answer.ready);
  const activity = useLiveValue((view) => view.suggestions.length);
  const screenshotId = useLiveValue((view) => {
    const last = view.turns.at(-1);
    return last?.trigger === "screenshot" ? last.id : undefined;
  });
  return (
    <CallReference
      popup
      brief={brief}
      context={context}
      ready={!!ready}
      activity={activity ?? 0}
      screenshotId={screenshotId}
    >
      <PopupChat />
    </CallReference>
  );
}

function LivePopup({ session }: { session: LiveSession }) {
  const settings = useLiveValue((view) => view.settings);
  const layerHidden = useLiveValue((view) => !!view.layerHidden);
  const screenshotError = useLiveValue((view) => view.screenshotError);
  const { view: appearance, focus, outline } = usePopupView();
  const [error, setError] = useState("");
  useEffect(() => {
    setError(screenshotError ?? "");
  }, [screenshotError]);
  if (!settings) return null;
  return (
    <main
      onPointerDown={focus}
      className={
        "flex h-screen overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) text-foreground " +
        outline
      }
    >
      <div className="flex min-w-0 flex-1 flex-col gap-2 p-2.5">
        <ChatHeader title={session.title} />
        {error ? (
          <div
            role="alert"
            className="flex max-h-16 items-start gap-1 overflow-auto text-xs text-destructive"
          >
            <span className="flex-1 [overflow-wrap:anywhere]">{error}</span>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Dismiss error"
              onClick={() => setError("")}
            >
              <X />
            </Button>
          </div>
        ) : null}
        <ChatReference context={session.context} />
      </div>
      <PopupToolbar
        view={{ session, settings, layerHidden: !!layerHidden }}
        appearance={appearance}
        error={setError}
      />
    </main>
  );
}

export function PopupRoute() {
  const session = useLiveValue((view) => view.session);
  return session ? <LivePopup key={session.id} session={session} /> : null;
}
