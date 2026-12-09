import { useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Check } from "lucide-react";
import {
  isStepHandoverPrompt,
  isUploadRepairPrompt,
  PROFILE_ANSWER_TARGETS,
  profileTargetFitsInput,
  STEP_PRESSED_ANSWER,
  UPLOAD_ATTACHED_ANSWER,
  type NeedsYouAnswerGroup,
  type NeedsYouAnswerScope,
  type NeedsYouTask,
  type NeedsYouTriageItem,
  type ProfileAnswerTarget,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { useToast } from "@renderer/components/ui/toast";
import { cn } from "@renderer/lib/cn";
import { describeError } from "./task-pane";
import { InlineAnswer } from "./inline-answer";
import { companiesLine, itemDetailsRoute, plural } from "./triage-format";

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
          <span className="text-foreground-muted">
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
      className="mt-1"
      onCheckedChange={(value) => props.onChange(value === true)}
    />
  );
}

/** One click on a short choice saves it: there is nothing else to decide. */
export const savesOnClick = (task: Pick<NeedsYouTask, "input" | "options">) =>
  task.input === "boolean" ||
  (task.input === "choice" && task.options.length <= 8);

export function AnswerCard(props: {
  group: NeedsYouAnswerGroup;
  busy: boolean;
  selected: boolean;
  inputRef: (element: HTMLElement | null) => void;
  onSelect: (on: boolean) => void;
  onSave: (
    answer: string,
    scope: NeedsYouAnswerScope,
    target: ProfileAnswerTarget | null,
  ) => Promise<boolean>;
  onSkip: () => void;
}) {
  const { group, busy } = props;
  const lead = group.lead;
  const [value, setValue] = useState("");
  const [scope, setScope] = useState<NeedsYouAnswerScope>(group.suggestedScope);
  const targets = useMemo(
    () =>
      (Object.keys(PROFILE_ANSWER_TARGETS) as ProfileAnswerTarget[]).filter(
        (target) => profileTargetFitsInput(target, lead.input),
      ),
    [lead.input],
  );
  const [target, setTarget] = useState<ProfileAnswerTarget | null>(() =>
    // A field that cannot hold this answer is never preselected.
    group.profileTarget && targets.includes(group.profileTarget)
      ? group.profileTarget
      : null,
  );
  const instant = savesOnClick(lead);
  const save = (answer: string) => {
    if (busy || !answer.trim()) return;
    void props.onSave(answer.trim(), scope, target);
  };
  const companyText = companiesLine(group.companies);
  return (
    <article
      aria-label={lead.prompt}
      className={CARD_CLASS}
      data-answer-group={group.key}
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
          label={lead.prompt}
          onChange={props.onSelect}
        />
        <div className="grid min-w-0 flex-1 gap-2">
          <h3 className="break-words font-medium [overflow-wrap:anywhere]">
            {lead.prompt}
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-(length:--text-small) text-foreground-soft">
            <span
              className="rounded-full bg-accent-tint px-2.5 py-0.5 font-medium text-foreground"
              data-unlocks
              title={
                group.waiting > group.unlocks
                  ? `${plural(group.waiting, "application waits", "applications wait")} on it; ${group.unlocks.toLocaleString()} need nothing else.`
                  : undefined
              }
            >
              {group.waiting
                ? `Unlocks ${group.unlocks.toLocaleString()}`
                : "No application waiting now"}
              {companyText ? ` · ${companyText}` : ""}
            </span>
            {group.taskIds.length > 1 ? (
              <span>Asked {group.taskIds.length.toLocaleString()} times</span>
            ) : null}
            {group.closed ? <span>Posting closed</span> : null}
          </div>
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-64" data-inline-answer>
          <InlineAnswer
            disabled={busy}
            onChange={(next) => {
              setValue(next);
              if (instant) save(next);
            }}
            question={lead}
            ref={instant ? undefined : props.inputRef}
            value={value}
          />
        </div>
        {instant ? null : (
          <Button
            aria-label="Save answer"
            disabled={busy || !value.trim()}
            onClick={() => save(value)}
            size="icon"
            variant="outline"
          >
            <Check />
          </Button>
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
              ["global", "Profile & all sites"],
              ["employer", "This company only"],
            ] as const
          ).map(([option, label]) => (
            <button
              aria-pressed={scope === option}
              className={cn(
                "rounded-full px-2.5 py-0.5 text-foreground-soft outline-none focus-ring",
                scope === option &&
                  "bg-accent-tint font-medium text-foreground",
              )}
              disabled={busy}
              key={option}
              onClick={() => setScope(option)}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>
        {scope === "global" && targets.length ? (
          <label className="inline-flex items-center gap-1.5 text-foreground-soft">
            Profile field
            <select
              className="h-7 rounded-(--radius-field) border border-(--field-border) bg-(--field) px-2"
              disabled={busy}
              onChange={(event) =>
                setTarget(
                  (event.target.value || null) as ProfileAnswerTarget | null,
                )
              }
              value={target ?? ""}
            >
              <option value="">Saved answers only</option>
              {targets.map((option) => (
                <option key={option} value={option}>
                  {PROFILE_ANSWER_TARGETS[option].label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <Button
          className="ml-auto"
          disabled={busy}
          onClick={props.onSkip}
          size="sm"
          variant="ghost"
        >
          Skip
        </Button>
      </div>
    </article>
  );
}

/** An employer-specific answer, a step to press, or a file to attach. */
export function WriteCard(props: {
  item: NeedsYouTriageItem;
  busy: boolean;
  selected: boolean;
  onSelect: (on: boolean) => void;
  onAnswer: (answer: string) => Promise<boolean>;
  onSkip: () => void;
}) {
  const { task } = props.item;
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [value, setValue] = useState("");
  const pagePress = isStepHandoverPrompt(task.prompt);
  const upload = task.input === "file";
  const onPage = pagePress || upload;
  const instant = !onPage && savesOnClick(task);
  const save = (answer: string) => {
    if (props.busy || !answer.trim()) return;
    void props.onAnswer(answer.trim());
  };
  const openPage = async () => {
    try {
      if (!(await window.nestor.needsYou.run("open_need", { id: task.id })))
        throw new Error("This page could not be opened. Open Details.");
    } catch (reason) {
      showToast({ title: describeError(reason), tone: "warning" });
    }
  };
  return (
    <article
      aria-label={task.prompt}
      className={CARD_CLASS}
      data-write-item={task.id}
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
          label={task.prompt}
          onChange={props.onSelect}
        />
        <div className="grid min-w-0 flex-1 gap-1">
          <h3 className="whitespace-pre-wrap break-words font-medium [overflow-wrap:anywhere]">
            {task.prompt}
          </h3>
          {props.item.companies.length ? (
            <p className="text-(length:--text-small) text-foreground-soft">
              {companiesLine(props.item.companies)}
              {props.item.closed ? " · Posting closed" : ""}
            </p>
          ) : null}
        </div>
      </div>
      {onPage ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={props.busy} onClick={() => void openPage()}>
            Open page
          </Button>
          {pagePress ? (
            <Button
              disabled={props.busy}
              onClick={() => save(STEP_PRESSED_ANSWER)}
              variant="outline"
            >
              I pressed it, continue
            </Button>
          ) : isUploadRepairPrompt(task.prompt) ? (
            <Button
              disabled={props.busy}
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
              disabled={props.busy}
              long
              onChange={(next) => {
                setValue(next);
                if (instant) save(next);
              }}
              question={task}
              value={value}
            />
          </div>
          {instant ? null : (
            <Button
              disabled={props.busy || !value.trim()}
              onClick={() => save(value)}
            >
              Save
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={props.busy}
          onClick={props.onSkip}
          size="sm"
          variant="ghost"
        >
          Skip
        </Button>
        <Button
          onClick={() => void navigate(itemDetailsRoute(task.id))}
          size="sm"
          variant="ghost"
        >
          Details
          <ArrowRight />
        </Button>
      </div>
    </article>
  );
}
