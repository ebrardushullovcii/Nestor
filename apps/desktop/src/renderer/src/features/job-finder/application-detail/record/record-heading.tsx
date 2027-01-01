import { type ReactNode } from "react";

/** A subsection heading inside the record: small, set, never a box. */
export function Subheading(props: {
  children: ReactNode;
  count?: string;
  aside?: ReactNode;
}) {
  return (
    <div className="flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <h4
        className="text-(length:--text-small) font-semibold text-foreground outline-none"
        tabIndex={-1}
      >
        {props.children}
        {/* A real space, so the heading reads "Recorded answers 26". */}
        {props.count ? " " : null}
        {props.count ? (
          <span className="ml-1.5 font-normal tabular-nums text-foreground-muted">
            {props.count}
          </span>
        ) : null}
      </h4>
      {props.aside}
    </div>
  );
}
