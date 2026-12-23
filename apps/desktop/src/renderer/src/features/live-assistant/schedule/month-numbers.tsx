import type { LiveOverview } from "@nestor/contracts";

function duration(minutes: number) {
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h` + (rest ? ` ${rest} min` : "");
}

/** Only true, non-zero numbers; a new person sees none. */
export function MonthNumbers(props: {
  /** As many as the calendar marks. */
  interviews: number;
  month: LiveOverview["month"];
}) {
  const { interviews } = props;
  const { minutes, answers } = props.month;
  const figures = [
    interviews && {
      value: String(interviews),
      label: interviews === 1 ? "interview" : "interviews",
    },
    minutes && { value: duration(minutes), label: "in calls" },
    answers && {
      value: answers.toLocaleString(),
      label: answers === 1 ? "question answered" : "questions answered",
    },
  ].filter((item) => !!item);
  if (!figures.length) return null;
  return (
    <div
      role="group"
      aria-label="This month"
      className="flex flex-wrap items-baseline gap-x-6 gap-y-1 text-(length:--text-small) text-foreground-soft"
    >
      <span className="font-semibold text-foreground">This month</span>
      {figures.map(({ value, label }) => (
        <span key={label}>
          <strong className="mr-1 text-(length:--text-title) font-semibold tabular-nums text-(--text-headline)">
            {value}
          </strong>
          {label}
        </span>
      ))}
    </div>
  );
}
