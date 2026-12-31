import { formatSentClause, type ActionNeeded } from "./action-needed";

/**
 * The handoff's lead line: plain body text, its label in bold so it is the
 * first thing read. One paragraph that wraps; no banner, no new colour.
 */
export function ActionNeededLine(props: {
  line: ActionNeeded;
  parked?: boolean;
  compact?: boolean;
}) {
  const { line } = props;
  const sentClause = line.sent === null ? null : formatSentClause(line.sent);
  return (
    <p
      className="max-w-prose text-sm break-words text-foreground"
      data-action-needed
    >
      <span className="font-semibold">
        {props.parked ? "Parked" : "Action needed"} — {line.site}:
      </span>{" "}
      {line.action}
      {props.compact || line.done === null ? null : (
        <>
          {" "}
          <span className="font-medium">Done so far:</span> {line.done}
        </>
      )}
      {sentClause === null ? null : (
        <>
          {" "}
          {sentClause.label ? (
            <>
              <span className="font-medium">{sentClause.label}</span>{" "}
              {sentClause.text}
            </>
          ) : (
            sentClause.text
          )}
        </>
      )}
    </p>
  );
}
