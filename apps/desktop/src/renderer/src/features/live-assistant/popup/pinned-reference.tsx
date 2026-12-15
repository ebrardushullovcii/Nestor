import type { LivePin } from "@nestor/contracts";
import { Pin, X } from "lucide-react";
import { type CSSProperties, memo } from "react";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { Button } from "@renderer/components/ui/button";

import { usePopupView } from "./use-popup-view";

const labels = {
  answer: "Pinned answer",
  prep: "Pinned prep answer",
  brief: "Pinned job brief",
  company: "Pinned company overview",
  roles: "Pinned roles",
};
const drag = { WebkitAppRegion: "drag" } as CSSProperties;

// Changing the focus outline should never reparse a long answer.
const PinnedMarkdown = memo(AssistantMarkdown);

export function PinnedReference({ pin }: { pin: LivePin | null }) {
  const { focus, outline } = usePopupView();
  return (
    <main
      className={
        "flex h-screen min-w-0 flex-col bg-(--surface-panel) text-foreground " +
        outline
      }
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-(--surface-panel-border) px-3 py-2">
        <div
          onPointerDown={focus}
          style={drag}
          className="flex min-w-0 flex-1 items-center gap-2 py-1 text-xs font-medium text-primary"
        >
          <Pin className="size-3.5" />
          {pin ? labels[pin.kind] : "Pinned reference"}
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Close pinned window"
          onClick={() => void window.nestor.window.close()}
        >
          <X />
        </Button>
      </header>
      <section
        onPointerDown={focus}
        className="grid min-h-0 flex-1 content-start gap-3 overflow-y-auto p-4 text-sm [overflow-wrap:anywhere]"
      >
        {pin ? (
          <>
            <h1 className="text-base font-semibold leading-snug">
              {pin.title}
            </h1>
            {pin.detail ? (
              <p className="whitespace-pre-wrap leading-5 text-foreground-soft">
                {pin.detail}
              </p>
            ) : null}
            {pin.answer ? <PinnedMarkdown content={pin.answer} /> : null}
          </>
        ) : (
          <p role="status">This reference is no longer available.</p>
        )}
      </section>
    </main>
  );
}
