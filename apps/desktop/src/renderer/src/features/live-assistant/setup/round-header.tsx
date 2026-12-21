import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

export function RoundHeader({
  company,
  title,
  children,
}: {
  company: string | undefined;
  title: string;
  children?: ReactNode;
}) {
  return (
    <header className="flex shrink-0 items-center justify-between gap-2 border-b border-(--border-subtle) px-4 py-3">
      <h1
        data-page-title
        className="flex min-w-0 items-center gap-2 text-(length:--text-title) font-semibold"
      >
        <span
          className="max-w-[44%] truncate text-xs text-primary"
          title={company}
        >
          {company ?? "Unlinked call"}
        </span>
        <ChevronRight aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate" title={title}>
          {title}
        </span>
      </h1>
      {children ?? (
        <span className="rounded-lg bg-(--segment-track) p-0.5">
          <span className="block rounded-md bg-(--surface-panel) px-3 py-1.5 text-xs font-semibold text-primary shadow-sm">
            Prep
          </span>
        </span>
      )}
    </header>
  );
}
