import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";

type CopyState = "idle" | "copied" | "failed";

/**
 * Writes through the app's clipboard bridge and says so on the control for
 * a moment, so the feedback sits where the person pressed.
 */
function useCopy(text: string) {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const copy = () => {
    void window.nestor.jobFinder
      .writeClipboardText(text)
      .then(() => setState("copied"))
      .catch(() => setState("failed"))
      .finally(() => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setState("idle"), 1600);
      });
  };
  return { state, copy };
}

/** A Copy button that says so for a moment after it copied. */
export function CopyButton(props: {
  text: string;
  label?: string;
  /** What is copied, when the visible label does not say it alone. */
  accessibleName?: string;
  disabled?: boolean;
  variant?: "ghost" | "outline";
  size?: "xs" | "compact" | "toolbar";
  className?: string;
}) {
  const { state, copy } = useCopy(props.text);
  const label = props.label ?? "Copy";
  return (
    <Button
      aria-label={
        props.accessibleName === undefined
          ? undefined
          : state === "copied"
            ? `Copied ${props.accessibleName}`
            : `${label} ${props.accessibleName}`
      }
      className={props.className}
      disabled={props.disabled}
      onClick={copy}
      size={props.size ?? "xs"}
      variant={props.variant ?? "ghost"}
    >
      {state === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
      {state === "copied"
        ? "Copied"
        : state === "failed"
          ? "Copy failed"
          : label}
    </Button>
  );
}

/**
 * The same copy as an icon alone, for a row that offers it quietly: the
 * row shows it on hover or keyboard focus (`group/copy` on the row).
 */
export function CopyIconButton(props: {
  text: string;
  accessibleName: string;
  className?: string;
}) {
  const { state, copy } = useCopy(props.text);
  return (
    <Button
      aria-label={
        state === "copied"
          ? `Copied ${props.accessibleName}`
          : state === "failed"
            ? `Couldn’t copy ${props.accessibleName}`
            : `Copy ${props.accessibleName}`
      }
      className={cn(
        state === "idle"
          ? "opacity-0 group-focus-within/copy:opacity-100 group-hover/copy:opacity-100 focus-visible:opacity-100"
          : "opacity-100",
        state === "copied" && "text-(--success-text)",
        "transition-opacity duration-(--duration-fast) motion-reduce:transition-none",
        props.className,
      )}
      onClick={copy}
      size="icon-xs"
      title={
        state === "copied"
          ? "Copied"
          : state === "failed"
            ? "Copy failed"
            : "Copy"
      }
      variant="ghost"
    >
      {state === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
    </Button>
  );
}
