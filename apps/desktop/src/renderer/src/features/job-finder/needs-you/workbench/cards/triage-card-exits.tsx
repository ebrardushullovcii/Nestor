import type {
  NeedsYouAnswerGroup,
  ProfileAnswerTarget,
} from "@nestor/contracts";
import { PROFILE_ANSWER_TARGETS } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import { Link } from "react-router-dom";
import type { StillNeedsLine } from "../../../shared/triage-format";
import { applicationStepsRoute, plural } from "../../../shared/triage-format";

/** The waiting roles at the employer of the first (asking) role. */
export function askingEmployerRoles(
  roles: NeedsYouAnswerGroup["applications"],
): number[] | undefined {
  const company = roles[0]?.company.trim();
  if (!company) return undefined;
  return roles
    .filter((role) => role.company === roles[0]!.company)
    .map((role) => role.id);
}

/** Where the person finishes every question one role still waits on. */
const BY_APPLICATION_PATH = "/job-finder/actions?view=application";

/**
 * What else the chosen waiting roles need after this answer, each with a
 * one-click way to finish that role in one place, so a card that continues
 * nothing by itself never leaves the person wondering why.
 */
export function StillNeeds(props: { lines: readonly StillNeedsLine[] }) {
  if (!props.lines.length) return null;
  const shown = props.lines.slice(0, 3);
  const linkClass =
    "shrink-0 rounded-sm font-medium text-foreground underline underline-offset-4 outline-none focus-ring";
  return (
    <div
      className="grid gap-1.5 rounded-(--radius-field) bg-(--surface-well) px-3 py-2 text-(length:--text-small)"
      data-still-needs
    >
      <ul className="grid gap-1 text-foreground-soft">
        {shown.map((line) => (
          <li
            className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4"
            key={line.applicationId}
          >
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">
              {line.text}
            </span>
            <Link
              aria-label={`Finish every step for ${line.who}`}
              className={linkClass}
              data-finish-role={line.applicationId}
              to={applicationStepsRoute(line.applicationId)}
            >
              Finish this role
            </Link>
          </li>
        ))}
      </ul>
      {props.lines.length > shown.length ? (
        <Link
          className={cn(linkClass, "justify-self-start")}
          to={BY_APPLICATION_PATH}
        >
          Finish remaining questions (
          {plural(props.lines.length, "role", "roles")})
        </Link>
      ) : null}
    </div>
  );
}

/**
 * The two ways to not answer, side by side and labelled by what they do:
 * keep applying without this answer (and never ask it again), or stop the
 * waiting jobs. Both are one click with Undo in the notification.
 */
export function CardExits(props: {
  waiting: number;
  disabled: boolean;
  onSkip: () => void;
  onDecline?: (() => void) | undefined;
}) {
  return (
    <div
      aria-label="Not answering"
      className="ml-auto flex flex-wrap items-center justify-end gap-1"
      role="group"
    >
      {props.onDecline ? (
        <HintTip content="Keep applying without this answer. Nestor won’t ask again. You can change this in Profile.">
          <Button
            data-decline
            disabled={props.disabled}
            onClick={props.onDecline}
            size="sm"
            variant="ghost"
          >
            Don’t ask again
          </Button>
        </HintTip>
      ) : null}
      <HintTip
        content={
          props.waiting > 1
            ? "Skips these jobs without sending applications"
            : "Skips this job without sending an application"
        }
      >
        <Button
          disabled={props.disabled}
          onClick={props.onSkip}
          size="sm"
          variant="ghost"
        >
          {props.waiting > 1
            ? `Skip ${props.waiting.toLocaleString()} jobs`
            : "Skip job"}
        </Button>
      </HintTip>
    </div>
  );
}

/**
 * The Profile field a shared answer also fills, as one quiet line with a
 * one-click opt-out. Never a picker of Profile fields: the asking model
 * already named the field, or the answer stays in saved answers.
 */
export function ProfileTargetNote(props: {
  suggested: ProfileAnswerTarget;
  target: ProfileAnswerTarget | null;
  disabled: boolean;
  onChange: (target: ProfileAnswerTarget | null) => void;
}) {
  const label = PROFILE_ANSWER_TARGETS[props.suggested].label;
  return (
    <p
      className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-(length:--text-small) text-foreground-soft"
      data-profile-target={props.target ?? "off"}
    >
      <span>
        {props.target
          ? `Also updates ${label} in Profile.`
          : `${label} in Profile stays as it is.`}
      </span>
      <button
        className="rounded-sm underline underline-offset-4 outline-none focus-ring disabled:opacity-50"
        disabled={props.disabled}
        onClick={() => props.onChange(props.target ? null : props.suggested)}
        type="button"
      >
        {props.target ? "Don’t update Profile" : `Update ${label} too`}
      </button>
    </p>
  );
}
