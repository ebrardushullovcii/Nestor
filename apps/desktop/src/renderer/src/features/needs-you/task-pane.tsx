import { Disclosure } from "@renderer/components/ui/disclosure";
import { useEffect, useId, useRef, useState } from "react";
import type {
  ApplicationDetails,
  CandidateAssetKind,
  NeedsYouDetails,
  NeedsYouDraft,
  NeedsYouTask,
} from "@nestor/contracts";
import {
  STEP_PRESSED_ANSWER,
  UPLOAD_ATTACHED_ANSWER,
  isStepHandoverPrompt,
  isUploadRepairPrompt,
} from "@nestor/contracts";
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
import { AnswerField } from "./answer-field";
import { handoffText } from "./handoff-text";
import { OwnBrowserFinish } from "./own-browser-finish";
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

export const describeError = (error: unknown) =>
  error instanceof Error ? error.message : "Could not save this answer.";

/**
 * The one application an item waits on, as Apply recorded it: what went on
 * the form and whether it was sent. Undefined while it loads, null when it
 * cannot be read (the line then says so rather than guessing).
 */
function useWaitingApplication(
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
  const line = {
    site: actionSite(details.task, details.applications),
    action: taskAction(details.task, {
      promptInBody:
        details.task.kind !== "question" &&
        !details.task.blockedUrl &&
        Boolean(details.task.prompt.trim()),
      accessDetail: record?.accessDetail ?? null,
      unconfirmedSend: record?.receipt?.outcome === "outcome_uncertain",
    }),
  };
  if (details.applications.length > 1) {
    const each = `shown on each of the ${details.applications.length} applications in Applications.`;
    return { ...line, done: each, sent: each };
  }
  if (record === undefined) return { ...line, done: null, sent: null };
  if (record === null)
    return {
      ...line,
      done: "not available right now.",
      sent: "not available right now; check the application in Applications.",
    };
  return { ...line, done: doneSoFar(record), sent: sentStatus(record) };
}

/** Each mounted editor belongs to one task. Async reads and saves cannot retarget it. */
export function TaskPane(props: {
  id: number;
  onEditing: (editing: boolean) => void;
  onResolved: (id: number, message: string) => void;
  onMissing?: (id: number) => void;
}) {
  const { id, onEditing, onResolved } = props;
  const { showToast } = useToast();
  const onMissing = useRef(props.onMissing);
  onMissing.current = props.onMissing;
  const [details, setDetails] = useState<NeedsYouDetails | null>(null);
  const [loaded, setLoaded] = useState(false);
  const rememberHint = useId();
  const [draft, setDraft] = useState<NeedsYouDraft>({
    answer: "",
    remember: true,
    revision: 0,
  });
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fileKind, setFileKind] = useState<CandidateAssetKind>("other");
  const latest = useRef(draft);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saves = useRef(Promise.resolve());
  const live = useRef(true);
  const conflict = useRef(false);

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
          remember: true,
          revision: 0,
        };
        latest.current = restored;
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
  }, [id]);

  // Access steps and a question's native format can change while it is open.
  // Refresh the question metadata, retaining the editor's own unsaved draft.
  const accessTask = details?.task.kind !== "question" && !!details;
  useEffect(() => {
    if (!loaded) return;
    let live = true;
    const unsubscribe = window.nestor.jobs.onChange((change) => {
      if (change.cause !== "application") return;
      void window.nestor.needsYou
        .run("get_need", { id })
        .then((value) => {
          if (live)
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
      latest.current = { ...latest.current, revision: result.revision };
    });
    saves.current = attempt.catch((reason) => {
      if (live.current) setError(describeError(reason));
    });
    return attempt;
  }
  const saveRef = useRef(saveDraft);
  saveRef.current = saveDraft;
  useEffect(
    () => () => {
      if (pending.current) void saveRef.current().catch(() => undefined);
    },
    [],
  );

  function edit(value: Partial<NeedsYouDraft>) {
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
      setError(describeError(reason));
    } finally {
      if (live.current) setBusy(false);
    }
  }
  // A refused upload belongs to one application's page: its answer is
  // never saved for other forms.
  const perApplication =
    !!details?.task &&
    (isUploadRepairPrompt(details.task.prompt) ||
      isStepHandoverPrompt(details.task.prompt));
  async function answer() {
    await saveDraft();
    const result = await window.nestor.needsYou.run("answer_need", {
      id,
      answer: latest.current.answer,
      remember: latest.current.remember && !perApplication,
    });
    onEditing(false);
    onResolved(
      id,
      result.resolved
        ? `Answer saved. ${result.queued === 1 ? "One application continues." : `${result.queued} applications continue.`}`
        : "This question was already answered or is no longer needed.",
    );
  }
  const task = details?.task;
  const { checks } = useWorkThrough();
  const single =
    details && !task?.source && details.applications.length === 1
      ? details.applications[0]!
      : null;
  const record = useWaitingApplication(single);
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
  return (
    <section
      id="list-detail"
      aria-label="Task details"
      data-needs-detail-id={task?.id}
      className="surface-panel-shell min-h-0 min-w-0 overflow-y-auto rounded-(--radius-panel) border border-(--surface-panel-border) p-5"
    >
      {!loaded ? (
        <p role="status">Loading question…</p>
      ) : !task ? (
        <p>This item is no longer waiting for you.</p>
      ) : task.source ? (
        <SourceNeedPane
          check={siteCheck(checks, [task.id])}
          host={siteHost(task.source.url)}
          site={{
            id: task.id,
            kind: "site",
            label: task.source.label,
            taskIds: [task.id],
            sources: [{ id: task.source.id, url: task.source.url }],
          }}
        />
      ) : (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 [&>*]:min-w-0 [&>button]:justify-self-start">
          <ActionNeededLine line={taskActionLine(details, record)} />
          {task.kind === "question" ? (
            // The question is the pane's title; the job it is for and why
            // it was asked sit under it, quieter.
            <header className="grid gap-1.5" data-needs-question-header>
              <h2 className="text-(length:--text-heading-3) font-semibold text-(--text-headline) break-words [overflow-wrap:anywhere]">
                {handoffText(task.prompt, record)}
              </h2>
              <p className="text-sm text-foreground-soft">
                {formatApplications(details.applications)}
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
                            : ASK_REASON_LEAD[task.askReason.kind]}
                  </p>
                  {task.askReason.detail &&
                  task.askReason.check !== "pay_permission" ? (
                    <Disclosure summary="What Nestor saw">
                      <p className="max-w-prose break-words px-2 pb-1 text-foreground-soft">
                        {task.askReason.detail}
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
          {task.kind === "question" && isStepHandoverPrompt(task.prompt) ? (
            <div className="grid gap-3 [&>button]:justify-self-start">
              <p className="max-w-prose text-sm text-foreground-soft">
                Job Finder filled what it could on this page. In Fill in for me
                it presses a step's own button only on a numbered step whose
                next step it can confirm, and never a button that could send
                your application. Open the application, press it yourself, then
                come back here.
              </p>
              {details.applications.map((application) => (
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
                  {details.applications.length === 1
                    ? "Open application"
                    : `Open ${application.title}`}
                </Button>
              ))}
              <Button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    edit({ answer: STEP_PRESSED_ANSWER, remember: false });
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
                    Your other answers are kept. Open the application to finish
                    attaching the file on the site.
                  </p>
                  {details.applications.map((application) => (
                    <Button
                      key={application.id}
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
                      {details.applications.length === 1
                        ? "Open application"
                        : `Open ${application.title}`}
                    </Button>
                  ))}
                  {isUploadRepairPrompt(task.prompt) ? (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          // The site's word was wrong or stale: the person
                          // sees the file on the page and says so.
                          edit({
                            answer: UPLOAD_ATTACHED_ANSWER,
                            remember: false,
                          });
                          await answer();
                        })
                      }
                    >
                      It's attached on the site
                    </Button>
                  ) : null}
                  <label className="grid gap-2">
                    File type
                    <select
                      value={fileKind}
                      onChange={(event) =>
                        setFileKind(event.target.value as CandidateAssetKind)
                      }
                      className="h-10 max-w-xs rounded-(--radius-field) border border-(--field-border) bg-(--field) px-3 text-sm"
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
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        const application = details.applications[0];
                        const result =
                          await window.nestor.jobFinder.importCandidateAsset({
                            kind: fileKind,
                            consentScope: "job_application_attachment",
                            forJob:
                              (!draft.remember || perApplication) && application
                                ? {
                                    jobId: String(application.jobId),
                                    title: application.title,
                                    company: application.company,
                                  }
                                : null,
                          });
                        if (result.status === "imported")
                          edit({
                            answer: `Use ${result.asset.originalName} (saved file ${result.asset.id}).`,
                          });
                      })
                    }
                  >
                    Choose a file
                  </Button>
                  {draft.answer ? (
                    <p className="break-words text-sm">
                      {draft.answer.replace(/ \(saved file .*\)\.$/u, "")}
                    </p>
                  ) : null}
                </div>
              ) : (
                <AnswerField
                  disabled={busy}
                  labelHidden
                  onChange={(answer) => edit({ answer })}
                  question={task}
                  value={draft.answer}
                />
              )}
              {perApplication ? (
                <p className="text-xs text-foreground-muted">
                  This is for this application only. Nothing is saved for other
                  forms.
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
                      className="mt-0.5"
                      onCheckedChange={(value) =>
                        edit({ remember: value === true })
                      }
                      disabled={busy}
                    />
                    <span className="grid gap-0.5">
                      <span className="font-medium text-foreground">
                        Save this answer for next time
                      </span>
                      <span
                        aria-hidden="true"
                        className="text-xs text-foreground-muted"
                        id={rememberHint}
                      >
                        It fills this question on later forms. Saved answers
                        stay in Needs you, where you can change them.
                      </span>
                    </span>
                  </label>
                  <p className="text-xs text-foreground-muted">
                    One answer covers every application waiting on this
                    question.
                  </p>
                </>
              )}
              {/* The pane's one way forward, so it is the filled action. */}
              <Button
                disabled={busy || !draft.answer.trim()}
                onClick={() => void act(answer)}
                variant="primary"
              >
                {busy ? "Saving…" : "Save and continue"}
              </Button>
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
                    ? "Open the kept form in Nestor’s browser to complete the CAPTCHA, then press Check again."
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
                    title="Open the kept form in Nestor’s browser"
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
                            now.applications.some((application) =>
                              ["queued", "running"].includes(application.state),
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
                  Check again
                </Button>
              </div>
            </>
          )}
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
                    remember: true,
                    revision: 0,
                  };
                  latest.current = restored;
                  setDraft(restored);
                  setDetails(value);
                  conflict.current = false;
                  onEditing(false);
                })
              }
            >
              Reload saved draft
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
