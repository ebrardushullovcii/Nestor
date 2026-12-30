import { HintTip } from "@renderer/components/ui/tooltip";
import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, Check } from "lucide-react";
import {
  isEligibilityConflictConfirmKey,
  isStepHandoverPrompt,
  isUploadRepairPrompt,
  PROFILE_ANSWER_TARGETS,
  profileTargetFitsInput,
  reusableAnswerCountry,
  STEP_PRESSED_ANSWER,
  UPLOAD_ATTACHED_ANSWER,
  type NeedsYouAnswerGroup,
  type NeedsYouAnswerScope,
  type NeedsYouTask,
  type NeedsYouTriageItem,
  type ProfileAnswerTarget,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { openPreparedApplication } from "../application-detail/open-application";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { useToast } from "@renderer/components/ui/toast";
import { cn } from "@renderer/lib/cn";
import { describeError } from "./task-pane";
import { plainText } from "../shared/handoff-text";
import { InlineAnswer } from "./inline-answer";
import { PriorDecisions } from "./prior-decisions";
import { QuestionVersions } from "./question-versions";
import { useWorkbenchDraft } from "./use-workbench-draft";
import {
  applicationStepsRoute,
  companiesLine,
  distinctRoleLabels,
  eligibilityScopeLine,
  itemDetailsRoute,
  plural,
  stillNeedsLines,
  waitingBadge,
  type StillNeedsLine,
} from "../shared/triage-format";

/** The waiting roles at the employer of the first (asking) role. */
function askingEmployerRoles(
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
function StillNeeds(props: { lines: readonly StillNeedsLine[] }) {
  if (!props.lines.length) return null;
  const shown = props.lines.slice(0, 3);
  const linkClass =
    "shrink-0 rounded-sm font-medium text-foreground underline underline-offset-4 outline-none focus-ring";
  return (
    <div
      className="grid gap-1.5 rounded-(--radius-field) bg-(--surface-panel-shell) px-3 py-2 text-(length:--text-small)"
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
        <Link className={cn(linkClass, "justify-self-start")} to={BY_APPLICATION_PATH}>
          Finish remaining questions ({plural(props.lines.length, "role", "roles")})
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
function CardExits(props: {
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
      <HintTip content={props.waiting > 1 ? "Skips these jobs without sending applications" : "Skips this job without sending an application"}>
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
function ProfileTargetNote(props: {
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

export function Bucket(props: {
  title: string;
  description: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section aria-label={props.title} className="grid gap-5">
      <header className="grid gap-1">
        <h2 className="text-lg font-medium">
          {props.title}{" "}
          <span className="text-foreground-muted tabular-nums">
            {props.count.toLocaleString()}
          </span>
        </h2>
        <p className="text-(length:--text-small) text-foreground-soft">
          {props.description}
        </p>
      </header>
      <div className="grid gap-5">{props.children}</div>
    </section>
  );
}

export const CARD_CLASS =
  "grid min-w-0 gap-4 rounded-(--radius-panel) border border-(--surface-panel-border) p-5";

export function SelectBox(props: {
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Checkbox
      aria-label={`Select ${props.label}`}
      checked={props.checked}
      className="translate-y-1"
      onCheckedChange={(value) => props.onChange(value === true)}
    />
  );
}

/** Ignore a double click that would otherwise activate a replacement card. */
function holdWhileSettling(settling?: (event: MouseEvent) => boolean) {
  return (event: MouseEvent) => {
    if (!settling || !(event.target as HTMLElement).closest("button")) return;
    if (!settling(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };
}

/** One click on a short choice saves it: there is nothing else to decide. */
export const savesOnClick = (task: Pick<NeedsYouTask, "input" | "options">) =>
  task.input === "boolean" ||
  (task.input === "choice" && task.options.length <= 8);

/** Store the exact role IDs shown, so a newly arriving role cannot silently
 * join a company selection between choosing the scope and saving. */
function useRolePicker(
  roles: NeedsYouAnswerGroup["applications"],
  busy: boolean,
  scope: "role" | "employer" | "selection",
  restored?: number[],
  onPick?: (ids: number[]) => void,
  /** Roles to start on when nothing was chosen yet (the asking employer). */
  suggested?: number[],
) {
  const singleRole = scope === "role";
  const [choice, setChoice] = useState(() =>
    restored?.length
      ? restored.join(",")
      : roles.length === 1
        ? String(roles[0]!.id)
        : suggested?.length
          ? suggested.join(",")
          : "",
  );
  const companies = new Map<string, typeof roles>();
  for (const role of roles) {
    const company = role.company;
    const group = companies.get(company) ?? [];
    group.push(role);
    companies.set(company, group);
  }
  const labels = distinctRoleLabels(
    [...companies].flatMap(([company, group]) =>
      group.map((role) => ({
        id: role.id,
        parts: [company || "Unknown company", role.title, role.location],
      })),
    ),
  );
  const options = [...companies].flatMap(([company, group]) => [
    ...(!singleRole && group.length > 1 && company.trim()
      ? [
          {
            label: `${company} · All ${group.length} waiting roles`,
            ids: group.map((role) => role.id),
          },
        ]
      : []),
    ...group.map((role) => ({
      label: labels.get(role.id) ?? "",
      ids: [role.id],
    })),
  ]);
  // An incoming refresh must never redirect an in-progress answer to the
  // last remaining role if the chosen role disappeared.
  const selected =
    !choice && options.length === 1
      ? options[0]
      : options.find((o) => o.ids.join(",") === choice);
  const picker =
    roles.length > 1 || (roles.length === 1 && !selected) ? (
      <label className="grid min-w-0 gap-1 text-(length:--text-small) text-foreground-soft">
        {singleRole ? "Role" : "Company or role"}
        <select
          className="h-8 min-w-0 max-w-full rounded-(--radius-field) border border-(--field-border) bg-(--field) px-2 text-foreground"
          disabled={busy}
          onChange={(event) => {
            const next = event.target.value;
            setChoice(next);
            onPick?.(options.find((o) => o.ids.join(",") === next)?.ids ?? []);
          }}
          value={selected?.ids.join(",") ?? ""}
        >
          <option value="">Choose who gets this answer</option>
          {options.map(({ label, ids }) => (
            <option key={ids.join(",")} value={ids.join(",")}>
              {label}
            </option>
          ))}
        </select>
      </label>
    ) : (
      <p className="text-(length:--text-small) text-foreground-soft">
        {selected
          ? `${scope === "employer" ? "For" : "Only for"} ${selected.label}`
          : "No role waiting for this answer."}
      </p>
    );
  return { picker, ids: selected?.ids ?? [], clear: () => setChoice("") };
}

export function AnswerCard(props: {
  group: NeedsYouAnswerGroup;
  relatedReview?: ReactNode;
  busy: boolean;
  selected: boolean;
  inputRef: (element: HTMLElement | null) => void;
  onSelect: (on: boolean) => void;
  onSave: (
    answer: string,
    scope: NeedsYouAnswerScope,
    target: ProfileAnswerTarget | null,
    applicationIds: number[],
    draftRevision: number,
  ) => Promise<boolean>;
  onSkip: () => void;
  /** Keep applying without this answer and never ask it again. */
  onDecline?: () => void;
  /** True for a pointer click that arrived while the cards were moving. */
  settling?: (event: MouseEvent) => boolean;
}) {
  const { group } = props;
  const lead = group.lead;
  const draft = useWorkbenchDraft(lead.id, group.draft, group.taskIds);
  const { value } = draft;
  const busy = props.busy || draft.saving;
  const country = reusableAnswerCountry(lead);
  const [scope, setScope] = useState<NeedsYouAnswerScope>(
    group.draft?.workbench
      ? group.draft.remember
        ? "global"
        : "employer"
      : group.draft || lead.askReason?.eligibilityContext
        ? "employer"
        : group.suggestedScope,
  );
  const targets = useMemo(
    () =>
      (Object.keys(PROFILE_ANSWER_TARGETS) as ProfileAnswerTarget[]).filter(
        (target) => profileTargetFitsInput(target, lead.input),
      ),
    [lead.input],
  );
  // The one Profile field this answer can also fill: the field named by
  // the asking model (or chosen on an earlier draft). A field that cannot
  // hold this answer, or a dated eligibility answer, is never suggested.
  const fits = (candidate: ProfileAnswerTarget | null | undefined) =>
    candidate && !lead.askReason?.eligibilityContext && targets.includes(candidate)
      ? candidate
      : null;
  const priorTarget = fits(group.draft?.workbench?.profileTarget);
  const suggestedTarget = priorTarget ?? fits(group.profileTarget);
  const [target, setTarget] = useState<ProfileAnswerTarget | null>(() =>
    group.draft ? priorTarget : suggestedTarget,
  );
  const instant = savesOnClick(lead);
  // An earlier answer the person chose to fill in waits for their own Save,
  // even on a card whose choices otherwise save on click.
  const [prefilled, setPrefilled] = useState(false);
  const roles = useRolePicker(
    group.applications,
    busy,
    "selection",
    group.draft?.workbench?.applicationIds,
    (ids) => draft.change(value, scope === "global", ids, target),
    group.suggestedApplicationIds,
  );
  // No model said this is the person's everywhere: the answer stays with
  // where it was asked, kept in the Profile for later forms to judge.
  const keptWithEmployer =
    !lead.answerScope && !lead.factKey && !lead.profileTarget;
  const disabled = busy || (scope === "employer" && !roles.ids.length);
  // A shared card can offer a true answer that none of the selected
  // forms accepts. Keep that fact available to Apply without presenting
  // the recheck as a completed field (or starting one on a chip click).
  const selectedFields = scope === "employer" && lead.input === "choice"
    ? group.versions?.filter((field) =>
        field.applicationIds.some((id) => roles.ids.includes(id)),
      )
    : undefined;
  const recheckOnly = (answer: string) =>
    !!answer && !!selectedFields?.length &&
    selectedFields.every(({ options }) => options.length && !options.includes(answer));
  const recheck = recheckOnly(value);
  const save = (answer: string) => {
    if (disabled || !answer.trim()) return;
    void draft
      .commit((revision) =>
        props.onSave(answer.trim(), scope, target, roles.ids, revision),
      )
      .then((saved) => {
        if (saved) {
          roles.clear();
        }
      });
  };
  const companyText = companiesLine(group.companies);
  const prompt = plainText(lead.prompt);
  const stillNeeds = stillNeedsLines(
    group.alsoWaiting,
    group.applications,
    scope === "employer" ? roles.ids : undefined,
  );
  return (
    <article
      aria-label={prompt}
      className={CARD_CLASS}
      data-answer-group={group.key}
      data-card-key={group.key}
      onBlur={draft.persist}
      onClickCapture={holdWhileSettling(props.settling)}
      // A one-click choice takes focus on its card, never on a chip: a
      // second Enter must not answer the next question by itself.
      ref={instant ? props.inputRef : undefined}
      tabIndex={instant ? -1 : undefined}
      onKeyDown={(event) => {
        if (
          event.key !== "Enter" ||
          event.shiftKey ||
          event.nativeEvent.isComposing ||
          instant
        )
          return;
        const target = event.target as HTMLElement;
        // Only the answer itself saves on Enter; the Profile field picker
        // and the scope pills keep their own keys.
        if (!target.closest("[data-inline-answer]")) return;
        if (!["INPUT", "SELECT"].includes(target.tagName)) return;
        if (target.getAttribute("role") === "checkbox") return;
        event.preventDefault();
        save(value);
      }}
    >
      <div className="flex min-w-0 items-start gap-3">
        <SelectBox
          checked={props.selected}
          label={prompt}
          onChange={props.onSelect}
        />
        <div className="grid min-w-0 flex-1 gap-2">
          <h3 className="break-words font-medium [overflow-wrap:anywhere]">
            {prompt}
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-(length:--text-small) text-foreground-soft">
            <span
              className="rounded-full bg-accent-tint px-2.5 py-0.5 font-medium text-foreground"
              data-unlocks
              title={
                scope !== "employer" && group.unlocks > 0 && group.waiting > group.unlocks
                  ? `${plural(group.waiting, "application waits", "applications wait")} on this answer. ${group.unlocks.toLocaleString()} can continue right away.`
                  : undefined
              }
            >
              {scope === "employer"
                ? `${group.waiting} waiting`
                : group.linkedRechecks
                  ? `${group.unlocks} can continue · ${plural(group.linkedRechecks, "needs a recheck", "need a recheck")}`
                  : waitingBadge(group.waiting, group.unlocks, stillNeeds)}
              {companyText ? ` · ${companyText}` : ""}
            </span>
            {group.closed ? <span>Posting closed</span> : null}
            {group.rechecking ? (
              <span data-rechecking>
                Rechecking with your saved answers before asking you
              </span>
            ) : null}
          </div>
          {group.linkedRechecks ? (
            <p className="text-(length:--text-small) text-foreground-soft">
              Some forms ask for this fact differently. Nestor checks how your
              answer fits each of those fields before filling it in.
            </p>
          ) : null}
          {!value.trim() && props.relatedReview}
          <PriorDecisions
            decisions={group.priorDecisions}
            disabled={busy}
            onUse={(answer) => {
              setPrefilled(true);
              draft.change(answer, scope === "global", roles.ids, target);
            }}
            question={lead}
          />
          <QuestionVersions
            item={group}
            task={lead}
            recipients={scope === "employer" ? roles.ids : undefined}
            answer={value}
          />
          <StillNeeds lines={stillNeeds} />
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-64" data-inline-answer>
          <InlineAnswer
            disabled={disabled}
            onChange={(next) => {
              if (instant && !recheckOnly(next)) save(next);
              else draft.change(next, scope === "global", roles.ids, target);
            }}
            question={lead}
            ref={instant ? undefined : props.inputRef}
            value={value}
          />
        </div>
        {instant && !recheck && !prefilled ? null : (
          <Button
            aria-label={recheck ? "Save for recheck" : "Save answer"}
            disabled={disabled || !value.trim()}
            onClick={() => save(value)}
            size="sm"
            variant="primary"
          >
            <Check /> {recheck ? "Save for recheck" : "Save answer"}
          </Button>
        )}
        {recheck && (
          <p className="basis-full text-(length:--text-small) text-foreground-soft" role="status">
            This choice is missing from the selected forms. Nestor can keep your
            answer and check again. The question will stay open.
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-(length:--text-small)">
        <div
          aria-label="Where this answer is used"
          className="inline-flex rounded-full border border-(--surface-panel-border) p-0.5"
          role="group"
        >
          {(
            [
              [
                "global",
                country === null
                  ? "Waiting applications only"
                  : country
                    ? `Every site · ${country}`
                    : "All sites",
              ],
              ["employer", "Company or role only"],
            ] as const
          ).map(([option, label]) => (
            <HintTip content={
              option === "employer"
                ? "Use this answer only for the company or roles you choose."
                : country === null
                  ? "Use this answer for the applications waiting now."
                  : country
                    ? `Reuse this answer for matching questions on any site in ${country}.`
                    : "Reuse this answer for matching questions across job sites."
            } key={option}>
              <button
                aria-pressed={scope === option}
                className={cn(
                  "rounded-full px-2.5 py-0.5 text-foreground-soft outline-none focus-ring",
                  scope === option &&
                    "bg-accent-tint font-medium text-foreground",
                )}
                disabled={busy}
                onClick={() => {
                  setScope(option);
                  draft.change(value, option === "global", roles.ids, target);
                }}
                type="button"
              >
                {label}
              </button>
            </HintTip>
          ))}
        </div>
        <CardExits
          disabled={busy}
          onDecline={props.onDecline}
          onSkip={props.onSkip}
          waiting={group.waiting}
        />
      </div>
      {scope === "global" && suggestedTarget ? (
        <ProfileTargetNote
          disabled={busy}
          onChange={(next) => {
            setTarget(next);
            draft.change(value, true, roles.ids, next);
          }}
          suggested={suggestedTarget}
          target={target}
        />
      ) : null}
      {scope === "employer" ? roles.picker : null}
      {scope === "employer" && keptWithEmployer && roles.ids.length ? (
        <p
          className="text-(length:--text-small) text-foreground-soft"
          data-kept-with-employer
        >
          Also kept in your Profile as asked by{" "}
          {group.applications.find((role) => roles.ids.includes(role.id))
            ?.company || "this employer"}
          . Other applications use it only where it is equally true.
        </p>
      ) : null}
      {draft.status}
    </article>
  );
}

/** An employer-specific answer, a step to press, or a file to attach. */
export function WriteCard(props: {
  item: NeedsYouTriageItem;
  relatedReview?: ReactNode;
  busy: boolean;
  selected: boolean;
  onSelect: (on: boolean) => void;
  onAnswer: (
    answer: string,
    applicationIds: number[],
    draftRevision?: number,
  ) => Promise<boolean>;
  onSkip: () => void;
  /** Keep applying without this answer and never ask it again. */
  onDecline?: () => void;
  /** Takes the card for a one-click answer, else its answer field. */
  inputRef?: (element: HTMLElement | null) => void;
  /** True for a pointer click that arrived while the cards were moving. */
  settling?: (event: MouseEvent) => boolean;
}) {
  const { task } = props.item;
  const confirmation = isEligibilityConflictConfirmKey(task.key);
  const conflict = confirmation ? task.askReason?.eligibilityConflict : undefined;
  const onlyRole = confirmation && props.item.applications.length === 1
    ? props.item.applications[0]
    : undefined;
  const navigate = useNavigate();
  const { showToast } = useToast();
  const draft = useWorkbenchDraft(task.id, props.item.draft);
  const { value } = draft;
  const pagePress = isStepHandoverPrompt(task.prompt);
  const upload = task.input === "file";
  const onPage = pagePress || upload;
  const instant = !onPage && savesOnClick(task);
  // As on an answer card: a filled-in earlier answer waits for Save.
  const [prefilled, setPrefilled] = useState(false);
  const [working, setWorking] = useState<"open" | "file" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileName =
    upload && value
      ? value.replace(/^Use /u, "").replace(/ \(saved file .*\)\.$/u, "")
      : null;
  const roles = useRolePicker(
    props.item.applications,
    props.busy || !!working || draft.saving || !!fileName,
    onPage ? "role" : task.answerScope === "employer" ? "employer" : "selection",
    props.item.draft?.workbench?.applicationIds,
    (ids) => draft.change(value, false, ids, null),
    // As on an Answer once card: start on the waiting roles at the employer
    // whose form asked. Other employers are chosen by the person.
    onPage ? undefined : askingEmployerRoles(props.item.applications),
  );
  const disabled = props.busy || !!working || draft.saving || !roles.ids.length;
  const applicationId = roles.ids[0];
  const save = (answer: string) => {
    if (disabled || !answer.trim()) return;
    void draft
      .commit((revision) => props.onAnswer(answer.trim(), roles.ids, revision))
      .then((saved) => {
        if (saved) {
          roles.clear();
        }
      });
  };
  const onSite = async (action: "open" | "file") => {
    if (!applicationId || disabled) return;
    setWorking(action);
    setError(null);
    try {
      if (action === "open") {
        if (!(await openPreparedApplication(applicationId, showToast)))
          throw new Error(
            "This page could not be opened. Try again or open Details.",
          );
        return;
      }
      const details = await window.nestor.needsYou.run("get_need", {
        id: task.id,
      });
      const application = details?.applications.find(
        (row) => row.id === applicationId,
      );
      if (!application)
        throw new Error("This role is no longer waiting for this file.");
      const result = await window.nestor.jobFinder.importCandidateAsset({
        kind: task.askReason?.selectedDocument?.kind ?? "other",
        consentScope: "job_application_attachment",
        forJob: {
          jobId: String(application.jobId),
          title: application.title,
          company: application.company,
        },
      });
      if (result.status !== "imported") return;
      const name = result.asset.originalName;
      const answer = `Use ${name} (saved file ${result.asset.id}).`;
      draft.change(answer, false, [applicationId], null);
      if (
        await draft.commit((revision) =>
          props.onAnswer(answer, [applicationId], revision),
        )
      ) {
        roles.clear();
      }
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      setWorking(null);
    }
  };
  const prompt = plainText(task.prompt);
  const stillNeeds = stillNeedsLines(
    props.item.alsoWaiting,
    props.item.applications,
    roles.ids.length ? roles.ids : undefined,
  );
  return (
    <article
      aria-label={prompt}
      className={CARD_CLASS}
      data-card-key={`write:${task.id}`}
      data-write-item={task.id}
      onBlur={draft.persist}
      onClickCapture={holdWhileSettling(props.settling)}
      // As on an answer card, a one-click choice takes focus on its card,
      // never on a chip: a second Enter must not answer the next question.
      ref={instant ? props.inputRef : undefined}
      tabIndex={instant ? -1 : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing || instant)
          return;
        const target = event.target as HTMLElement;
        const box = target.tagName === "TEXTAREA";
        if (box ? !(event.metaKey || event.ctrlKey) : event.shiftKey) return;
        if (!["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) return;
        if (!target.closest("[data-inline-answer]")) return;
        event.preventDefault();
        save(value);
      }}
    >
      <div className="flex min-w-0 items-start gap-3">
        <SelectBox
          checked={props.selected}
          label={prompt}
          onChange={props.onSelect}
        />
        <div className="grid min-w-0 flex-1 gap-1">
          <h3 className="whitespace-pre-wrap break-words font-medium [overflow-wrap:anywhere]">
            {onlyRole ? [onlyRole.company, onlyRole.title].filter(Boolean).join(" · ") : prompt}
          </h3>
          {onlyRole && conflict ? (
            <div className="grid gap-1 break-words [overflow-wrap:anywhere]">
              <p>{plainText(conflict.requirement)}</p>
              {conflict.applicantFact ? (
                <p className="text-foreground-soft">Your profile · {plainText(conflict.applicantFact)}</p>
              ) : null}
            </div>
          ) : onlyRole ? (
            <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{prompt}</p>
          ) : null}
          {confirmation ? (
            <p className="text-(length:--text-small) text-foreground-soft">
              {eligibilityScopeLine(task)}
            </p>
          ) : null}
          {props.item.applications.length > 1 && props.item.companies.length ? (
            <p className="text-(length:--text-small) text-foreground-soft">
              {companiesLine(props.item.companies)}
              {props.item.closed ? " · Posting closed" : ""}
            </p>
          ) : null}
          {props.item.rechecking ? (
            <p
              className="text-(length:--text-small) text-foreground-soft"
              data-rechecking
            >
              Rechecking with your saved answers before asking you
            </p>
          ) : null}
          {!value.trim() && props.relatedReview}
          {!confirmation && !onPage ? (
            <PriorDecisions
              decisions={props.item.priorDecisions}
              disabled={props.busy || !!working || draft.saving}
              onUse={(answer) => {
                setPrefilled(true);
                draft.change(answer, false, roles.ids, null);
              }}
              question={task}
            />
          ) : null}
          <QuestionVersions
            item={props.item}
            task={task}
            recipients={roles.ids.length ? roles.ids : undefined}
            answer={value}
          />
          <StillNeeds lines={stillNeeds} />
        </div>
      </div>
      {onlyRole && roles.ids.length === 1 ? null : roles.picker}
      {!confirmation &&
      !onPage &&
      task.kind === "question" &&
      !task.answerScope &&
      !task.factKey &&
      !task.profileTarget &&
      roles.ids.length ? (
        <p
          className="text-(length:--text-small) text-foreground-soft"
          data-kept-with-employer
        >
          Also kept in your Profile as asked by{" "}
          {props.item.applications.find((role) => roles.ids.includes(role.id))
            ?.company || "this employer"}
          . Other applications use it only where it is equally true.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {onPage ? (
        <div className="flex flex-wrap items-center gap-2">
          {upload ? (
            <Button disabled={disabled} onClick={() => void onSite("file")}>
              {working === "file" ? "Choosing…" : "Choose a file"}
            </Button>
          ) : null}
          {fileName && !working ? (
            <>
              <Button
                disabled={disabled}
                onClick={() => save(value)}
                variant="outline"
              >
                Retry with {fileName}
              </Button>
              <Button
                variant="ghost"
                disabled={props.busy || draft.saving}
                onClick={() => draft.change("", false, [], null)}
              >
                Clear selection
              </Button>
            </>
          ) : null}
          <Button
            disabled={disabled}
            onClick={() => void onSite("open")}
            variant={upload ? "outline" : "primary"}
          >
            {working === "open" ? "Opening…" : "Open page"}
          </Button>
          {pagePress ? (
            <Button
              disabled={disabled}
              onClick={() => save(STEP_PRESSED_ANSWER)}
              variant="outline"
            >
              I pressed it, continue
            </Button>
          ) : isUploadRepairPrompt(task.prompt) ? (
            <Button
              disabled={disabled}
              onClick={() => save(UPLOAD_ATTACHED_ANSWER)}
              variant="outline"
            >
              It's attached
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 basis-64" data-inline-answer>
            <InlineAnswer
              disabled={disabled}
              long
              onChange={(next) => {
                if (instant) save(next);
                else draft.change(next, false, roles.ids, null);
              }}
              question={task}
              ref={instant ? undefined : props.inputRef}
              value={value}
            />
          </div>
          {instant && !prefilled ? null : (
            <Button
              disabled={disabled || !value.trim()}
              onClick={() => save(value)}
            >
              Save
            </Button>
          )}
        </div>
      )}
      {draft.status}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={() =>
            void navigate(
              itemDetailsRoute(task.id, onPage ? applicationId : undefined),
            )
          }
          size="sm"
          variant="ghost"
        >
          Details
          <ArrowRight />
        </Button>
        {!confirmation ? (
          <CardExits
            disabled={props.busy || !!working || draft.saving}
            onDecline={
              !onPage && task.kind === "question" ? props.onDecline : undefined
            }
            onSkip={props.onSkip}
            waiting={props.item.waiting}
          />
        ) : null}
      </div>
    </article>
  );
}
