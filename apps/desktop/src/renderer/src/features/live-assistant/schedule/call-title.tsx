import { cn } from "@renderer/lib/cn";

export { SCHEDULE_ROW_CLASS as LIST_ROW } from "@renderer/components/schedule-row";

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
