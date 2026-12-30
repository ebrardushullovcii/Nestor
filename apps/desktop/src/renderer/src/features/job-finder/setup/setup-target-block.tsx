/** One block of the Job targets step: a bordered group with its own heading. */
export const SETUP_BLOCK_CLASS =
  "grid gap-4 rounded-(--radius-field) border border-(--surface-panel-border) bg-background/45 p-4";

export function SetupBlockHeading(props: {
  id: string;
  title: string;
  help: string;
}) {
  return (
    <div className="grid gap-1">
      <h3 className="text-sm font-semibold text-foreground" id={props.id}>
        {props.title}
      </h3>
      <p className="max-w-2xl text-sm leading-6 text-foreground-soft">
        {props.help}
      </p>
    </div>
  );
}
