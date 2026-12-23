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
      {/* Job Finder's page title: the round in the title face at page-title
          size; the company before it is a small label in the system face. */}
      <h1
        data-page-title
        className="flex min-w-0 items-center gap-2 text-(length:--text-page-title-compact) font-semibold tracking-(--tracking-page-title-compact)"
      >
        {company ? (
          <>
            <span
              className="max-w-[44%] shrink-0 [overflow-wrap:anywhere] font-sans text-(length:--text-small) leading-5 font-medium tracking-normal text-primary"
              title={company}
            >
              {company}
            </span>
            <ChevronRight
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
          </>
        ) : null}
        <span className="min-w-0 [overflow-wrap:anywhere]" title={title}>
          {title}
        </span>
      </h1>
      {children}
    </header>
  );
}
