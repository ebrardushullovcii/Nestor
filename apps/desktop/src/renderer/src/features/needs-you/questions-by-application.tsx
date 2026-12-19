import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useImperativeHandle,
  type Ref,
} from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  isStepHandoverPrompt,
  isUploadRepairPrompt,
  isRoleAnswerDraft,
  reusableAnswerCountry,
  waitingQuestionKey,
  type NeedsYouTriage,
  type NeedsYouTriageItem,
  type WaitingQuestion,
  type WorkbenchDraft,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { Input } from "@renderer/components/ui/input";
import { Checkbox } from "@renderer/components/ui/checkbox";
import {
  AnswerProgress,
  type AnswerFollowUp,
  type AnswerRecipient,
} from "./answer-progress";
import { plainText } from "./handoff-text";
import { InlineAnswer } from "./inline-answer";
import { OtherRecipients } from "./other-recipients";
import { describeError } from "./task-pane";
import {
  applicationStepsRoute,
  briefText,
  distinctRoleLabels,
  itemDetailsRoute,
  plural,
  STEP_TITLE,
} from "./triage-format";
import { CARD_CLASS } from "./triage-cards";
import { runTriage, useUndoableAction } from "./use-triage";
import { useWorkbenchDraft } from "./use-workbench-draft";

type Field = {
  question: WaitingQuestion;
  linked: WaitingQuestion[];
  draft?: WorkbenchDraft;
  held: boolean;
  rememberCountry: string | null;
};
type Role = AnswerRecipient & {
  location: string;
  fields: Field[];
  steps: NeedsYouTriageItem[];
};

function waitingRoles(triage: NeedsYouTriage, questions: WaitingQuestion[]) {
  const roles = new Map<number, Role>();
  function add(app: NeedsYouTriageItem["applications"][number]) {
    let row = roles.get(app.id);
    if (!row) {
      row = { ...app, fields: [], steps: [] };
      roles.set(row.id, row);
    }
    return row;
  }

  // A group lists the union of its employers. Only the live field links
  // identify which particular application asked each question.
  const drafts = new Map<number, WorkbenchDraft>();
  const linked = new Map<number, WaitingQuestion[]>();
  const portable = new Set<number>();
  for (const { lead, draft, taskIds, suggestedScope } of triage.answerOnce) {
    if (draft) drafts.set(lead.id, draft);
    if (suggestedScope === "global") {
      for (const id of taskIds) portable.add(id);
    }
  }
  for (const { task, draft } of triage.writeUpload)
    if (draft) drafts.set(task.id, draft);
  for (const question of questions) {
    let siblings = linked.get(question.taskId);
    if (!siblings) linked.set(question.taskId, (siblings = []));
    siblings.push(question);
    const draft = drafts.get(question.taskId);
    const mine = draft && isRoleAnswerDraft(draft, question);
    add({
      id: question.applicationId,
      jobId: question.jobId,
      title: question.title,
      company: question.company,
      location: question.location,
    }).fields.push({
      question,
      linked: siblings,
      held: question.hasDraft && !mine,
      rememberCountry: portable.has(question.taskId)
        ? reusableAnswerCountry(question)
        : null,
      ...(draft && (mine || !draft.answer.trim()) ? { draft } : {}),
    });
  }
  for (const item of [
    ...triage.onPage.flatMap((group) => group.items),
    ...triage.writeUpload.filter(
      ({ task }) =>
        task.input === "file" ||
        isStepHandoverPrompt(task.prompt) ||
        isUploadRepairPrompt(task.prompt),
    ),
    ...triage.parked,
  ]) {
    if (!item.closed)
      for (const app of item.applications) add(app).steps.push(item);
  }
  const open = (r: Role) => r.fields.length + r.steps.length;
  const unfinished = (r: Role) =>
    r.fields.some((field) => field.draft?.answer.trim());
  const actionable = (r: Role) =>
    r.fields.some((field) => !field.held) ||
    r.steps.some((s) => !s.task.parkedAt);
  return [...roles.values()].sort(
    (a, b) =>
      Number(unfinished(b)) - Number(unfinished(a)) ||
      Number(actionable(b)) - Number(actionable(a)) ||
      open(a) - open(b) ||
      a.company.localeCompare(b.company) ||
      a.id - b.id,
  );
}

/** Other waiting roles linked to one of this role's questions: an answer
 * here can continue them too when the person selects them. */
function sharingRoles(role: Role): Set<number> {
  return new Set(
    role.fields.flatMap((field) =>
      field.linked
        .map((row) => row.applicationId)
        .filter((id) => id !== role.id),
    ),
  );
}

type Props = {
  triage: NeedsYouTriage;
  error: string | null;
  refresh: () => Promise<void>;
  followUp: AnswerFollowUp;
};

const indexPath = "/job-finder/actions?view=application";

export function QuestionsByApplication({
  triage,
  error,
  refresh,
  followUp,
}: Props) {
  const [params] = useSearchParams();
  const selected = Number(params.get("applicationId"));
  const navigate = useNavigate();
  const [filter, setFilter] = useState("");
  const [questions, setQuestions] = useState<WaitingQuestion[]>();
  const [failure, setFailure] = useState<string>();
  useEffect(() => {
    let current = true;
    void window.nestor.needsYou
      .run("read_need_questions", {})
      .then((rows) => {
        if (!current) return;
        setQuestions(rows);
        setFailure(undefined);
      })
      .catch((reason: unknown) => {
        if (current) setFailure(describeError(reason));
      });
    return () => {
      current = false;
    };
  }, [triage]);
  const roles = useMemo(
    () => waitingRoles(triage, questions ?? []),
    [triage, questions],
  );
  const role = roles.find((r) => r.id === selected);
  const query = filter.trim().toLowerCase();
  const visible = roles.filter((r) =>
    [r.company, r.title, r.location].join(" ").toLowerCase().includes(query),
  );
  const back = useCallback(() => {
    void navigate(indexPath, { replace: true });
    void refresh();
  }, [navigate, refresh]);
  return (
    <div data-needs-by-application className="grid min-w-0 gap-4 pb-16">
      <AnswerProgress
        recipients={followUp.recipients}
        compact={roles.length > 0}
        onDismiss={() => followUp.dismiss(followUp.recipients)}
        retained={followUp.retained}
      />
      {error || failure ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span>Couldn't refresh application steps. {error || failure}</span>
          <Button size="sm" variant="outline" onClick={() => void refresh()}>
            Try again
          </Button>
        </div>
      ) : null}
      {!questions ? (
        failure ? null : (
          <p role="status">Loading application steps…</p>
        )
      ) : selected ? (
        role ? (
          <RoleAnswers
            key={role.id}
            role={role}
            back={back}
            refresh={refresh}
            followUp={followUp}
          />
        ) : (
          <div className="grid justify-items-start gap-3">
            <p>This application has no steps here now.</p>
            <Button variant="outline" onClick={back}>
              All applications
            </Button>
            <Link className="underline" to="/job-finder/actions">
              Check Workbench
            </Link>
          </div>
        )
      ) : !roles.length ? (
        <p role="status">
          No applications waiting for answers or site steps.{" "}
          <Link className="underline" to="/job-finder/actions">
            Review other items in Workbench
          </Link>
        </p>
      ) : (
        <>
          <div className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold">
                {plural(roles.length, "application", "applications")}
              </h2>
              <span className="text-sm text-foreground-soft">
                Drafts first, then fewest steps
              </span>
            </div>
            <Input
              type="search"
              aria-label="Find an application"
              placeholder="Search company, role or location"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
          <ul
            aria-label="Waiting applications"
            className="grid min-w-0 divide-y divide-(--surface-panel-border)"
          >
            {visible.map((row) => {
              const parked = row.steps.filter(
                (step) => step.task.parkedAt,
              ).length;
              const other = row.steps.length - parked;
              const shared = sharingRoles(row).size;
              const description = [
                row.fields.some((f) => f.draft?.answer.trim()) && "Draft",
                row.fields.length > 0 &&
                  plural(row.fields.length, "question", "questions"),
                shared > 0 &&
                  `shared with ${plural(shared, "other role", "other roles")}`,
                other > 0 && plural(other, "step", "steps"),
                parked > 0 && `${parked} parked`,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <li key={row.id} className="min-w-0">
                  <button
                    type="button"
                    data-waiting-application={row.id}
                    className="flex w-full items-center justify-between gap-3 rounded-(--radius-field) px-2 py-3 text-left hover:bg-(--surface-panel-shell)"
                    onClick={() => void navigate(applicationStepsRoute(row.id))}
                  >
                    <span className="grid min-w-0 flex-1 gap-1 break-words">
                      <strong className="text-sm">
                        {row.company || row.title}
                      </strong>
                      <span className="text-sm text-foreground-soft">
                        {[row.company && row.title, row.location]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    <span className="shrink-0 whitespace-nowrap text-sm text-foreground-soft">
                      {description} ›
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {!visible.length ? (
            <p role="status">
              No matching applications.{" "}
              <button
                className="underline"
                type="button"
                onClick={() => setFilter("")}
              >
                Clear search
              </button>
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

type Flush = () => Promise<number>;
function AnswerField({
  field,
  disabled,
  onChange,
  chosen,
  onRecipients,
  remember,
  onRemember,
  saveRef,
}: {
  field: Field;
  disabled: boolean;
  onChange: (answer: string) => void;
  chosen: WaitingQuestion[];
  onRecipients: (rows: WaitingQuestion[]) => void;
  remember: boolean;
  onRemember: (checked: boolean) => void;
  saveRef: Ref<Flush>;
}) {
  const { question: q } = field;
  const draft = useWorkbenchDraft(q.taskId, field.draft, [q.taskId]);
  const others = [
    ...distinctRoleLabels(
      field.linked
        .filter((row) => row.applicationId !== q.applicationId)
        .map((row) => ({
          id: row.applicationId,
          parts: [row.company, row.title],
        })),
    ).values(),
  ];
  useImperativeHandle(saveRef, () => draft.flushRevision);
  const change = (value: string) => {
    draft.change(value, false, [q.applicationId], null);
    if (!value.trim()) {
      onRecipients([]);
      onRemember(false);
    }
    onChange(value);
  };
  return (
    <div className="grid min-w-0 gap-1.5 scroll-mb-20" onBlur={draft.persist}>
      <div className="flex items-start justify-between gap-2">
        <p className="break-words text-sm font-medium">{plainText(q.prompt)}</p>
        {draft.saved ? (
          <span
            className="ml-auto whitespace-nowrap text-xs text-foreground-soft"
            data-workbench-draft
          >
            Draft saved
          </span>
        ) : null}
        {draft.value ? (
          <button
            type="button"
            aria-label={`Clear ${q.prompt}`}
            disabled={disabled}
            className="text-sm text-foreground-soft underline"
            onClick={() => change("")}
          >
            Clear
          </button>
        ) : null}
      </div>
      {q.fieldPrompts
        .filter((text) => text !== q.prompt)
        .map((text) => (
          <p className="break-words text-sm text-foreground-soft" key={text}>
            {plainText(text)}
          </p>
        ))}
      {q.scope.country ? (
        <p className="text-sm text-foreground-soft">{q.scope.country}</p>
      ) : null}
      {q.askReason?.detail &&
      q.askReason.detail !== q.prompt &&
      !q.fieldPrompts.includes(q.askReason.detail) ? (
        <Disclosure summary="Why Nestor asked" summaryClassName="-ml-2">
          <p className="break-words text-sm text-foreground-soft">
            {plainText(q.askReason.detail)}
          </p>
        </Disclosure>
      ) : null}
      {!draft.value.trim() && others.length ? (
        <p
          className="break-words text-sm text-foreground-soft"
          data-shared-question={q.taskId}
        >
          {`Also waiting on this: ${others.join("; ")}. After you answer, you can choose them too.`}
        </p>
      ) : null}
      <InlineAnswer
        long="expand"
        question={q}
        value={draft.value}
        onChange={change}
        disabled={disabled}
      />
      {field.rememberCountry !== null ? (
        <label className="flex items-center gap-2 text-sm text-foreground-soft">
          <Checkbox
            aria-label={`Remember for matching questions: ${q.prompt}`}
            checked={remember}
            onCheckedChange={(checked) => onRemember(checked === true)}
            disabled={disabled}
          />
          Remember for matching questions{field.rememberCountry ? ` in ${field.rememberCountry}` : ""}
        </label>
      ) : null}
      {draft.saved ? null : draft.status}
      {draft.value.trim() && field.linked.length > 1 ? (
        <OtherRecipients
          question={q}
          others={field.linked.filter(
            (row) => row.applicationId !== q.applicationId,
          )}
          disabled={disabled}
          chosen={chosen}
          onChange={onRecipients}
        />
      ) : null}
    </div>
  );
}

function RoleAnswers({
  role,
  back,
  followUp,
  refresh,
}: Pick<Props, "followUp" | "refresh"> & { role: Role; back: () => void }) {
  // Keep the wording the person actually saw. The store compares this
  // snapshot with the live application again in the answer transaction.
  const [shown] = useState(role);
  const [values, setValues] = useState(
    () =>
      new Map(
        shown.fields.map((f) => [f.question.taskId, f.draft?.answer ?? ""]),
      ),
  );
  const flushes = useRef(new Map<number, Flush>());
  // Explicit additional destinations belong to this review only. Reloading a
  // private draft must never turn it into a shared answer.
  const [remembered, setRemembered] = useState(new Set<number>());
  const [destinations, setDestinations] = useState(
    new Map<number, WaitingQuestion[]>(),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const undoable = useUndoableAction(refresh, followUp.onUndo);
  const submit = shown.fields.filter(
    (f) => !f.held && values.get(f.question.taskId)?.trim(),
  );
  const complete = submit.length === shown.fields.length && !shown.steps.length;
  const roleCount = new Set([
    shown.id,
    ...submit.flatMap((f) =>
      (destinations.get(f.question.taskId) ?? []).map(
        (row) => row.applicationId,
      ),
    ),
  ]).size;
  const flushEdits = async () => {
    const revisions = new Map<number, number>();
    await Promise.all(
      [...flushes.current].map(async ([id, flush]) =>
        revisions.set(id, await flush()),
      ),
    );
    return revisions;
  };
  const leave = async () => {
    setBusy(true);
    try {
      await flushEdits();
      back();
    } catch (reason) {
      setError(describeError(reason));
      setBusy(false);
    }
  };
  const save = async () => {
    if (busy || !submit.length) return;
    setBusy(true);
    setError(undefined);
    try {
      const revisions = await flushEdits();
      const answers = submit.map(({ question, rememberCountry }) => {
        const alsoFor = destinations.get(question.taskId);
        return {
          question,
          answer: values.get(question.taskId)!,
          draftRevision: revisions.get(question.taskId)!,
          ...(alsoFor?.length ? { alsoFor } : {}),
          ...(rememberCountry !== null && remembered.has(question.taskId)
            ? { saveForFuture: true as const }
            : {}),
        };
      });
      const result = await undoable(
        () => runTriage("answer_reviewed_questions", { answers }),
        ({ saved, changed, queued }) =>
          changed.length
            ? {
                title: `${saved.length} saved. ${plural(changed.length, "question changed", "questions changed")}. Review the remaining steps.`,
                tone: "warning",
              }
            : [
                `Saved ${plural(answers.length, "answer", "answers")}.`,
                queued ? plural(queued, "application queued", "applications queued") + "." : "",
              ].filter(Boolean).join(" "),
      );
      if (!result) {
        setError("Couldn't save your answers. Check the fields and try again.");
        return;
      }
      if (result.saved.length) {
        const saved = new Set(result.saved),
          recipients = new Map<number, AnswerRecipient>();
        for (const { question, alsoFor } of answers) {
          for (const q of [question, ...(alsoFor ?? [])]) {
            if (saved.has(waitingQuestionKey(q)))
              recipients.set(q.applicationId, {
                id: q.applicationId,
                jobId: q.jobId,
                company: q.company,
                title: q.title,
              });
          }
        }
        followUp.setRecipients([...recipients.values()], result.undoId);
      }
      back();
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      aria-label="Application steps"
      data-application-steps={shown.id}
      className={CARD_CLASS}
    >
      <header className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void leave()}
        >
          All applications
        </Button>
        <div className="min-w-0 flex-[1_1_15rem]">
          <h2 className="break-words text-base font-semibold">
            {[shown.company, shown.title].filter(Boolean).join(" · ")}
          </h2>
          {shown.location ? (
            <p className="text-sm text-foreground-soft">{shown.location}</p>
          ) : null}
        </div>
        <Link
          className="text-sm underline"
          to={`/job-finder/applications?jobId=${shown.jobId}`}
        >
          View application
        </Link>
      </header>
      {shown.fields.length ? (
        <p className="text-sm">
          Answers go to the roles you select.
          {shown.fields.some((f) => !f.held && f.rememberCountry !== null)
            ? " Remembered answers can also help with other waiting and future applications."
            : ""}
        </p>
      ) : null}
      {shown.fields.map((field) =>
        field.held ? (
          <div key={field.question.taskId} className="grid gap-1 text-sm">
            <p className="font-medium">{plainText(field.question.prompt)}</p>
            <p>
              There’s a draft for another selection.{" "}
              <Link
                className="underline"
                to={itemDetailsRoute(field.question.taskId)}
              >
                Review the draft
              </Link>
            </p>
          </div>
        ) : (
          <AnswerField
            key={field.question.taskId}
            field={field}
            disabled={busy}
            remember={remembered.has(field.question.taskId)}
            onRemember={(checked) =>
              setRemembered((current) => {
                const next = new Set(current);
                if (checked) next.add(field.question.taskId);
                else next.delete(field.question.taskId);
                return next;
              })
            }
            chosen={destinations.get(field.question.taskId) ?? []}
            onRecipients={(rows) =>
              setDestinations((prev) =>
                new Map(prev).set(field.question.taskId, rows),
              )
            }
            saveRef={(flush) => {
              if (flush) flushes.current.set(field.question.taskId, flush);
              else flushes.current.delete(field.question.taskId);
            }}
            onChange={(answer) =>
              setValues((previous) =>
                new Map(previous).set(field.question.taskId, answer),
              )
            }
          />
        ),
      )}
      {shown.steps.length ? (
        <div className="grid gap-2 text-sm">
          {shown.steps.map(({ task }) => (
            <Link
              className="break-words underline"
              to={itemDetailsRoute(task.id, shown.id)}
              key={task.id}
              title={plainText(task.prompt) || undefined}
            >
              {task.parkedAt ? "Parked · " : ""}
              {briefText(task.prompt) || STEP_TITLE[task.kind]}
            </Link>
          ))}
        </div>
      ) : null}
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {shown.fields.some((f) => !f.held) ? (
        <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 border-t border-(--surface-panel-border) bg-background py-3">
          <span className="text-sm text-foreground-soft">
            {submit.length} of {shown.fields.length} answered
          </span>
          <Button disabled={busy || !submit.length} onClick={() => void save()}>
            {busy
              ? "Saving…"
              : `Save ${plural(submit.length, "answer", "answers")}${roleCount > 1 ? " for " + roleCount + " roles" : ""}${complete ? " and continue" : ""}`}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
