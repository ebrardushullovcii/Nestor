import { Disclosure } from "@renderer/components/ui/disclosure";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link } from "react-router-dom";
import type {
  ApplicationDetails,
  CandidateAssetKind,
  NeedsYouDetails,
  NeedsYouTriageCommandOutput,
  WorkbenchDraft,
  NeedsYouTask,
} from "@nestor/contracts";
import {
  ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER,
  ELIGIBILITY_CONFLICT_SKIP_ANSWER,
  PROFILE_ANSWER_TARGETS,
  STEP_PRESSED_ANSWER,
  UPLOAD_ATTACHED_ANSWER,
  changesApplicationStatus,
  isEligibilityConflictConfirmKey,
  isStepHandoverPrompt,
  isUploadRepairPrompt,
  reusableAnswerCountry,
} from "@nestor/contracts";
import { CONFIRM_STEP_DONE_ACTION } from "../job-finder/lib/job-finder-browser-handoff-copy";
import { useClearBrowserReconnectError } from "./use-companion-reconnect-clear";
import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { TextLink } from "@renderer/components/ui/text-link";
import { useToast } from "@renderer/components/ui/toast";
import {
  actionSite,
  captchaFormUrl,
  doneSoFar,
  sentStatus,
  taskAction,
  type ActionNeeded,
} from "@renderer/features/applications/action-needed";
import { ActionNeededLine } from "@renderer/features/applications/action-needed-line";
import { openPreparedApplication } from "@renderer/features/applications/open-application";
import { CopyButton } from "@renderer/features/job-finder/components/copy-button";
import { HOLD_MS } from "@renderer/features/job-lists/use-store-list";
import { useListDetailRegionId } from "@renderer/features/job-lists";
import { AnswerField } from "./answer-field";
import { PriorDecisions } from "./prior-decisions";
import { handoffText } from "./handoff-text";
import { OwnBrowserFinish } from "./own-browser-finish";
import {
  applicationStepsRoute,
  EMPLOYER_ANSWER_SCOPE,
  eligibilityAlwaysToast,
  eligibilityOption,
  eligibilityScopeLine,
  itemDetailsRoute,
  plural,
  shortItem,
} from "./triage-format";
import { SourceNeedPane } from "./source-need-pane";
import { siteCheck, useWorkThrough } from "./work-through";

/** Why Apply handed a question back, in the person's words. */
const ASK_REASON_LEAD: Record<
  NonNullable<NeedsYouTask["askReason"]>["kind"],
  string
> = {
  no_source: "Your profile and saved answers do not cover it.",
  source_rejected:
    "An answer was found, but the check before sending could not confirm it fits.",
  page_refused: "Nestor filled it in, but the site still marks it unanswered.",
};

/** "For Senior Engineer at Pebble Fernwheel · Remote", and how many more. */
function formatApplications(
  applications: readonly {
    title: string;
    company: string;
    location?: string | null;
  }[],
): string {
  const [first] = applications;
  if (!first) return "";
  const lead = `For ${first.title} at ${first.company}${first.location ? ` · ${first.location}` : ""}`;
  const more = applications.length - 1;
  return more > 0
    ? `${lead}, and ${more === 1 ? "1 more application" : `${more} more applications`}`
    : lead;
}

/** A site as a person names it: its host, without "www.". */
function siteHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./u, "");
  } catch {
    return url;
  }
}

export const describeError = (error: unknown): string => {
  const fallback = "Could not load or save this answer. Try again.";
  if (!(error instanceof Error)) return fallback;
  const raw = error.message
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, "")
    .trim();
  if (
    !raw ||
    raw.length > 240 ||
    /^\[?\s*\{/.test(raw) ||
    /\b(?:invalid_enum_value|invalid_type|ZodError|too_small|unrecognized_keys)\b/i.test(
      raw,
    ) ||
    /\bat\s+\S+\s+\(/.test(raw)
  ) {
    return fallback;
  }
  return raw;
};

/**
 * The one application an item waits on, as Apply recorded it: what went on
 * the form and whether it was sent. Undefined while it loads, null when it
 * cannot be read (the line then says so rather than guessing).
 */
export function useWaitingApplication(
  application: { id: number; state: string } | null,
) {
  const [record, setRecord] = useState<ApplicationDetails | null | undefined>(
    undefined,
  );
  const id = application?.id ?? null;
  const state = application?.state ?? null;
  useEffect(() => {
    setRecord(undefined);
    if (id === null) return;
    let live = true;
    void Promise.resolve()
      .then(() => window.nestor.jobFinder.getApplicationDetails({ id }))
      .then((value) => {
        if (live) setRecord(value);
      })
      .catch(() => {
        if (live) setRecord(null);
      });
    return () => {
      live = false;
    };
  }, [id, state]);
  return record;
}

/** The item's lead line; several applications keep their own records. */
function taskActionLine(
  details: NeedsYouDetails,
  record: ApplicationDetails | null | undefined,
): ActionNeeded {
  if (
    details.task.kind === "question" &&
    details.applications.length > 1 &&
    details.task.input !== "file" &&
    !isStepHandoverPrompt(details.task.prompt) &&
    !isUploadRepairPrompt(details.task.prompt)
  ) {
    return {
      site: actionSite(details.task, details.applications),
      action: `The same question is waiting on ${details.applications.length} applications.`,
      done: null,
      sent: null,
    };
  }
  const line = {
    site: actionSite(details.task, details.applications),
    action: taskAction(details.task, {
      promptInBody:
        !details.task.blockedUrl && Boolean(details.task.prompt.trim()),
      accessDetail: record?.accessDetail ?? null,
      unconfirmedSend: record?.receipt?.outcome === "outcome_uncertain",
    }),
  };
  if (details.applications.length > 1 || record === undefined)
    return { ...line, done: null, sent: null };
  if (record === null)
    return {
      ...line,
      done: "not available right now.",
      sent: "not available right now; check the application in Applications.",
    };
  return { ...line, done: doneSoFar(record), sent: sentStatus(record) };
}

function draftDestination(draft: WorkbenchDraft, details: NeedsYouDetails) {
  const context = draft.workbench;
  if (!context) return null;
  if (draft.remember) {
    const country = reusableAnswerCountry(details.task);
    const scope =
      country === null
        ? "For the waiting applications only."
        : country
          ? `For all sites hiring in ${country}.`
          : "For all sites.";
    return context.profileTarget
      ? `${scope} Also updates ${PROFILE_ANSWER_TARGETS[context.profileTarget].label} in Profile.`
      : scope;
  }
  const selected = context.applicationIds;
  const matches = details.applications.filter((row) =>
    selected.includes(row.id),
  );
  if (matches.length === 1 && selected.length === 1)
    return `Only for ${matches[0]!.title} at ${matches[0]!.company}.`;
  if (matches.length && matches.length === selected.length)
    return `Only for the ${selected.length} selected roles at ${matches[0]!.company}.`;
  return selected.length === 1
    ? "Only for the role selected in Workbench."
    : "Only for the roles selected in Workbench.";
}

function MatchingRoles({
  details,
  draft,
  allSites,
}: {
  details: NeedsYouDetails;
  draft: WorkbenchDraft;
  allSites: boolean;
}) {
  const answer = draft.answer.trim();
  const group = draft.workbench?.taskIds;
  // A refresh of the waiting applications invalidates every prior choice,
  // even if the task IDs and answer are unchanged.
  const scope = useMemo(
    () =>
      ({
        taskIds: group ?? [details.task.id],
        answerScope: allSites ? "global" : "remember",
        input: details.task.input,
      }) as const,
    [details, group, allSites],
  );
  type Result = NeedsYouTriageCommandOutput<"preview_answer_reuse"> | "error";
  const [preview, setPreview] = useState<{
    scope: typeof scope;
    results: Map<string, Result>;
  }>();
  const matches =
    preview?.scope === scope ? preview.results.get(answer) : undefined;

  useEffect(() => {
    let live = true;
    function show(result: Result) {
      if (!live) return;
      // Revisit fixed options immediately while refreshing from the store.
      // Never accumulate a history of typed answers.
      const fixed = scope.input === "choice" || scope.input === "boolean";
      setPreview((previous) => {
        const results = new Map(
          fixed && previous?.scope === scope ? previous.results : undefined,
        );
        results.set(answer, result);
        return { scope, results };
      });
    }
    const read = () =>
      void window.nestor.needsYou
        .triage("preview_answer_reuse", {
          taskIds: scope.taskIds,
          answer,
          answerScope: scope.answerScope,
        })
        .then(show, () => show("error"));
    const timer = scope.input === "text" ? setTimeout(read, 250) : undefined;
    if (!timer) read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [scope, answer]);

  return (
    <div className="min-h-[2lh] text-sm break-words" aria-live="polite">
      {matches === undefined ? (
        <p className="text-foreground-muted">Checking other open questions…</p>
      ) : matches === "error" ? (
        <p className="text-xs text-foreground-muted">
          Couldn’t check which other open questions match. Remembering can still
          answer them.
        </p>
      ) : matches.length === 0 ? (
        <p className="text-foreground-muted">
          No other open questions match this answer.
        </p>
      ) : matches.length === 1 ? (
        <p>
          Also answers an open question for {matches[0]!.title} at{" "}
          {matches[0]!.company}.
        </p>
      ) : (
        <Disclosure
          size="block"
          summary={`Also answers open questions for ${plural(matches.length, "role", "roles")}`}
        >
          <ul className="grid gap-1 px-2 pb-2">
            {matches.map((row) => (
              <li key={row.id}>{formatApplications([row])}</li>
            ))}
          </ul>
        </Disclosure>
      )}
    </div>
  );
}

export type AnswerReceipt = {
  roles: NeedsYouDetails["applications"];
  result: NeedsYouTriageCommandOutput<"answer_needs_you_group">;
  description: string;
  /** The question and the value saved, named again if Undo can't reach a form. */
  answered?: { question: string; value: string };
};

/** Each mounted editor belongs to one task. Async reads and saves cannot retarget it. */
export function TaskPane(props: {
  id: number;
  forApplicationId?: number | null;
  pendingProgress?: boolean;
  onPrepared?: ((available: boolean) => void) | undefined;
  onEditing: (editing: boolean) => void;
  onResolved: (id: number, message: string, answer?: AnswerReceipt) => void;
  onMissing?: (id: number) => void;
  onPark?: (id: number, parked: boolean) => Promise<boolean>;
}) {
  const { id, onEditing, onResolved } = props;
  const detailId = useListDetailRegionId();
  const { showToast } = useToast();
  const onMissing = useRef(props.onMissing);
  onMissing.current = props.onPrepared ? undefined : props.onMissing;
  const [details, setDetails] = useState<NeedsYouDetails | null>(null);
  const [loaded, setLoaded] = useState(false);
  const rememberHint = useId();
  const [allSitesCountry, setAllSitesCountry] = useState<string | null>(null);
  const [draft, setDraft] = useState<WorkbenchDraft>({
    answer: "",
    remember: false,
    revision: 0,
  });
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A stale browser-reconnect error clears once the pinned browser is back.
  useClearBrowserReconnectError(error, setError);
  useClearBrowserReconnectError(status, setStatus);
  const [fileKind, setFileKind] = useState<CandidateAssetKind>("other");
  const [roleId, setRoleId] = useState<number | null>(null);
  const latest = useRef(draft);
  const unsaved = useRef(false);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saves = useRef(Promise.resolve());
  const live = useRef(true);
  const conflict = useRef(false);
  // The commit itself can notify this pane that its question has gone.
  // Keep the submitted draft visible while the next editor is prepared.
  const answering = useRef(false);
  const [answered, setAnswered] = useState(false);

  useEffect(() => {
    live.current = true;
    void window.nestor.needsYou
      .run("get_need", { id })
      .then((value) => {
        if (!live.current) return;
        if (!value) onMissing.current?.(id);
        setDetails(value);
        setFileKind(value?.task.askReason?.selectedDocument?.kind ?? "other");
        const restored = value?.draft ?? {
          answer: "",
          remember: false,
          revision: 0,
        };
        latest.current = restored;
        const savedIds = value?.draft?.workbench?.applicationIds;
        setRoleId(
          savedIds?.length === 1
            ? savedIds[0]!
            : (props.forApplicationId ??
                (value?.applications.length === 1
                  ? value.applications[0]!.id
                  : null)),
        );
        setDraft(restored);
        setLoaded(true);
      })
      .catch((reason) => {
        if (live.current) {
          setError(describeError(reason));
          setLoaded(true);
        }
      });
    return () => {
      live.current = false;
    };
  }, [id, props.forApplicationId]);

  // Access steps and a question's native format can change while it is open.
  // Refresh the question metadata, retaining the editor's own unsaved draft.
  const accessTask = details?.task.kind !== "question" && !!details;
  useEffect(() => {
    if (!loaded) return;
    let live = true;
    const unsubscribe = window.nestor.jobs.onChange((change) => {
      if (!changesApplicationStatus(change) || answering.current) return;
      void window.nestor.needsYou
        .run("get_need", { id })
        .then((value) => {
          if (live && !answering.current)
            setDetails((previous) =>
              !accessTask && previous && value
                ? {
                    ...previous,
                    task: value.task,
                    applications: value.applications,
                  }
                : value,
            );
        })
        .catch(() => undefined);
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [id, accessTask, loaded]);

  function saveDraft() {
    if (pending.current) clearTimeout(pending.current);
    pending.current = null;
    const attempt = saves.current.then(async () => {
      if (conflict.current)
        throw new Error("Reopen this question to read the saved draft.");
      const value = latest.current;
      const result = await window.nestor.needsYou.run("save_need_draft", {
        id,
        ...value,
      });
      if (!result.saved) {
        conflict.current = true;
        throw new Error(
          "This answer changed in another window. Reopen the question to read the saved draft.",
        );
      }
      if (latest.current === value) unsaved.current = false;
      latest.current = { ...latest.current, revision: result.revision };
    });
    saves.current = attempt.catch((reason) => {
      if (live.current) setError(describeError(reason));
    });
    return attempt;
  }
  const saveRef = useRef(saveDraft);
  saveRef.current = saveDraft;
  useEffect(() => {
    const flush = () => {
      if (pending.current) void saveRef.current().catch(() => undefined);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  function edit(value: Partial<WorkbenchDraft>) {
    unsaved.current = true;
    latest.current = { ...latest.current, ...value };
    setDraft(latest.current);
    onEditing(true);
    if (pending.current) clearTimeout(pending.current);
    pending.current = setTimeout(
      () => void saveDraft().catch(() => undefined),
      350,
    );
  }
  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await action();
    } catch (reason) {
      answering.current = false;
      setError(describeError(reason));
    } finally {
      if (live.current && !answering.current) setBusy(false);
    }
  }
  const country = details ? reusableAnswerCountry(details.task) : null;
  // A direct link from one job is scoped to that job. The same task opened
  // from the inbox still offers the usual shared and reusable answer.
  const linkedRole = props.forApplicationId;
  const sharedQuestion =
    linkedRole != null &&
    details?.task.kind === "question" &&
    details.applications.length > 1;
  const linkedRoleFinished =
    linkedRole != null &&
    details?.task.kind === "question" &&
    !details.applications.some((row) => row.id === linkedRole);
  const perApplication =
    !!details?.task &&
    (sharedQuestion ||
      country === null ||
      details.task.answerScope === "employer" ||
      details.task.input === "file" ||
      isUploadRepairPrompt(details.task.prompt) ||
      isStepHandoverPrompt(details.task.prompt) ||
      isEligibilityConflictConfirmKey(details.task.key));
  const byRole =
    perApplication &&
    details?.task.kind === "question" &&
    (details.task.input === "file" ||
      isStepHandoverPrompt(details.task.prompt) ||
      sharedQuestion ||
      !draft.workbench);
  const role = byRole
    ? details?.applications.find((app) => app.id === roleId)
    : undefined;
  const needsRole = byRole && !role;
  const roleDraft = role
    ? {
        remember: false,
        workbench: {
          applicationIds: [role.id],
          taskIds: [id],
          profileTarget: null,
        },
      }
    : {};
  const pageRoles = role ? [role] : [];
  const allSites = !!country && allSitesCountry === country;
  const reuseScope = [
    !allSites && details?.task.scope.siteOrigin
      ? siteHost(details.task.scope.siteOrigin)
      : "all sites",
    country,
  ]
    .filter(Boolean)
    .join(" · ");
  async function answer() {
    if (needsRole || !details) return;
    await saveDraft();
    const { workbench, remember, revision, answer: text } = latest.current;
    const { task, applications } = details;
    const always =
      text === ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER
        ? task.eligibilityContinuation
        : undefined;
    // A Workbench draft already has a destination. Ordinary items start
    // with just the displayed roles, even when they span several employers.
    const selected =
      always?.applicationIds ??
      (workbench && !remember
        ? workbench.applicationIds
        : role
          ? [role.id]
          : undefined);
    const scope = selected
      ? "employer"
      : !remember
        ? "listed"
        : workbench || allSites
          ? "global"
          : "remember";
    answering.current = true;
    const result = await window.nestor.needsYou.triage(
      "answer_needs_you_group",
      {
        taskIds: workbench?.taskIds ?? [id],
        answer: text,
        draftRevision: revision,
        answerScope: scope,
        ...(scope === "global"
          ? { profileTarget: workbench?.profileTarget ?? null }
          : scope === "listed"
            ? { applicationIds: applications.map((row) => row.id) }
            : selected
              ? { applicationIds: selected }
              : {}),
      },
    );
    const roles = applications.filter(
      (row) => !selected || selected.includes(row.id),
    );
    const receipt = always ? eligibilityAlwaysToast(result.resolved) : null;
    const confirmation = isEligibilityConflictConfirmKey(task.key);
    const skipped = confirmation && text === ELIGIBILITY_CONFLICT_SKIP_ANSWER;
    const title =
      receipt?.title ??
      (confirmation
        ? skipped
          ? "Skipped this job."
          : "Confirmed for this job."
        : [
            `Answered ${plural(result.resolved, "item", "items")}.`,
            result.queued
              ? `${plural(result.queued, "application queued", "applications queued")}.`
              : "",
            result.rechecking
              ? `Scheduled ${plural(result.rechecking, "application", "applications")} for another check.`
              : "",
            result.leftOpen.length
              ? `This answer didn’t cover ${plural(result.leftOpen.length, "item", "items")}.`
              : "",
          ]
            .filter(Boolean)
            .join(" "));
    const destination = workbench
      ? draftDestination(latest.current, details)
      : scope === "listed" || selected
        ? `For ${plural(roles.length, "role", "roles")} only.`
        : `Saved for ${reuseScope}.`;
    setAnswered(true);
    onResolved(id, title, {
      roles: skipped ? [] : roles,
      result,
      answered: { question: shortItem(task), value: text },
      description:
        receipt?.description ??
        [shortItem(task), destination].filter(Boolean).join(" · "),
    });
  }
  const task = details?.task;
  const savedRoles = details?.draft?.workbench?.applicationIds;
  const hasSharedDraft =
    sharedQuestion &&
    !!details.draft?.answer.trim() &&
    (details.draft.remember ||
      !savedRoles ||
      savedRoles.length !== 1 ||
      (details.draft.workbench?.taskIds?.length ?? 0) > 1);
  const openedForAnotherRole =
    props.forApplicationId &&
    savedRoles?.length &&
    !details?.draft?.remember &&
    details?.draft?.answer.trim() &&
    !savedRoles.includes(props.forApplicationId);
  const { checks } = useWorkThrough();
  const single =
    details && !task?.source && details.applications.length === 1
      ? details.applications[0]!
      : null;
  const record = useWaitingApplication(single);
  // Only automatic transitions wait for the progress and lead line.
  // A slow auxiliary read must not block the next answer.
  const preparing = !!props.onPrepared;
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!preparing) return;
    const timer = setTimeout(() => setExpired(true), HOLD_MS);
    return () => clearTimeout(timer);
  }, [preparing]);
  const available =
    !!task && (task.kind !== "question" || !!details.applications.length);
  const waiting =
    !loaded ||
    (available &&
      !expired &&
      (props.pendingProgress || (!!single && record === undefined)));
  useLayoutEffect(() => {
    if (waiting || !props.onPrepared) return;
    if (error) showToast({ title: error, tone: "warning" });
    props.onPrepared(available);
  }, [waiting, available, error, showToast, props.onPrepared]);
  const formUrl = task ? captchaFormUrl(task, record) : null;
  /** Opens the waiting page in Nestor's browser; a run under way owns it. */
  async function openInNestor(blocked: boolean) {
    if (
      await window.nestor.needsYou.run(
        "open_need",
        blocked ? { id, browser: "nestor" } : { id },
      )
    )
      return;
    // A run already under way owns its page; it comes back here only if the
    // site still needs the person.
    const now = await window.nestor.needsYou.run("get_need", { id });
    if (!now) {
      onResolved(id, "The browser step is complete. Applications continue.");
    } else if (
      now.applications.some((application) =>
        ["queued", "running"].includes(application.state),
      )
    ) {
      setStatus(
        "Job Finder is opening or working on this application. You can open its tab once it is ready.",
      );
    } else {
      throw new Error("This application tab could not be opened. Try again.");
    }
  }
  /** The person finished it in their own browser and says how it went. */
  async function settle(applicationId: number, sent: boolean) {
    const done = await window.nestor.jobFinder.reportApplicationSend({
      id: applicationId,
      sent,
    });
    if (!done)
      throw new Error(
        "This application had already moved on. Check it in Applications.",
      );
    onResolved(
      id,
      sent
        ? "Moved to Applied."
        : "Marked as not sent. Apply won't send it again by itself.",
    );
  }
  // The list promotes this same keyed editor once its first paint is ready.
  if (props.onPrepared) return null;
  // Save and continue sits in its own bar under the scrolling content, a
  // sibling rather than a sticky child, so no text can run beneath it.
  const answerForm =
    loaded &&
    available &&
    task?.kind === "question" &&
    !linkedRoleFinished &&
    !hasSharedDraft &&
    !openedForAnotherRole &&
    !task.source &&
    !isStepHandoverPrompt(task.prompt) &&
    (task.input !== "file" || !!draft.answer);
  return (
    <section
      id={detailId}
      inert={busy}
      aria-label="Task details"
      aria-busy={!loaded || busy}
      data-toast-keep-clear={task?.kind === "question" || undefined}
      data-needs-detail-id={task?.id}
      className="surface-panel-shell flex min-h-0 min-w-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)"
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-4" data-task-pane-scroll>
      {!loaded ? (
        <p role="status">Loading question…</p>
      ) : !task || (task.kind === "question" && !details.applications.length) ? (
        <p>This item is no longer waiting for you.</p>
      ) : linkedRoleFinished ? (
        <div className="grid gap-3 text-sm">
          <p>This application is no longer waiting for this answer.</p>
          <TextLink asChild>
            <Link to={itemDetailsRoute(id)}>See who still needs an answer</Link>
          </TextLink>
        </div>
      ) : hasSharedDraft ? (
        <div className="grid gap-3 text-sm">
          <p>
            This question already has a draft for more than one role. Review it
            before continuing.
          </p>
          <TextLink asChild>
            <Link to={itemDetailsRoute(id)}>Review saved selection</Link>
          </TextLink>
        </div>
      ) : openedForAnotherRole ? (
        <div className="grid gap-3 text-sm">
          <h2 className="font-medium">{handoffText(task.prompt, null)}</h2>
          <p>
            This request is shared. You have an unfinished{" "}
            {task.input === "file" ? "file selection" : "answer"} for another
            application. Finish or clear it before answering here.
          </p>
          <TextLink asChild>
            <Link to={itemDetailsRoute(id)}>Review saved selection</Link>
          </TextLink>
        </div>
      ) : task.source ? (
        <SourceNeedPane
          check={siteCheck(checks, [task.id])}
          host={siteHost(task.source.url)}
          prompt={task.prompt}
          site={{
            id: task.id,
            kind: "site",
            siteKind: task.kind === "captcha" ? "captcha" : "sign_in",
            label: task.source.label,
            taskIds: [task.id],
            sources: [{ id: task.source.id, url: task.source.url }],
          }}
        />
      ) : (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 [&>*]:min-w-0 [&>button]:justify-self-start">
          <div className="grid gap-1">
            <ActionNeededLine
              line={taskActionLine(details, record)}
              parked={!!task.parkedAt}
            />
          </div>
          {task.kind === "question" ? (
            // The question is the pane's title; the job it is for and why
            // it was asked sit under it, quieter.
            <header className="grid gap-1.5" data-needs-question-header>
              <h2 className="text-(length:--text-heading-3) font-semibold text-(--text-headline) break-words [overflow-wrap:anywhere]">
                {handoffText(task.prompt, record)}
              </h2>
              <p className="text-sm text-foreground-soft">
                {formatApplications(role ? [role] : details.applications)}
              </p>
              {task.askReason ? (
                <div className="mt-1 grid gap-1 text-sm" data-needs-ask-reason>
                  <p className="max-w-prose text-foreground-soft">
                    <span className="font-medium text-foreground">
                      Why you are asked:{" "}
                    </span>
                    {task.askReason.check === "pay_permission"
                      ? task.askReason.detail
                      : task.askReason.check === "question_classification"
                        ? "Nestor could not read this question, so it could not check your profile or saved answers."
                        : task.askReason.check === "step_not_confirmed"
                          ? "Nestor pressed this step's button once, but the form did not show the next step."
                          : task.askReason.check === "step_handover"
                            ? "Nestor could not prove this button only moves the form to its next step, so pressing it is yours."
                            : task.askReason.check ===
                                "eligibility_conflict_confirmation"
                              ? "A job requirement conflicts with your profile. “Ask for each job” was on when Nestor paused this application. Changing the setting later leaves this decision open."
                              : ASK_REASON_LEAD[task.askReason.kind]}
                  </p>
                  {task.askReason.detail &&
                  task.askReason.check !== "pay_permission" ? (
                    <Disclosure summary="What Nestor saw">
                      <p className="max-w-prose break-words px-2 pb-1 text-foreground-soft">
                        {handoffText(task.askReason.detail, record)}
                      </p>
                    </Disclosure>
                  ) : null}
                </div>
              ) : null}
            </header>
          ) : (
            <div className="text-sm text-foreground-soft">
              {details.applications.map((application) => (
                <p key={application.id}>
                  {application.title} · {application.company}
                  {application.location ? ` · ${application.location}` : ""}
                </p>
              ))}
            </div>
          )}
          {byRole && (details.applications.length > 1 || !role) ? (
            <label className="grid gap-2 text-sm">
              Role
              <select
                value={role?.id ?? ""}
                disabled={busy || (!!draft.answer.trim() && !!draft.workbench)}
                onChange={(event) =>
                  setRoleId(Number(event.target.value) || null)
                }
                className="h-10 min-w-0 max-w-full rounded-(--radius-field) border border-(--field-border) bg-(--field) px-3"
              >
                <option value="">Choose an application</option>
                {details.applications.map((app) => (
                  <option key={app.id} value={app.id}>
                    {[app.company, app.title, app.location, "#" + app.id]
                      .filter(Boolean)
                      .join(" · ")}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {sharedQuestion &&
          role &&
          task.input !== "file" &&
          !isStepHandoverPrompt(task.prompt) &&
          !isUploadRepairPrompt(task.prompt) &&
          !draft.answer.trim() ? (
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              <TextLink asChild>
                <Link to={applicationStepsRoute(role.id)}>
                  Choose more roles
                </Link>
              </TextLink>
              {country !== null && task.answerScope !== "employer" ? (
                <TextLink asChild>
                  <Link to={itemDetailsRoute(id)}>
                    Answer for all waiting roles
                  </Link>
                </TextLink>
              ) : null}
            </div>
          ) : null}
          {task.kind === "question" && isStepHandoverPrompt(task.prompt) ? (
            <div className="grid gap-3 [&>button]:justify-self-start">
              <p className="max-w-prose text-sm text-foreground-soft">
                Open the application and check where the form is now. If the
                step is still waiting, complete it there. Then return here to
                continue.
              </p>
              {pageRoles.map((application) => (
                <Button
                  key={application.id}
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      if (
                        !(await openPreparedApplication(
                          application.id,
                          showToast,
                        ))
                      )
                        throw new Error(
                          "The form could not be opened. Try opening it again from Applications.",
                        );
                    })
                  }
                >
                  Open application
                </Button>
              ))}
              <Button
                disabled={busy || needsRole}
                onClick={() =>
                  void act(async () => {
                    edit({
                      answer: STEP_PRESSED_ANSWER,
                      remember: false,
                      ...(details.applications.length > 1 ? roleDraft : {}),
                    });
                    await answer();
                  })
                }
              >
                I pressed it, continue
              </Button>
            </div>
          ) : task.kind === "question" ? (
            <>
              {task.input === "file" ? (
                <div className="grid gap-3 [&>button]:justify-self-start">
                  {task.askReason?.selectedDocument ? (
                    <p className="text-sm text-foreground-soft">
                      Attempted{" "}
                      {task.askReason.selectedDocument.kind === "resume"
                        ? "resume/CV"
                        : "document"}
                      : {task.askReason.selectedDocument.label} (
                      {task.askReason.selectedDocument.fileName})
                    </p>
                  ) : null}
                  <p className="text-sm text-foreground-soft">
                    Choose a file here or open the application to attach it on
                    the site. Your other answers are kept.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    {pageRoles.map((application) => (
                      <Button
                        key={application.id}
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          void act(async () => {
                            if (
                              !(await openPreparedApplication(
                                application.id,
                                showToast,
                              ))
                            )
                              throw new Error(
                                "The form could not be opened. Try opening it again from Applications.",
                              );
                          })
                        }
                      >
                        Open application
                      </Button>
                    ))}
                    {isUploadRepairPrompt(task.prompt) ? (
                      <Button
                        variant="outline"
                        disabled={busy || needsRole}
                        onClick={() =>
                          void act(async () => {
                            // The site's word was wrong or stale: the person
                            // sees the file on the page and says so.
                            edit({
                              answer: UPLOAD_ATTACHED_ANSWER,
                              remember: false,
                              ...(details.applications.length > 1
                                ? roleDraft
                                : {}),
                            });
                            await answer();
                          })
                        }
                      >
                        It's attached on the site
                      </Button>
                    ) : null}
                  </div>
                  {!draft.answer ? (
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="grid flex-auto gap-2 text-sm">
                        File type
                        <select
                          disabled={busy}
                          value={fileKind}
                          onChange={(event) =>
                            setFileKind(
                              event.target.value as CandidateAssetKind,
                            )
                          }
                          className="h-10 min-w-0 rounded-(--radius-field) border border-(--field-border) bg-(--field) px-3 text-sm"
                        >
                          {(
                            [
                              ["other", "Other document"],
                              ["resume", "Resume / CV"],
                              ["cover_letter", "Cover letter"],
                              ["work_sample", "Work sample"],
                              ["portfolio", "Portfolio"],
                              ["certificate", "Certificate"],
                              ["transcript", "Transcript"],
                              ["image", "Image"],
                            ] as const
                          ).map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <Button
                        disabled={busy || needsRole}
                        size="field"
                        onClick={() =>
                          void act(async () => {
                            if (!role) return;
                            const result =
                              await window.nestor.jobFinder.importCandidateAsset(
                                {
                                  kind: fileKind,
                                  consentScope: "job_application_attachment",
                                  forJob: {
                                    jobId: String(role.jobId),
                                    title: role.title,
                                    company: role.company,
                                  },
                                },
                              );
                            if (result.status === "imported")
                              edit({
                                ...roleDraft,
                                answer: `Use ${result.asset.originalName} (saved file ${result.asset.id}).`,
                              });
                          })
                        }
                      >
                        Choose a file
                      </Button>
                    </div>
                  ) : null}
                  {draft.answer ? (
                    <div className="flex flex-wrap gap-2 text-sm">
                      <p className="min-w-0 break-words">
                        {draft.answer.replace(/ \(saved file .*\)\.$/u, "")}
                      </p>
                      <button
                        type="button"
                        className="underline"
                        disabled={busy}
                        onClick={() =>
                          edit({
                            answer: "",
                            remember: false,
                            workbench: {
                              applicationIds: [],
                              profileTarget: null,
                            },
                          })
                        }
                      >
                        Clear selection
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : (
                <>
                  <PriorDecisions
                    decisions={details.priorDecisions}
                    disabled={busy || needsRole}
                    onUse={(answer) =>
                      edit({
                        answer,
                        ...(details.applications.length > 1 && role
                          ? roleDraft
                          : {}),
                      })
                    }
                    question={task}
                  />
                  <AnswerField
                    disabled={busy || needsRole}
                    labelHidden
                    onChange={(answer) =>
                      edit({
                        answer,
                        ...(details.applications.length > 1 && role
                          ? roleDraft
                          : {}),
                      })
                    }
                    question={task}
                    value={draft.answer}
                  />
                </>
              )}
              {task.input !== "file" &&
              draft.workbench &&
              draft.answer.trim() ? (
                <p className="text-xs text-foreground-muted">
                  {draftDestination(draft, details)} Change who gets this answer
                  in Workbench.
                </p>
              ) : perApplication ? (
                <p className="text-xs text-foreground-muted">
                  {isEligibilityConflictConfirmKey(task.key)
                    ? eligibilityScopeLine(task)
                    : task.answerScope === "employer" &&
                        task.input !== "file" &&
                        !isStepHandoverPrompt(task.prompt)
                      ? EMPLOYER_ANSWER_SCOPE
                      : "This is for this application only. Nothing is saved for other forms."}
                </p>
              ) : (
                <>
                  {details.draft?.answer ? (
                    <p className="text-sm text-foreground-soft">
                      Review this draft answer before saving. You can change it
                      here.
                    </p>
                  ) : null}
                  <label className="flex items-start gap-2.5 text-sm">
                    <Checkbox
                      // Named by the short line; the longer one describes it.
                      aria-describedby={rememberHint}
                      checked={draft.remember}
                      className="translate-y-0.5"
                      onCheckedChange={(value) =>
                        edit({ remember: value === true })
                      }
                      disabled={busy}
                    />
                    <span className="grid gap-0.5">
                      <span className="font-medium text-foreground">
                        Remember for matching questions
                      </span>
                      <span
                        aria-hidden="true"
                        className="text-xs text-foreground-muted"
                        id={rememberHint}
                      >
                        Saves for {reuseScope}. Matching open questions can be
                        answered now, even if their options differ.
                      </span>
                    </span>
                  </label>
                  {draft.remember && country && task.scope.siteOrigin ? (
                    <label className="grid gap-1 text-sm">
                      Where to reuse this answer
                      <select
                        className="h-10 rounded-(--radius-field) border border-(--field-border) bg-(--field) px-2"
                        disabled={busy}
                        value={allSitesCountry === country ? "global" : "site"}
                        onChange={(event) =>
                          setAllSitesCountry(
                            event.target.value === "global" ? country : null,
                          )
                        }
                      >
                        <option value="site">This site only · {country}</option>
                        <option value="global">Every site · {country}</option>
                      </select>
                    </label>
                  ) : null}
                  <p className="text-xs text-foreground-muted">
                    {draft.remember
                      ? `For ${plural(details.applications.length, "listed role", "listed roles")} and matching questions.`
                      : `Only for ${plural(details.applications.length, "listed role", "listed roles")}. Nothing is saved for reuse.`}
                  </p>
                </>
              )}
              {draft.remember && draft.answer.trim() && !perApplication ? (
                <MatchingRoles
                  details={details}
                  draft={draft}
                  allSites={!!draft.workbench || allSites}
                />
              ) : null}
            </>
          ) : task.blockedUrl ? (
            <>
              <h2 className="font-medium">Finish it in your own browser</h2>
              <p className="whitespace-pre-wrap break-words text-sm text-foreground-soft [overflow-wrap:anywhere]">
                {handoffText(task.prompt, record)}
              </p>
              <OwnBrowserFinish
                blockedUrl={task.blockedUrl}
                disabled={busy}
                onOpen={(browser) =>
                  void act(async () => {
                    if (browser === "nestor") return openInNestor(true);
                    if (
                      !(await window.nestor.needsYou.run("open_need", { id }))
                    )
                      throw new Error("This job link could not be opened.");
                  })
                }
                onSettle={
                  single
                    ? (sent) => void act(() => settle(single.id, sent))
                    : null
                }
                record={single ? record : null}
              />
            </>
          ) : (
            <>
              <h2 className="font-medium">
                {task.kind === "sign_in"
                  ? "Sign in to continue"
                  : task.kind === "captcha"
                    ? "Complete the CAPTCHA"
                    : task.kind === "other"
                      ? "Continue on the site"
                      : "Complete verification"}
              </h2>
              {task.prompt.trim() ? (
                <p className="whitespace-pre-wrap break-words text-sm text-foreground-soft [overflow-wrap:anywhere]">
                  {handoffText(task.prompt, record)}
                </p>
              ) : null}
              {task.kind !== "other" ? (
                <p className="text-sm text-foreground-muted">
                  {task.kind === "captcha"
                    ? "Open the application in Nestor’s browser to complete the CAPTCHA, then press Check again."
                    : "Finish this step in the browser. Waiting applications continue automatically once their pages are accessible."}
                </p>
              ) : null}
              {task.kind === "captcha" && formUrl ? (
                <div
                  className="grid min-w-0 gap-1.5 rounded-(--radius-field) border border-(--surface-panel-border) px-3 py-2.5"
                  data-captcha-form-url
                >
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground-soft">
                      Employer form URL
                    </span>
                    <CopyButton
                      accessibleName="employer form URL"
                      disabled={busy}
                      label="Copy"
                      size="xs"
                      text={formUrl}
                      variant="outline"
                    />
                  </div>
                  <TextLink
                    className="min-w-0 break-all text-left text-sm [overflow-wrap:anywhere]"
                    data-captcha-form-link={formUrl}
                    disabled={busy}
                    onClick={() => void act(() => openInNestor(false))}
                    title="Open the application in Nestor’s browser"
                  >
                    {formUrl}
                  </TextLink>
                </div>
              ) : task.scope.siteOrigin ? (
                <p className="break-all text-sm">{task.scope.siteOrigin}</p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={busy}
                  onClick={() => void act(() => openInNestor(false))}
                >
                  {task.kind === "other" ? "Open in Nestor" : "Open in browser"}
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      if (
                        await window.nestor.needsYou.run("check_need", { id })
                      )
                        onResolved(
                          id,
                          "The browser step is complete. Applications continue.",
                        );
                      else {
                        const now = await window.nestor.needsYou.run(
                          "get_need",
                          {
                            id,
                          },
                        );
                        if (!now)
                          onResolved(
                            id,
                            "The browser step is complete. Applications continue.",
                          );
                        else
                          setStatus(
                            now.checkPending ||
                              now.applications.some((application) =>
                                ["queued", "running"].includes(
                                  application.state,
                                ),
                              )
                              ? task.kind === "other"
                                ? "Job Finder is checking where the application can continue."
                                : task.kind === "sign_in"
                                  ? "Job Finder is checking the application with your browser sign-in. This item stays until access is confirmed."
                                  : "Job Finder is checking the application page. This item stays until verification is complete."
                              : "The page is still waiting. Finish the browser step, then check again.",
                          );
                      }
                    })
                  }
                >
                  {CONFIRM_STEP_DONE_ACTION}
                </Button>
              </div>
              {single && record && (task.kind === "captcha" || task.kind === "other") &&
              (record.handoffStep || record.reviewCard?.answers.length || record.reviewCard?.letter ||
                record.resumeFilePath || record.reviewCard?.attachments.length) ? (
                <Disclosure summary="Answer sheet and resume">
                  <OwnBrowserFinish
                    resourcesOnly
                    record={record}
                    disabled={busy}
                    onOpen={() => void act(() => openInNestor(false))}
                    onSettle={null}
                  />
                </Disclosure>
              ) : null}
            </>
          )}
          {details.applications.length > 1 ? (
            <Disclosure
              summary={`Progress and send status for ${details.applications.length} applications`}
            >
              <ul className="grid gap-2 px-2 pb-2 text-sm">
                {details.applications.map((application) => (
                  <li key={application.id} className="break-words">
                    <TextLink asChild>
                      <Link
                        to={`/job-finder/applications?jobId=${application.jobId}`}
                      >
                        {application.title} at {application.company}
                        {application.location
                          ? ` · ${application.location}`
                          : ""}
                      </Link>
                    </TextLink>
                  </li>
                ))}
              </ul>
            </Disclosure>
          ) : null}
          {props.onPark ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-foreground-soft">
              <span className="min-w-44 flex-1">
                {task.parkedAt
                  ? details.applications.length > 1
                    ? `These ${details.applications.length} applications are waiting. Other roles can continue.`
                    : "This application stays here while other roles can continue."
                  : details.applications.length > 1
                    ? `Parking sets this aside for all ${details.applications.length} applications.`
                    : "You can set this aside and keep your progress."}
              </span>
              <Button
                disabled={busy}
                size="toolbar"
                variant="outline"
                onClick={() =>
                  void act(async () => {
                    // Persist any pending text before changing the task in both views.
                    await saves.current;
                    if (unsaved.current) await saveDraft();
                    if (!live.current) return;
                    const changed = await props.onPark?.(id, !task.parkedAt);
                    if (changed && live.current) onEditing(false);
                  })
                }
              >
                {task.parkedAt ? "Unpark" : "Park for later"}
              </Button>
            </div>
          ) : null}
        </div>
      )}
      {status ? (
        <p role="status" className="mt-4 text-sm text-foreground-soft">
          {status}
        </p>
      ) : null}
      {error ? (
        <div className="mt-4 grid gap-3">
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
          {conflict.current ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const value = await window.nestor.needsYou.run("get_need", {
                    id,
                  });
                  const restored = value?.draft ?? {
                    answer: "",
                    remember: false,
                    revision: 0,
                  };
                  latest.current = restored;
                  setDraft(restored);
                  setDetails(value);
                  conflict.current = false;
                  unsaved.current = false;
                  onEditing(false);
                })
              }
            >
              Reload saved draft
            </Button>
          ) : null}
        </div>
      ) : null}
      </div>
      {/* The pane's one way forward, so it is the filled action, pinned
          at the card's bottom edge. */}
      {answerForm && task?.kind === "question" ? (
        <div
          className="shrink-0 border-t border-(--surface-panel-border) bg-(--surface-panel-shell) px-5 py-2.5"
          data-task-pane-footer
        >
          <Button
            disabled={busy || needsRole || !draft.answer.trim()}
            onClick={() => void act(answer)}
            variant="primary"
          >
            {busy
              ? answered ? "Saved" : "Saving…"
              : task.eligibilityContinuation &&
                  draft.answer === ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER
                ? eligibilityOption(task, draft.answer)
                : "Save and continue"}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
