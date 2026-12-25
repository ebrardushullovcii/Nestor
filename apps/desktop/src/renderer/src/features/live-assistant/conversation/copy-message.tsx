import { HintTip } from "@renderer/components/ui/tooltip";
import { Check, Copy, AlertCircle } from "lucide-react";
import { useState, useEffect } from "react";
import { cva } from "class-variance-authority";

/** `reveal` hides the button until its message is hovered or it has focus. */
const copyMessageVariants = cva(
  "relative inline-flex min-h-6 min-w-6 w-fit shrink-0 items-center justify-center gap-1 rounded px-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-ring",
  {
    variants: {
      reveal: {
        true: "opacity-0 group-hover/message:opacity-100 focus-visible:opacity-100 data-[copied]:opacity-100",
        false: "",
      },
    },
    defaultVariants: { reveal: false },
  },
);

export function CopyMessage({
  text,
  kind,
  reveal,
}: {
  text: string;
  kind: "question" | "reply" | "code";
  reveal?: boolean;
}) {
  const [result, set] = useState("");
  useEffect(() => {
    if (result) {
      const id = setTimeout(() => set(""), 1800);
      return () => clearTimeout(id);
    }
  }, [result]);
  const label = "Copy " + kind;
  const Icon = !result ? Copy : result === "Copied" ? Check : AlertCircle;
  return (
    <HintTip content={result || label}>
      <button
        type="button"
        aria-label={label}
        data-copied={result ? "" : undefined}
        className={copyMessageVariants({ reveal })}
        onClick={() =>
          void (async () => {
            try {
              await navigator.clipboard.writeText(text);
              set("Copied");
            } catch {
              set("Copy failed");
            }
          })()
        }
      >
        <Icon className="size-3.5" />
        {/* The tick says it: a word would push the buttons beside it away. */}
        <span
          role="status"
          className={result === "Copied" ? "sr-only" : undefined}
        >
          {result}
        </span>
      </button>
    </HintTip>
  );
}
