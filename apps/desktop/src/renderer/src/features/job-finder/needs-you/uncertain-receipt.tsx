import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  formatUncertainCheckedCue,
  latestReceiptCheckAt,
} from "./uncertain-send-helpers";

export function UncertainCheckedCue({ id }: { id: number }) {
  const cue = useRef<HTMLSpanElement>(null);
  const [observedAt, setObservedAt] = useState<string>();
  useEffect(() => {
    const node = cue.current;
    const read = window.nestor.jobFinder?.getApplicationDetails;
    if (!node || !read) return;
    // The list projects the note but omits the evidence date. Read the
    // full record only for visible checked rows, never the entire queue.
    let current = true;
    const load = () => {
      void read({ id })
        .then((details) => {
          if (current) setObservedAt(latestReceiptCheckAt(details));
        })
        .catch(() => {
          // A missing record leaves the undated cue intact.
        });
    };
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver((entries, self) => {
            if (!entries.some((entry) => entry.isIntersecting)) return;
            self.disconnect();
            load();
          });
    if (observer) observer.observe(node);
    else load();
    return () => {
      current = false;
      observer?.disconnect();
    };
  }, [id]);
  return <span ref={cue}>{formatUncertainCheckedCue(observedAt)}</span>;
}

export function ReceiptNote({
  note,
  basis,
}: {
  note: string;
  basis: string | null;
}) {
  const text = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const element = text.current;
    if (!element || expanded) return;
    const measure = () => {
      if (element.clientWidth > 0)
        setClipped(element.scrollHeight > element.clientHeight);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [note, expanded, basis]);
  return (
    <div className="flex min-w-0 items-end gap-2 text-(length:--text-small) leading-5 text-foreground-soft">
      <HintTip content={basis}>
        <span
          className={cn(
            "min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]",
            !expanded && "line-clamp-2",
          )}
          ref={text}
        >
          {note}
        </span>
      </HintTip>
      {clipped ? (
        <Button
          aria-expanded={expanded}
          className="px-1"
          onClick={() => setExpanded(!expanded)}
          size="xs"
          variant="link"
        >
          {expanded ? "Less" : "More"}
        </Button>
      ) : null}
    </div>
  );
}
