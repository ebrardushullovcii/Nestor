import type { ReactNode } from "react";

/** The round's title, with the company small above it, and what to press. */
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
    <header className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-(--border-subtle) px-4 py-2">
      {/* Job Finder's page title: the round in the title face at page-title
          size; the company above it is a small label in the system face. */}
      <h1
        data-page-title
        className="grid min-w-0 text-(length:--text-page-title-compact) font-semibold tracking-(--tracking-page-title-compact)"
      >
        {company ? (
          <span
            className="line-clamp-2 [overflow-wrap:anywhere] font-sans text-(length:--text-small) leading-5 font-medium tracking-normal text-primary"
            title={company}
          >
            {company}
          </span>
        ) : null}
        <span className="min-w-0 [overflow-wrap:anywhere]" title={title}>
          {title}
        </span>
      </h1>
      {children}
    </header>
  );
}
