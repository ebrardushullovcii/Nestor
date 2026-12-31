import * as React from "react";
import { Tooltip as TooltipPrimitive } from "radix-ui";

import { cn } from "@renderer/lib/cn";

const TooltipProviderPresent = React.createContext(false);

/**
 * Shared app-level tooltip provider so scanning across adjacent toolbar
 * controls opens subsequent hints smoothly without waiting the full initial
 * delay on every button. A hint is words only, so it closes as the pointer
 * leaves its control: one kept open under the pointer would cover, and take the
 * click of, the button beneath it.
 */
function TooltipProvider({
  delayDuration = 300,
  skipDelayDuration = 120,
  disableHoverableContent = true,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipProviderPresent.Provider value={true}>
      <TooltipPrimitive.Provider
        data-slot="tooltip-provider"
        delayDuration={delayDuration}
        disableHoverableContent={disableHoverableContent}
        skipDelayDuration={skipDelayDuration}
        {...props}
      >
        {children}
      </TooltipPrimitive.Provider>
    </TooltipProviderPresent.Provider>
  );
}

function Tooltip({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const hasProvider = React.useContext(TooltipProviderPresent);
  const root = <TooltipPrimitive.Root data-slot="tooltip" {...props} />;
  if (hasProvider) return root;
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={300}
      disableHoverableContent
      skipDelayDuration={120}
    >
      {root}
    </TooltipPrimitive.Provider>
  );
}

/**
 * True while the person moves focus with the keyboard. Escape, Enter or a
 * click that closes a dialog hands focus back too, but nobody asked for a hint
 * then, and it would cover what they came back to.
 */
let tabbing = false;
if (typeof window !== "undefined") {
  window.addEventListener(
    "keydown",
    ({ key }) => {
      tabbing = key === "Tab" || key.startsWith("Arrow");
    },
    true,
  );
  window.addEventListener("pointerdown", () => (tabbing = false), true);
}

function TooltipTrigger({
  onFocus,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return (
    <TooltipPrimitive.Trigger
      data-slot="tooltip-trigger"
      onFocus={(event) => {
        onFocus?.(event);
        if (!tabbing || !event.relatedTarget) event.preventDefault();
      }}
      {...props}
    />
  );
}

const closedHints = new WeakSet<Event>();
const OPEN_LAYER =
  "[role=dialog], [role=alertdialog], [role=menu], [data-slot=popover], [data-slot=select-content], [data-overlay-panel]";

/** This Escape had something to close. An explanation that shows is nothing they opened. */
const closesSomething = (event: KeyboardEvent) =>
  event.defaultPrevented &&
  (!closedHints.has(event) || !!document.querySelector(OPEN_LAYER));

function TooltipContent({
  children,
  className,
  collisionPadding = 8,
  sideOffset = 6,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        className={cn(
          "z-[70] w-fit max-w-[min(18rem,var(--radix-tooltip-content-available-width))] origin-(--radix-tooltip-content-transform-origin) rounded-(--radius-field) border border-(--control-border) bg-popover px-3 py-2 text-(length:--text-small) leading-5 [overflow-wrap:anywhere] text-popover-foreground shadow-(--select-shadow) data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:pointer-events-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
          className,
        )}
        collisionPadding={collisionPadding}
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        onEscapeKeyDown={(event) => closedHints.add(event)}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow asChild width={12} height={6}>
          {/* One pixel in, so its fill covers the edge it stands on. */}
          <svg viewBox="0 0 12 6" className="-translate-y-px overflow-visible">
            <path
              d="M0 0 6 6 12 0"
              className="fill-popover stroke-(--control-border)"
            />
          </svg>
        </TooltipPrimitive.Arrow>
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}

/**
 * Themed hover + keyboard-focus explanation tooltip.
 * Use instead of raw browser `title="..."` attributes so explanations match
 * light/dark mode, respect S4 clearance, and appear smoothly on hover or focus.
 * Never pair `HintTip` with a `title` attribute on its child element.
 */
function HintTip(props: {
  content: React.ReactNode;
  shortcut?: string | undefined;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  delayDuration?: number;
  disabled?: boolean;
  children: React.ReactElement;
}) {
  const {
    content,
    shortcut,
    side = "bottom",
    align = "center",
    delayDuration,
    disabled = false,
    children,
  } = props;
  if (disabled || content === null || content === undefined || content === "") {
    return children;
  }
  const childProps = children.props as { disabled?: boolean } | null;
  const triggerNode = childProps?.disabled ? (
    <span
      className="inline-flex max-w-full rounded-(--radius-button) focus-ring"
      data-hint-trigger="true"
      tabIndex={0}
    >
      {children}
    </span>
  ) : (
    React.cloneElement(
      children as React.ReactElement<Record<string, unknown>>,
      { "data-hint-trigger": "true" },
    )
  );
  return (
    <Tooltip {...(delayDuration !== undefined ? { delayDuration } : {})}>
      <TooltipTrigger asChild>{triggerNode}</TooltipTrigger>
      <TooltipContent align={align} side={side}>
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 text-balance">
          <span>{content}</span>
          {shortcut ? (
            <kbd className="rounded-(--radius-small) border border-(--border-subtle) px-1 font-sans text-xs leading-4 font-normal text-muted-foreground">
              {shortcut}
            </kbd>
          ) : null}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

export {
  closesSomething,
  HintTip,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
};
