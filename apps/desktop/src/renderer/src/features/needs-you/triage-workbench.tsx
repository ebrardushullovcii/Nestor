import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import type {
  NeedsYouAnswerGroup,
  NeedsYouAnswerScope,
  NeedsYouPageGroup,
  NeedsYouTriage,
  NeedsYouTriageItem,
  NeedsYouTriageCommandOutput,
  ProfileAnswerTarget,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { AskAssistantButton } from "@renderer/features/job-finder/assistant/ask-assistant-button";
import {
  ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER,
  ELIGIBILITY_CONFLICT_SKIP_ANSWER,
  isEligibilityConflictConfirmKey,
  isStepHandoverPrompt,
  isUploadRepairPrompt,
} from "@nestor/contracts";
import {
  FILTER_CHIP_ACTIVE_CLASS,
  FILTER_CHIP_CLASS,
} from "@renderer/components/ui/chip";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { CONFIRM_STEP_DONE_ACTION } from "../job-finder/lib/job-finder-browser-handoff-copy";
import { cn } from "@renderer/lib/cn";
import { runTriage, useRunUndo, useUndoableAction } from "./use-triage";
import { AnswerCard, Bucket, WriteCard } from "./triage-cards";
import { plainText } from "./handoff-text";
import {
  OlderWaiting,
  type OlderAction,
  type OlderResult,
} from "./older-waiting";
import { SettledCard, useSettledCards } from "./settled-cards";
import { AnswerProgress, type AnswerFollowUp } from "./answer-progress";
import { employerRows, EmployerReviewCard, type WorkbenchItem } from "./employer-review-card";
import { AnswerTogether } from "./answer-together";
import { PageGroup, useOpenPageTasks } from "./page-steps";
import {
  EMPLOYER_ANSWER_SCOPE,
  STEP_TITLE,
  companiesLine,
  eligibilityAlwaysToast,
  isOlderItem,
  plural,
  shortItem,
} from "./triage-format";

// An Undo can resurface after several later saves. Only report what this
// edit did. The cards and AnswerProgress show what still needs attention.
/** What "Re-check with current profile" did, in one line. */
function recheckLine(
  r: NeedsYouTriageCommandOutput<"recheck_needs_you">,
): string {
  if (r.applyStartError) return `Saved. Apply couldn’t start. ${r.applyStartError}`;
  if (!r.resolved && !r.rechecking && !r.waiting)
    return "No questions were answered or queued for a recheck.";
  return [
    r.resolved
      ? `${plural(r.resolved, "question", "questions")} answered from your saved answers.`
      : "",
    r.rechecking
      ? `${plural(r.rechecking, "application", "applications")} will read your Profile again.`
      : "",
    r.queued
      ? `${plural(r.queued, "application queued", "applications queued")} to continue.`
      : "",
    r.waiting
      ? `${plural(r.waiting, "application is", "applications are")} still waiting on another step before the recheck.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** What "Stop older applications" did, in one line. Nothing is ever sent. */
function stopLine(r: NeedsYouTriageCommandOutput<"skip_needs_you">): string {
  if (r.skipped)
    return `Stopped ${plural(r.skipped, "older application", "older applications")}. Nothing was sent.`;
  if (r.closedItems)
    return `Closed ${plural(r.closedItems, "older item", "older items")}.`;
  return "Nothing stopped: these applications are running, checking in the background, or waiting for a sent form’s proof.";
}

function answerReceipt(
  result: NeedsYouTriageCommandOutput<"answer_needs_you_group">,
  task: NeedsYouTriageItem["task"],
  roles: NeedsYouTriageItem["applications"],
) {
  const destination = roles.length === 1
    ? [roles[0]!.company, roles[0]!.title].filter(Boolean).join(" · ")
    : roles[0]?.company;
  return {
    title: [
      !result.resolved && result.leftOpen.length
        ? "Saved for recheck. No question was answered."
        : result.savedToProfile ? "Saved to Profile." : "Saved.",
      result.queued
        ? `${plural(result.queued, "application queued", "applications queued")}.`
        : "",
      result.rechecking
        ? `Nestor scheduled ${plural(result.rechecking, "application", "applications")} for another check.`
        : result.leftOpen.length
          ? `This answer didn’t cover ${plural(result.leftOpen.length, "item", "items")}.`
          : "",
    ].filter(Boolean).join(" "),
    description: [shortItem(task), destination].filter(Boolean).join(" · "),
  };
}

/** A shared card is older backlog only once its newest member is old. */
const olderGroup = (group: NeedsYouAnswerGroup, now: number) =>
  isOlderItem(group.newestOpenedAt ?? group.oldestOpenedAt, now);
const olderItem = (item: NeedsYouTriageItem, now: number) =>
  isOlderItem(item.task.openedAt, now);

/** Every unit on the workbench, as the bulk bar and quick chips see them. */
function units(triage: NeedsYouTriage, writes: WorkbenchItem[], now: number) {
  const answer = triage.answerOnce.map((group) => ({
    ids: group.taskIds,
    roles: group.applications.map((role) => role.id),
    waiting: group.waiting,
    closed: group.closed,
    antiBot: false,
    roleSpecific: group.suggestedScope === "employer",
    question: !group.closed && !group.draft?.answer.trim(),
    rechecking: group.rechecking,
    older: olderGroup(group, now),
  }));
  const items = [
    ...triage.onPage.flatMap((group) => group.items),
    ...writes,
  ].map((item: WorkbenchItem) => ({
    ids: item.review?.taskIds ?? [item.task.id],
    roles: item.applications.map((role) => role.id),
    waiting: item.waiting,
    closed: item.closed,
    antiBot: item.antiBot,
    // An eligibility decision is a choice about applying, not an answer.
    roleSpecific:
      item.bucket === "write_upload" && !isEligibilityChoice(item),
    question:
      item.bucket === "write_upload" &&
      item.task.kind === "question" &&
      !item.closed &&
      !item.draft?.answer.trim() &&
      item.task.input !== "file" &&
      !isStepHandoverPrompt(item.task.prompt) &&
      !isUploadRepairPrompt(item.task.prompt) &&
      !isEligibilityChoice(item),
    rechecking: item.rechecking,
    older: olderItem(item, now),
  }));
  return [...answer, ...items];
}

/**
 * An employer's own question with a short set of choices. It is answered,
 * not written or uploaded, so it gets its own bucket beside the reusable
 * ones. Its scope and records stay as the asking model left them.
 */
export function isEmployerChoice(item: NeedsYouTriageItem): boolean {
  const { task } = item;
  return (
    task.kind === "question" &&
    (task.input === "boolean" ||
      task.input === "choice" ||
      task.input === "multi_choice") &&
    !isStepHandoverPrompt(task.prompt) &&
    !isUploadRepairPrompt(task.prompt) &&
    !isEligibilityConflictConfirmKey(task.key)
  );
}

const writeKey = (item: NeedsYouTriageItem) => `write:${item.task.id}`;

const isEligibilityChoice = (item: NeedsYouTriageItem) =>
  isEligibilityConflictConfirmKey(item.task.key);
const isWritingOrUpload = (item: NeedsYouTriageItem) =>
  !isEligibilityChoice(item) && !isEmployerChoice(item);

function cardOrder(triage: NeedsYouTriage, writes: WorkbenchItem[]): string[] {
  return [
    ...triage.answerOnce.map((group) => group.key),
    ...writes.filter(isEmployerChoice).map(writeKey),
    ...writes.filter(isEligibilityChoice).map(writeKey),
    ...writes.filter(isWritingOrUpload).map(writeKey),
  ];
}

/** A double click can land on a different employer after the first answer saves. */
export const CARD_SETTLE_MS = 500;

const QUICK = [
  { key: "antiBot", label: "Site checks" },
  { key: "closed", label: "Closed" },
  { key: "roleSpecific", label: "For one employer" },
] as const;

/**
 * Show shared questions first, followed by employer-specific decisions,
 * browser steps and any writing or files the person still needs to supply.
 */
export function TriageWorkbench(props: {
  followUp: AnswerFollowUp;
  triage: NeedsYouTriage;
  setTriage: (update: (value: NeedsYouTriage) => NeedsYouTriage) => void;
  refresh: () => Promise<void>;
  /** Above the buckets: AI account and other notices. */
  notices?: ReactNode;
}) {
  const { triage, setTriage, refresh } = props;
  const openPages = useOpenPageTasks(triage.onPage.length > 0);
  const undoable = useUndoableAction(refresh, props.followUp.onUndo);
  const runUndo = useRunUndo(refresh, props.followUp.onUndo);
  const settled = useSettledCards();
  const { recipients, setRecipients } = props.followUp;
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [together, setTogether] = useState<{ taskIds: number[]; formText?: string }>();
  const [busy, setBusy] = useState(false);
  const inputs = useRef(new Map<string, HTMLElement>());
  const [olderResult, setOlderResult] = useState<OlderResult | null>(null);
  // Where focus goes once the answered card (`from`) has left the screen.
  const [focusNext, setFocusNext] = useState<{
    from: string;
    to: string | null;
  } | null>(null);
  // Read once per inbox: a card never jumps between sections while open.
  const now = useMemo(() => Date.now(), [triage]);
  const writes = useMemo(() => employerRows(triage), [triage]);
  const all = useMemo(() => units(triage, writes, now), [triage, now, writes]);
  const recentGroups = triage.answerOnce.filter((g) => !olderGroup(g, now));
  const olderGroups = triage.answerOnce.filter((g) => olderGroup(g, now));
  const recentWrites = writes.filter((i) => !olderItem(i, now));
  const olderWrites = writes.filter((i) => olderItem(i, now));
  const recentPages = triage.onPage.filter(
    (group) => !group.items.every((item) => olderItem(item, now)),
  );
  const olderPages = triage.onPage.filter((group) =>
    group.items.every((item) => olderItem(item, now)),
  );
  const employerChoices = recentWrites.filter(isEmployerChoice);
  const eligibilityChoices = recentWrites.filter(isEligibilityChoice);
  const writeItems = recentWrites.filter(isWritingOrUpload);
  // Cards in the order they are shown, for moving focus to the next one.
  const order = cardOrder(triage, writes);
  const nextAfter = (key: string) => {
    const index = order.indexOf(key);
    return order[index + 1] ?? order[index - 1] ?? null;
  };
  // Only ignore a second press where the first one landed. A different
  // choice, an unrelated refresh and keyboard input are immediately usable.
  const lastPress = useRef<{
    card: Element;
    button: DOMRect;
    at: number;
  } | null>(null);
  const settling = useCallback((event: MouseEvent) => {
    const button = (event.target as Element).closest("button");
    if (!button || !event.detail) {
      lastPress.current = null;
      return false;
    }
    const previous = lastPress.current;
    const now = performance.now();
    // The second press of a double press, where the first one was, while
    // the cards settle: either a replacement card moved under the pointer,
    // or the same card now answers for another role (a shared question
    // whose one remaining employer is picked by itself once the first
    // answer saves). Either way it was meant for the first press's answer.
    if (
      previous &&
      now - previous.at < CARD_SETTLE_MS &&
      (!previous.card.isConnected ||
        (event.detail > 1 && button.getAttribute("role") !== "checkbox"))
    ) {
      const { left, right, top, bottom } = previous.button;
      if (event.clientX >= left && event.clientX <= right &&
          event.clientY >= top && event.clientY <= bottom) return true;
    }
    lastPress.current = { card: event.currentTarget, button: button.getBoundingClientRect(), at: now };
    return false;
  }, []);
  // Items that closed since they were picked are no longer selected.
  const open = useMemo(() => new Set(all.flatMap((unit) => unit.ids)), [all]);
  const chosen = useMemo(
    () => [...selected].filter((id) => open.has(id)),
    [selected, open],
  );
  useEffect(() => {
    if (!focusNext) return;
    setFocusNext(null);
    // A card still waiting on other roles keeps the person where they are.
    if (cardOrder(triage, writes).includes(focusNext.from)) return;
    // The next card, or the first one left when it closed too (a linked
    // question answered along with this one).
    const first = cardOrder(triage, writes).find((key) => inputs.current.has(key));
    const target =
      (focusNext.to ? inputs.current.get(focusNext.to) : undefined) ??
      (first ? inputs.current.get(first) : undefined);
    target?.focus();
  }, [focusNext, triage, writes]);

  /** Takes items off the screen at once; the next read confirms it. */
  const drop = (ids: readonly number[]) => {
    const gone = new Set(ids);
    const keep = (item: NeedsYouTriageItem) => !gone.has(item.task.id);
    setTriage((value) => ({
      ...value,
      answerOnce: value.answerOnce.filter(
        (group) => !group.taskIds.some((id) => gone.has(id)),
      ),
      onPage: value.onPage
        .map((group) => ({ ...group, items: group.items.filter(keep) }))
        .filter((group) => group.items.length > 0),
      writeUpload: value.writeUpload.filter(keep),
    }));
    setSelected((value) => new Set([...value].filter((id) => !gone.has(id))));
  };
  const act = async (work: () => Promise<boolean>) => {
    setBusy(true);
    try {
      return await work();
    } finally {
      setBusy(false);
    }
  };
  const skip = (ids: readonly number[], card?: string) =>
    act(async () => {
      // A card that settles in place carries the receipt and its Undo; the
      // toast is only for skips with no card to settle (bulk, older items).
      const inPlace = card !== undefined && settled.canSettle(card);
      const result = await undoable(
        () => runTriage("skip_needs_you", { taskIds: [...ids] }),
        (result) => {
          const kept = result.kept
            ? ` ${plural(result.kept, "application was left as it is", "applications were left as they are")}: running or checking in the background, waiting for a sent form's proof, or closed.`
            : "";
          if (inPlace && (result.skipped || result.closedItems)) return null;
          if (result.skipped)
            return `Skipped ${plural(result.skipped, "application", "applications")}.${kept}`;
          if (result.closedItems)
            return "Closed. No application was waiting on it.";
          return {
            title: kept
              ? `Nothing skipped.${kept}`
              : "Nothing skipped: a job site step stays until the site can be read.",
            tone: "warning",
          };
        },
      );
      // A partial skip can leave a shared question, a site sign-in or a
      // running application behind. Only the refreshed store knows which.
      if (result && (result.skipped || result.closedItems)) {
        toggle(ids, false);
        if (card)
          settled.settle(card, {
            label: result.skipped
              ? `Skipped ${plural(result.skipped, "job", "jobs")}${
                  result.kept
                    ? ` · ${plural(result.kept, "application", "applications")} left as is (running, awaiting proof or closed)`
                    : ""
                }`
              : "Closed. No application was waiting on it",
            undoId: result.undoId,
          });
      }
      return result !== null;
    });
  const decline = (ids: readonly number[], card: string) =>
    act(async () => {
      const inPlace = settled.canSettle(card);
      const done = await undoable(
        () => runTriage("decline_needs_you", { taskIds: [...ids] }),
        (result) => inPlace ? null : ({
          title: [
            "Won’t ask again.",
            result.queued
              ? `${plural(result.queued, "application continues", "applications continue")} without it.`
              : "",
          ]
            .filter(Boolean)
            .join(" "),
          description:
            "Kept in your Profile’s standing facts, where you can change it.",
        }),
      );
      if (done) {
        toggle(ids, false);
        settled.settle(card, {
          label: [
            "Won’t be asked again · kept in your Profile’s standing facts",
            done.queued
              ? `${plural(done.queued, "application continues", "applications continue")}`
              : "",
          ]
            .filter(Boolean)
            .join(" · "),
          undoId: done.undoId,
        });
        drop(ids);
      }
      return done !== null;
    });
  const recheckQuestions = async (ids: readonly number[]) => {
    const result = await undoable(
      () => runTriage("recheck_needs_you", { taskIds: [...ids] }),
      (r) =>
        r.resolved || r.rechecking
          ? recheckLine(r)
          : { title: recheckLine(r), tone: "warning" },
    );
    if (!result) return null;
    toggle(ids, false);
    return { label: recheckLine(result), undoId: result.undoId };
  };
  const bulkAction = async (action: OlderAction, ids: readonly number[]) => {
    setBusy(true);
    try {
      if (action === "recheck") return await recheckQuestions(ids);
      const result = await undoable(
        () => runTriage("skip_needs_you", { taskIds: [...ids] }),
        (r) =>
          r.skipped || r.closedItems
            ? stopLine(r)
            : { title: stopLine(r), tone: "warning" },
      );
      if (result && (result.skipped || result.closedItems)) toggle(ids, false);
      return result ? { label: stopLine(result), undoId: result.undoId } : null;
    } finally {
      setBusy(false);
    }
  };
  const park = (ids: readonly number[], parked: boolean) =>
    act(async () => {
      const done = await undoable(
        () => runTriage("park_needs_you", { taskIds: [...ids], parked }),
        (result) =>
          parked
            ? `Parked ${plural(result.changed, "item", "items")}. Other jobs at these employers continue.`
            : `Brought back ${plural(result.changed, "item", "items")}.`,
      );
      if (done && parked) toggle(ids, false);
      return done !== null;
    });
  const archive = (ids: readonly number[]) =>
    act(
      async () =>
        (await undoable(
          () => runTriage("archive_closed_needs_you", { taskIds: [...ids] }),
          (result) =>
            `Archived ${plural(result.archived, "closed item", "closed items")}.`,
        )) !== null,
    );
  const answerGroup = (
    group: NeedsYouAnswerGroup,
    answer: string,
    scope: NeedsYouAnswerScope,
    target: ProfileAnswerTarget | null,
    applicationIds: number[],
    draftRevision: number,
  ) =>
    act(async () => {
      const next = nextAfter(group.key);
      const chosenRoles = new Set(applicationIds);
      const roles = group.applications.filter(
        (role) => scope === "global" || chosenRoles.has(role.id),
      );
      const done = await undoable(
        () =>
          runTriage("answer_needs_you_group", {
            taskIds: group.taskIds,
            draftRevision,
            answer,
            answerScope: scope,
            // null keeps it to saved answers; no Profile field is written.
            ...(scope === "global"
              ? { profileTarget: target }
              : { applicationIds }),
          }),
        (result) =>
          answerReceipt(result, group.lead, scope === "global" ? [] : roles),
      );
      if (done)
        setRecipients(done.recipients ?? roles, done.undoId, {
          question: shortItem(group.lead),
          value: answer,
        });
      if (done && scope === "global" && !done.leftOpen.length) {
        settled.settle(group.key, {
          label: done.queued
            ? `Saved · ${plural(done.queued, "application continues", "applications continue")}`
            : "Saved",
          undoId: done.undoId,
        });
        drop(group.taskIds);
        setFocusNext({ from: group.key, to: next });
      } else if (done) {
        toggle(group.taskIds, false);
        await refresh();
        setFocusNext({ from: group.key, to: next });
      }
      return done !== null;
    });
  const answerItem = (
    item: NeedsYouTriageItem,
    answer: string,
    applicationIds: number[],
    draftRevision?: number,
  ) =>
    act(async () => {
      const always = answer === ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER
        ? item.task.eligibilityContinuation
        : undefined;
      const recipients = always?.applicationIds ?? applicationIds;
      const selectedRoles = new Set(recipients);
      const affected = always
        ? triage.writeUpload.flatMap((row) => row.applications)
        : item.applications;
      const roles = affected.filter((role) => selectedRoles.delete(role.id));
      const next = nextAfter(writeKey(item));
      const done = await undoable(
        () =>
          runTriage("answer_needs_you_group", {
            taskIds: [item.task.id],
            ...(draftRevision === undefined ? {} : { draftRevision }),
            answer,
            answerScope: "employer",
            applicationIds: recipients,
          }),
        (result) =>
          isEligibilityConflictConfirmKey(item.task.key)
            ? answer === ELIGIBILITY_CONFLICT_SKIP_ANSWER
              ? "Skipped this job."
              : answer === ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER
                ? eligibilityAlwaysToast(result.resolved)
                : "Confirmed for this job."
            : answerReceipt(result, item.task, roles),
      );
      if (done) {
        setRecipients(done.recipients ?? roles, done.undoId, {
          question: shortItem(item.task),
          value: answer,
        });
        toggle([item.task.id], false);
        await refresh();
        setFocusNext({ from: writeKey(item), to: next });
      }
      return done !== null;
    });

  const toggle = (ids: readonly number[], on: boolean) =>
    setSelected((value) => {
      const next = new Set(value);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  const isOn = (ids: readonly number[]) =>
    ids.length > 0 && ids.every((id) => selected.has(id));
  const closedChosen = all
    .filter((unit) => unit.closed && unit.ids.some((id) => selected.has(id)))
    .flatMap((unit) => unit.ids);
  // Parked items count too: the sweep archives every closed one.
  const closedAll = [
    ...all.filter((unit) => unit.closed).flatMap((u) => u.ids),
    ...triage.parked.filter((item) => item.closed).map((item) => item.task.id),
  ];
  const olderUnits = all.filter((unit) => unit.older);
  const olderIds = olderUnits.flatMap((unit) => unit.ids);
  // A question can still be useful as a saved answer after its last form
  // stopped. There is then no waiting application to run a recheck on.
  const recheckable = all.filter(
    (unit) => unit.question && unit.waiting > 0 && !unit.rechecking,
  );
  const olderQuestions = recheckable.filter((unit) => unit.older);
  const olderQuestionIds = olderQuestions.flatMap((unit) => unit.ids);
  const olderRoles = new Set(olderUnits.flatMap((unit) => unit.roles)).size;
  const quickGroups = QUICK.map(({ key, label }) => ({
    key,
    label,
    ids: all.filter((unit) => unit[key]).flatMap((unit) => unit.ids),
  })).filter(({ ids }) => ids.length > 0);
  const archivable = chosen.length ? closedChosen : closedAll;
  const questionUnits = all.filter((unit) => unit.question);
  const questions = questionUnits
    .flatMap((unit) => unit.ids)
    .filter((id) => !chosen.length || selected.has(id));
  const selectedQuestionUnits = recheckable.filter(
    (unit) => unit.ids.some((id) => selected.has(id)),
  );
  const selectedQuestions = selectedQuestionUnits
    .flatMap((unit) => unit.ids)
    .filter((id) => selected.has(id));
  // One question can cover several forms, each with a different reply.
  const [firstQuestion] = questions;
  const canAnswerTogether =
    questions.length > 1 ||
    (firstQuestion !== undefined &&
      all.some((item) => item.waiting > 1 && item.ids.includes(firstQuestion)));
  const relatedReview = (id: number) => {
    if (chosen.length) return null;
    const match = triage.relatedChoices?.find((group) => group.taskIds.includes(id));
    if (!match || match.sharedCard || !questions.includes(id)) return null;
    const taskIds = match.taskIds.filter((taskId) => questions.includes(taskId));
    if (taskIds.length < 2) return null;
    return (
      <button
        type="button"
        className="w-fit text-left text-sm font-medium text-primary underline underline-offset-4"
        disabled={busy}
        onClick={() => setTogether({ taskIds, formText: match.formText })}
      >
        Review {taskIds.length} questions together
      </button>
    );
  };
  const individualCard = (item: NeedsYouTriageItem) => (
    <WriteCard
      busy={busy}
      inputRef={(element) => {
        if (element) inputs.current.set(writeKey(item), element);
        else inputs.current.delete(writeKey(item));
      }}
      item={item}
      key={item.task.id}
      relatedReview={relatedReview(item.task.id)}
      onAnswer={(answer, applicationIds, revision) =>
        answerItem(item, answer, applicationIds, revision)
      }
      onDecline={() => void decline([item.task.id], writeKey(item))}
      onSelect={(on) => toggle([item.task.id], on)}
      onSkip={() => void skip([item.task.id], writeKey(item))}
      selected={isOn([item.task.id])}
      settling={settling}
    />
  );
  const writeCard = (item: WorkbenchItem) => {
    const review = item.review;
    if (!review) return individualCard(item);
    return (
      <EmployerReviewCard
        key={item.task.id}
        item={item}
        review={review}
        busy={busy}
        inputRef={(element) => {
          if (element) inputs.current.set(writeKey(item), element);
          else inputs.current.delete(writeKey(item));
        }}
        onReview={() => setTogether({ taskIds: review.taskIds, formText: review.formText })}
        onSelect={(on) => toggle(review.taskIds, on)}
        selected={isOn(review.taskIds)}
        renderMember={individualCard}
      />
    );
  };
  const answerCard = (group: NeedsYouAnswerGroup) => (
    <AnswerCard
      busy={busy}
      group={group}
      relatedReview={relatedReview(group.lead.id)}
      inputRef={(element) => {
        if (element) inputs.current.set(group.key, element);
        else inputs.current.delete(group.key);
      }}
      key={group.key}
      onDecline={() => void decline(group.taskIds, group.key)}
      onSave={(answer, scope, target, applicationIds, revision) =>
        answerGroup(group, answer, scope, target, applicationIds, revision)
      }
      onSelect={(on) => toggle(group.taskIds, on)}
      onSkip={() => void skip(group.taskIds, group.key)}
      selected={isOn(group.taskIds)}
      settling={settling}
    />
  );
  /** Cards in place, with a settled card where one just left. */
  const withSettled = <T,>(
    bucket: string,
    rows: readonly T[],
    keyOf: (row: T) => string,
    render: (row: T) => ReactNode,
  ) =>
    settled.arrange(bucket, rows.map(keyOf)).map((entry, index) => {
      if (entry.kind === "settled")
        return (
          <SettledCard
            key={`settled:${entry.key}`}
            onUndo={(undoId) => {
              settled.forget(entry.key);
              void runUndo(undoId);
            }}
            settled={entry.settled}
          />
        );
      return render(rows[entry.index] ?? rows[index]!);
    });
  const pageGroup = (group: NeedsYouPageGroup) => (
    <PageGroup
      openPages={openPages}
      busy={busy}
      group={group}
      isOn={isOn}
      key={group.key}
      onPark={(ids) => void park(ids, true)}
      onResolved={(id) => drop([id])}
      onSelect={toggle}
      onSkip={(ids) => void skip(ids)}
    />
  );
  const empty =
    triage.answerOnce.length === 0 &&
    triage.onPage.length === 0 &&
    triage.writeUpload.length === 0;
  const recentEmpty =
    !recentGroups.length && !recentWrites.length && !recentPages.length;
  const sectionJumps = [
    recentGroups.length > 0
      ? { id: "answer-once", label: "Answer once", count: recentGroups.length }
      : null,
    employerChoices.length > 0
      ? { id: "employer-choice", label: "For one employer", count: employerChoices.length }
      : null,
    eligibilityChoices.length > 0
      ? { id: "eligibility", label: "Eligibility", count: eligibilityChoices.length }
      : null,
    recentPages.length > 0
      ? {
          id: "browser-steps",
          label: "Browser steps",
          count: recentPages.reduce((sum, g) => sum + g.items.length, 0),
        }
      : null,
    writeItems.length > 0
      ? { id: "write-upload", label: "Write or upload", count: writeItems.length }
      : null,
  ].filter((entry): entry is { id: string; label: string; count: number } =>
    Boolean(entry),
  );
  const jumpToSection = (sectionId: string) => {
    const target = document.querySelector<HTMLElement>(
      `[data-needs-group="${CSS.escape(sectionId)}"]`,
    );
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="grid gap-6 pb-16" data-needs-workbench>
      {together && (
        <AnswerTogether
          taskIds={together.taskIds}
          formText={together.formText}
          refresh={refresh}
          onClose={() => setTogether(undefined)}
          onUndo={props.followUp.onUndo}
          onSaved={(roles, undoId) => {
            setRecipients(roles, undoId);
            toggle(together.taskIds, false);
          }}
        />
      )}
      <AnswerProgress
        recipients={recipients}
        onDismiss={() => props.followUp.dismiss(recipients)}
        retained={props.followUp.retained}
      />
      {props.notices}
      {empty && (!props.notices || triage.parked.length > 0) ? (
        <p className="py-10 text-center text-foreground-soft" role="status">
          {triage.parked.length
            ? props.notices
              ? "No open form questions. Parked items wait below."
              : "Nothing else needs you. Parked items wait below."
            : recipients.length
              ? "You’re all caught up — nothing else needs you right now."
              : "Nothing needs you."}
        </p>
      ) : null}
      {quickGroups.length ||
      chosen.length ||
      archivable.length ||
      questions.length ? (
        <div
          aria-label="Bulk actions"
          className="sticky top-0 z-10 grid gap-3 border-b border-(--surface-panel-border) bg-background py-3"
          role="toolbar"
        >
          {quickGroups.length || questions.length ? (
            <div className="flex flex-wrap items-center gap-2">
              {quickGroups.length ? (
                <span className="text-(length:--text-small) text-foreground-muted">
                  Select
                </span>
              ) : null}
              {quickGroups.map(({ key, label, ids }) => {
                const on = isOn(ids);
                return (
                  <button
                    aria-pressed={on}
                    className={cn(
                      FILTER_CHIP_CLASS,
                      on && FILTER_CHIP_ACTIVE_CLASS,
                    )}
                    key={key}
                    onClick={() => toggle(ids, !on)}
                    type="button"
                  >
                    {label} {ids.length.toLocaleString()}
                  </button>
                );
              })}
              {questions.length ? (
                <AskAssistantButton
                  className="ml-auto"
                  label={
                    chosen.length
                      ? "Suggest answers for selection"
                      : "Suggest answers"
                  }
                  prompt={`Suggest answers for ${chosen.length ? "my selected Needs you questions (" + questions.map((id) => "#" + id).join(", ") + ")" : "my waiting Needs you questions"}. Check my profile, résumé, saved answers and the role. Let me review supported answers together and tell me what only I can answer. Keep my drafts and wait for my approval.`}
                />
              ) : null}
            </div>
          ) : null}
          {sectionJumps.length >= 2 ? (
            <nav
              aria-label="Jump to section"
              className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground-muted"
              data-needs-workbench-jumps
            >
              <span>Jump to</span>
              {sectionJumps.map((section) => (
                <button
                  className="inline-flex min-h-6 items-center gap-1 rounded-(--radius-small) text-foreground-soft underline-offset-2 transition-colors hover:text-foreground hover:underline focus-ring"
                  key={section.id}
                  onClick={() => jumpToSection(section.id)}
                  type="button"
                >
                  <span>{section.label}</span>
                  <span className="tabular-nums text-foreground-muted">
                    {section.count.toLocaleString()}
                  </span>
                </button>
              ))}
            </nav>
          ) : null}
          {chosen.length || archivable.length ? (
            <div className="flex flex-wrap items-center gap-2">
              {chosen.length ? (
                <>
                  <span
                    aria-live="polite"
                    className="min-w-24 text-(length:--text-small) text-foreground-soft"
                  >
                    {plural(chosen.length, "item", "items")} selected
                  </span>
                  {selectedQuestions.length > 0 && (
                    <Button
                      disabled={busy}
                      size="sm"
                      variant="outline"
                      title="Check your current Profile and saved answers. Applications can continue when their questions are answered."
                      onClick={() => void bulkAction("recheck", selectedQuestions)}
                    >
                      Re-check {plural(selectedQuestionUnits.length, "selected question", "selected questions")}
                    </Button>
                  )}
                  {canAnswerTogether && (
                    <Button
                      disabled={busy}
                      size="sm"
                      onClick={() => setTogether({ taskIds: questions })}
                    >
                      Answer together
                    </Button>
                  )}
                  <Button
                    disabled={busy}
                    onClick={() => void skip(chosen)}
                    size="sm"
                    variant="outline"
                  >
                    Skip selected
                  </Button>
                  <Button
                    disabled={busy}
                    onClick={() => void park(chosen, true)}
                    size="sm"
                    variant="outline"
                  >
                    Park
                  </Button>
                </>
              ) : null}
              {archivable.length ? (
                <Button
                  disabled={busy}
                  onClick={() => void archive(archivable)}
                  size="sm"
                  variant="outline"
                >
                  Archive closed {archivable.length.toLocaleString()}
                </Button>
              ) : null}
              {chosen.length ? (
                <Button
                  onClick={() => setSelected(new Set())}
                  size="sm"
                  variant="ghost"
                >
                  Clear
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {(() => {
        const answerCards = withSettled(
          "answer",
          recentGroups,
          (g) => g.key,
          answerCard,
        );
        return answerCards.length ? (
          <div className="scroll-mt-24" data-needs-group="answer-once">
            <Bucket
              count={recentGroups.length}
              description="Save a reusable answer or choose which company or role gets it."
              title="Answer once"
            >
              {answerCards}
            </Bucket>
          </div>
        ) : null;
      })()}

      {(() => {
        const employerCards = withSettled(
          "employer",
          employerChoices,
          writeKey,
          writeCard,
        );
        return employerCards.length ? (
          <div className="scroll-mt-24" data-needs-group="employer-choice">
            <Bucket
              count={employerChoices.length}
              description={EMPLOYER_ANSWER_SCOPE}
              title="Answer for one employer"
            >
              {employerCards}
            </Bucket>
          </div>
        ) : null;
      })()}

      {eligibilityChoices.length ? (
        <div className="scroll-mt-24" data-needs-group="eligibility">
          <Bucket
            count={eligibilityChoices.length}
            description="Choose whether to apply. Nestor will still answer each employer accurately."
            title="Eligibility decisions"
          >
            {eligibilityChoices.map(writeCard)}
          </Bucket>
        </div>
      ) : null}

      {recentPages.length ? (
        <div className="scroll-mt-24" data-needs-group="browser-steps">
          <Bucket
            count={recentPages.reduce((sum, g) => sum + g.items.length, 0)}
            description={`After finishing the step in Nestor, select “${CONFIRM_STEP_DONE_ACTION}”. If you finish in your own browser, check the employer’s confirmation and record the result here.`}
            title="Browser steps"
          >
            {recentPages.map(pageGroup)}
          </Bucket>
        </div>
      ) : null}

      {(() => {
        const writeCards = withSettled(
          "write",
          writeItems,
          writeKey,
          writeCard,
        );
        return writeCards.length ? (
          <div className="scroll-mt-24" data-needs-group="write-upload">
            <Bucket
              count={writeItems.length}
              description="Answers and files for one employer."
              title="Write or upload"
            >
              {writeCards}
            </Bucket>
          </div>
        ) : null;
      })()}

      {olderIds.length || olderResult ? (
        <OlderWaiting
          busy={busy}
          count={olderUnits.length}
          onlyOlder={recentEmpty}
          questionCards={olderQuestions.length}
          questionIds={olderQuestionIds}
          result={olderResult}
          roles={olderRoles}
          setResult={setOlderResult}
          taskIds={olderIds}
          onAction={bulkAction}
          onUndo={(undoId) => runUndo(undoId)}
        >
          {withSettled("older-answer", olderGroups, (g) => g.key, answerCard)}
          {withSettled("older-write", olderWrites, writeKey, writeCard)}
          {olderPages.map(pageGroup)}
        </OlderWaiting>
      ) : null}

      {triage.parked.length ? (
        <Disclosure
          summary={`Parked ${triage.parked.length.toLocaleString()}`}
          contentClassName="grid gap-3 pt-3"
        >
          {triage.parked.map((item) => (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-(--radius-panel) border border-(--surface-panel-border) px-4 py-3"
              key={item.task.id}
            >
              <div className="grid min-w-0 gap-0.5">
                <span className="break-words text-sm">
                  {plainText(item.task.prompt).trim() || STEP_TITLE[item.task.kind]}
                </span>
                {item.companies.length ? (
                  <span className="text-(length:--text-small) text-foreground-muted">
                    {companiesLine(item.companies)}
                  </span>
                ) : null}
              </div>
              <div className="flex gap-2">
                <Button
                  disabled={busy}
                  onClick={() => void park([item.task.id], false)}
                  size="sm"
                  variant="outline"
                >
                  Unpark
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => void skip([item.task.id])}
                  size="sm"
                  variant="ghost"
                >
                  Skip
                </Button>
              </div>
            </div>
          ))}
        </Disclosure>
      ) : null}
    </div>
  );
}
