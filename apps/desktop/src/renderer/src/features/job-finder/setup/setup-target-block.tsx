/** Separate consecutive groups in the Job targets card with one divider. */
export const SETUP_BLOCK_CLASS =
  "grid gap-4 border-t border-(--surface-panel-border) pt-4";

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
