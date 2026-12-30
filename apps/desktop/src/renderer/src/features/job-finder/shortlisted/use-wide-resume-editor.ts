import type { JobDetail } from "@nestor/contracts";
import { useEffect, useRef, useState } from "react";

export function useWideResumeEditor({ job }: { job: JobDetail | null }) {
  const detailRef = useRef<HTMLElement>(null);
  // Only mount `<ResumeEditor>` while in `edit` mode or on wide screens
  // (`>= 88rem` pane width) where Edit sits beside the preview, avoiding
  // tearing down and building hundreds of hidden editor nodes on every click.
  const [wideEditor, setWideEditor] = useState(false);
  const hasJob = job !== null;
  useEffect(() => {
    const node = detailRef.current;
    if (!node || typeof ResizeObserver === "undefined") return undefined;
    const check = (width: number) => {
      const rootPx =
        parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const next = width >= 88 * rootPx;
      setWideEditor((current) => (current === next ? current : next));
    };
    check(node.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) check(entry.contentRect.width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasJob]);

  return { detailRef, wideEditor };
}
