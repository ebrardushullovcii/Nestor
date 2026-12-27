import { cn } from "@renderer/lib/utils";

/** A row of a list in a card, as in Job Finder’s Schedule. The first and last follow its corners, and so does their focus line. */
export const LIST_ROW =
  "min-h-14 gap-x-3 border-(--surface-panel-border)/60 px-3.5 py-2.5 first:rounded-t-[calc(var(--radius-panel)-1px)] last:rounded-b-[calc(var(--radius-panel)-1px)]";

/**
 * The company and what follows it, in two lines. A name longer than a line ends
 * there with "…", so the second one is left for the job. The row's tip has it all.
 */
export function CallTitle(props: {
  company: string | undefined;
  title: string;
  /** The company stands out, where the rest is quiet. */
  strong?: boolean;
}) {
  const { company, title } = props;
  if (!company) return title;
  const Name = props.strong ? "strong" : "span";
  return (
    <>
      <span className="inline-flex max-w-full align-bottom">
        <Name className={cn("truncate", props.strong && "font-semibold")}>
          {company}
        </Name>
        <span className="shrink-0 whitespace-pre"> ·</span>
      </span>{" "}
      {title}
    </>
  );
}
