import { cn } from "@renderer/lib/cn";
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import type { useAssistant } from "../shared/tools/assistant-provider";
import {
  ASSISTANT_SIDEBAR_MAX_WIDTH,
  ASSISTANT_SIDEBAR_MIN_WIDTH,
} from "../shared/tools/assistant-provider";

import type { ReactNode } from "react";
import type { useComposerAttachments } from "./composer/use-assistant-composer";
import type { useAssistantPanel } from "./use-assistant-panel";

export function AssistantPanelShell({
  assistant,
  panel,
  geometry,
  children,
  drag,
  onKeyDown,
}: {
  assistant: NonNullable<ReturnType<typeof useAssistant>>;
  panel: ReturnType<typeof useAssistantPanel>;
  geometry: { headerBottom: number; contentWidth: number };
  children: ReactNode;
  drag: ReturnType<typeof useComposerAttachments>;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
}) {
  const { open, width, narrow, showPanel, leaving, setLeaving, asideRef } =
    panel;
  const { headerBottom, contentWidth } = geometry;
  const { setDragging, onDrop } = drag;
  // Resizing from the left edge, within 320–480px.
  const onResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!assistant) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    const move = (moveEvent: PointerEvent) => {
      assistant.setWidth(startWidth + (startX - moveEvent.clientX));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const panelStyle: CSSProperties = {
    top: headerBottom,
    width: narrow ? contentWidth : width,
    maxWidth: "calc(100vw - var(--job-finder-side-width, 0px))",
  };

  return createPortal(
    <>
      {open && narrow && !showPanel ? (
        <NarrowSwitch assistant={assistant} floating />
      ) : null}
      <aside
        aria-label="Assistant"
        className={cn(
          "fixed bottom-0 right-0 z-[120] flex flex-col border-l border-(--surface-panel-shell-border) bg-background text-(length:--text-body) leading-5 text-foreground",
          !showPanel && !leaving && "hidden",
          leaving && "pointer-events-none",
        )}
        data-assistant-leaving={leaving ? "" : undefined}
        data-assistant-sidebar
        data-assistant-narrow={narrow ? "true" : "false"}
        inert={leaving}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget) setLeaving(false);
        }}
        onDragLeave={() => setDragging(false)}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            setDragging(true);
          }
        }}
        onDrop={onDrop}
        onKeyDown={onKeyDown}
        ref={asideRef}
        style={panelStyle}
      >
        {open && narrow ? <NarrowSwitch assistant={assistant} /> : null}
        {!narrow ? (
          <div
            aria-label="Resize the assistant"
            aria-orientation="vertical"
            aria-valuemax={ASSISTANT_SIDEBAR_MAX_WIDTH}
            aria-valuemin={ASSISTANT_SIDEBAR_MIN_WIDTH}
            aria-valuenow={width}
            className="absolute inset-y-0 -left-1.5 z-20 w-3 cursor-col-resize outline-none focus-ring"
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") assistant.setWidth(width + 16);
              if (event.key === "ArrowRight") assistant.setWidth(width - 16);
            }}
            onPointerDown={onResizeStart}
            role="separator"
            tabIndex={0}
          />
        ) : null}

        {children}
      </aside>
    </>,
    document.body,
  );
}

function NarrowSwitch({
  assistant,
  floating,
}: {
  assistant: NonNullable<ReturnType<typeof useAssistant>>;
  floating?: boolean;
}) {
  return (
    <div
      aria-label="Show the page or the chat"
      className={cn(
        "flex overflow-hidden rounded-full border border-(--control-border) bg-(--surface-panel) text-(length:--text-small)",
        floating ? "fixed bottom-4 left-4 z-[125]" : "w-fit shrink-0",
      )}
      data-assistant-narrow-switch
      role="group"
    >
      {(["page", "chat"] as const).map((view) => (
        <button
          aria-pressed={assistant.narrowView === view}
          className={cn(
            "px-3 py-1.5 outline-none focus-ring",
            assistant.narrowView === view
              ? "bg-(--nav-active-surface) font-semibold text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
          key={view}
          onClick={() => assistant.setNarrowView(view)}
          type="button"
        >
          {view === "page" ? "Page" : "Chat"}
        </button>
      ))}
    </div>
  );
}
