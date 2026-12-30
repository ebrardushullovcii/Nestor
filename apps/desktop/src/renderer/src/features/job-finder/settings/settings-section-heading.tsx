import type { ReactNode } from "react";

/** A settings section's title, one line on what it holds, and its status. */
export function SettingsSectionHeading(props: {
  title: string;
  id?: string | undefined;
  description: ReactNode;
  /** Right of the title: a status badge, or a save to retry. */
  children?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
      <div className="grid min-w-0 max-w-[70ch] flex-1 gap-1">
        <h3
          className="min-w-0 text-(length:--text-item) font-semibold text-(--text-headline)"
          id={props.id}
        >
          {props.title}
        </h3>
        <p className="text-(length:--text-description) leading-5 text-foreground-soft">
          {props.description}
        </p>
      </div>
      {props.children}
    </div>
  );
}
