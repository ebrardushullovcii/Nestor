import { AnswerContext } from "../answering/answer-context";
import { AudioLines, X } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";
import { CallReference } from "../session/call-reference";
import { callStatus } from "../session/call-status";
import { TranscriptList } from "../session/transcript-list";
import { captionSpeaker } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";
import type { LiveSession } from "@nestor/contracts";
import { AnswerChat } from "./popup-chat";
import { PopupSettings } from "./popup-settings";
import { PopupToolbar } from "./popup-toolbar";
import { usePopupView } from "./use-popup-view";

const drag = { WebkitAppRegion: "drag" } as CSSProperties;

function RecentTranscript() {
  const speakerName = useLiveValue(captionSpeaker);
  const captions = useLiveValue((view) => view.captions);
  const lines = useLiveValue((view) => view.lines);
  return (
    <TranscriptList
      speakerName={speakerName}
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
          <span className="truncate text-(length:--text-small) font-semibold">
            {title}
          </span>
          <span aria-hidden className="text-muted-foreground">
            /
          </span>
          <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
            <span
              aria-hidden
              className={cn(
                "size-2 rounded-full",
                status === "Listening" ? "bg-primary" : "bg-current",
              )}
            />
            {status}
          </span>
        </div>
        <AnswerContext compact />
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
          className="max-h-[clamp(2.5rem,calc(50dvh-9rem),22dvh)] shrink-0 overflow-y-auto border-b border-(--surface-panel-border) pb-2 [overflow-wrap:anywhere] popup-short:max-h-10.5 popup-short:pb-0.5 popup-short:[scrollbar-width:none]"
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
      <AnswerChat compact />
    </CallReference>
  );
}

function LivePopup({ session }: { session: LiveSession }) {
  const toolOnly = location.hash.endsWith("/toolbar");
  const layout = useLiveValue((view) => view.toolbar);
  const settings = useLiveValue((view) => view.settings);
  const status = useLiveValue((view) => view.status);
  const layerHidden = useLiveValue((view) => !!view.layerHidden);
  const screenshotError = useLiveValue((view) => view.screenshotError);
  const { view: appearance, focus, outline } = usePopupView();
  const [error, setError] = useState("");
  useEffect(() => {
    setError(screenshotError ?? "");
  }, [screenshotError]);
  if (!settings || !status) return null;
  const controls = { session, status, settings, layerHidden: !!layerHidden };
  return (
    <main
      onPointerDown={focus}
      className={cn(
        "flex h-screen overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) text-foreground",
        outline,
      )}
    >
      {!toolOnly ? (
        <div
          data-scroll-gutter="none"
          className="call-popup flex min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5 [@media(max-height:460px)]:gap-1 [@media(max-height:460px)]:py-1.5"
        >
          <ChatHeader title={session.title} />
          {layout?.detached ? <PopupSettings view={controls} detached /> : null}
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
      ) : null}
      {toolOnly || !layout?.detached ? (
        <PopupToolbar
          toolOnly={toolOnly}
          collapsed={!!layout?.collapsed}
          view={controls}
          appearance={appearance}
          error={setError}
        />
      ) : null}
    </main>
  );
}

export function PopupRoute() {
  const session = useLiveValue((view) => view.session);
  return session ? <LivePopup key={session.id} session={session} /> : null;
}
