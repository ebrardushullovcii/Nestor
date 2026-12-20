import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type {
  PatchProfileInput,
  ProfileOverview,
  SavedFormAnswerSummary,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import {
  FILTER_CHIP_ACTIVE_CLASS,
  FILTER_CHIP_CLASS,
} from "@renderer/components/ui/chip";
import { Input } from "@renderer/components/ui/input";
import { Textarea } from "@renderer/components/ui/textarea";
import { useToast } from "@renderer/components/ui/toast";
import { cn } from "@renderer/lib/cn";
import { ProfileSectionHeader } from "@renderer/features/job-finder/components/profile/profile-section-header";
import { EmployerAnswersSection, useEmployerAnswers } from "./employer-answers";
import { SavedAnswerPane, savedAnswerOptions } from "./saved-answer-pane";
import { describeError } from "./task-pane";
import { runTriage, useUndoableAction } from "./use-triage";

/** The full saved-answer manager (bulk forget, add), in Needs you's list. */
export const SAVED_ANSWERS_ROUTE = `/job-finder/actions?view=list&needs=${encodeURIComponent(JSON.stringify({ tab: "saved" }))}`;

type FactField =
  | "applicationFacts.noticePeriod"
  | "applicationFacts.contractB2bPreference";
const TEXT_FACTS: readonly {
  field: FactField;
  label: string;
  hint: string;
  multiline?: boolean;
}[] = [
  {
    field: "applicationFacts.noticePeriod",
    label: "Notice period",
    hint: "In your words, e.g. One month.",
  },
  {
    field: "applicationFacts.contractB2bPreference",
    label: "Contract or B2B work",
    hint: "Whether and how you take contract work.",
    multiline: true,
  },
];
const STANDING = "applicationFacts.standingFacts";

function useProfileFacts() {
  const [overview, setOverview] = useState<ProfileOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      setOverview(await window.nestor.jobs.run("get_profile", {}));
      setError(null);
    } catch (reason) {
      setError(describeError(reason));
    }
  }, []);
  useEffect(() => {
    void refresh();
    return window.nestor.jobs.onChange((change) => {
      if (change.cause === "profile") void refresh();
    });
  }, [refresh]);
  return { overview, error, refresh };
}

const PAGE = 200;

function useSavedAnswers(text: string) {
  const [rows, setRows] = useState<SavedFormAnswerSummary[] | null>(null);
  const [total, setTotal] = useState(0);
  const [siteScopedTotal, setSiteScopedTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const shown = useRef(PAGE);
  const refresh = useCallback(async () => {
    const read = ++latest.current;
    try {
      // Keeps every row already shown, page by page.
      const all: SavedFormAnswerSummary[] = [];
      let after = 0;
      let page;
      do {
        page = await window.nestor.needsYou.run("list_form_answers", {
          text,
          after,
          limit: PAGE,
        });
        all.push(...page.rows);
        after = page.nextCursor ?? 0;
      } while (page.nextCursor !== null && all.length < shown.current);
      const scoped = await window.nestor.needsYou.run("list_form_answers", {
        text,
        limit: 1,
        siteScoped: true,
      });
      if (read === latest.current) {
        setRows(all);
        setTotal(page.total);
        setNextCursor(page.nextCursor);
        setSiteScopedTotal(scoped.total);
        setError(null);
      }
    } catch (reason) {
      if (read === latest.current) setError(describeError(reason));
    }
  }, [text]);
  const loadMore = useCallback(() => {
    shown.current += PAGE;
    void refresh();
  }, [refresh]);
  useEffect(() => {
    shown.current = PAGE;
    void refresh();
    return window.nestor.jobs.onChange((change) => {
      if (change.cause === "saved_answers" || change.cause === "application")
        void refresh();
    });
  }, [refresh]);
  return {
    rows,
    total,
    siteScopedTotal,
    nextCursor,
    error,
    refresh,
    loadMore,
  };
}

/** Every answer kept to one site that matches the filter, past any page. */
async function siteScopedIds(text: string): Promise<number[]> {
  const ids: number[] = [];
  let after = 0;
  for (;;) {
    const page = await window.nestor.needsYou.run("list_form_answers", {
      text,
      after,
      limit: PAGE,
      siteScoped: true,
    });
    ids.push(...page.rows.map((row) => row.id));
    if (page.nextCursor === null) return ids;
    after = page.nextCursor;
  }
}

const siteLabel = (origin: string) => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};

/**
 * Profile › Answers: the facts every application form reuses. What the
 * person answers in Needs you for every site lands here, and a site-only
 * answer can be used everywhere in one click (with Undo).
 */
export function ProfileAnswersTab() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const facts = useProfileFacts();
  const [text, setText] = useState("");
  const saved = useSavedAnswers(text);
  const employer = useEmployerAnswers(text);
  const undoable = useUndoableAction(saved.refresh);
  const [openId, setOpenId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [newFact, setNewFact] = useState("");

  const patch = async (input: PatchProfileInput): Promise<boolean> => {
    try {
      await window.nestor.jobs.run("patch_profile", input);
      await facts.refresh();
      showToast({ title: "Saved to Profile.", tone: "success" });
      return true;
    } catch (reason) {
      showToast({ title: describeError(reason), tone: "warning" });
      return false;
    }
  };
  const fields = facts.overview?.fields;
  const standing = facts.overview?.lists[STANDING] ?? [];
  const promote = (ids: number[] | "all") => {
    setBusy(true);
    void undoable(
      async () =>
        runTriage("promote_form_answers", {
          ids: ids === "all" ? await siteScopedIds(text) : ids,
        }),
      (result) =>
        `Using ${result.promoted === 1 ? "this answer" : `${result.promoted.toLocaleString()} answers`} on every site.${result.queued ? ` ${result.queued.toLocaleString()} ${result.queued === 1 ? "application queued" : "applications queued"}.` : ""}`,
    ).finally(() => setBusy(false));
  };

  return (
    <div className="grid gap-8" data-profile-answers>
      <ProfileSectionHeader
        action={
          <Button
            onClick={() => void navigate(SAVED_ANSWERS_ROUTE)}
            size="sm"
            variant="outline"
          >
            Manage all saved answers
          </Button>
        }
        description="Answered once, used on every application form. Answers you give in Needs you for every site land here."
        title="Answers"
      />

      <section aria-label="Application facts" className="grid gap-5">
        <h3 className="font-medium">Application facts</h3>
        {facts.error ? (
          <p className="text-sm text-(--warning-text)" role="alert">
            {facts.error}
          </p>
        ) : null}
        {TEXT_FACTS.map((fact) => (
          <FactInput
            disabled={!fields}
            hint={fact.hint}
            key={fact.field}
            label={fact.label}
            multiline={fact.multiline}
            onSave={(value) =>
              patch({ fields: { [fact.field]: value || null } })
            }
            value={fields?.[fact.field] ?? ""}
          />
        ))}
        <div className="grid gap-2">
          <span className="text-sm font-medium" id="ai-screening-consent">
            AI screening or recorded AI interviews
          </span>
          <div
            aria-labelledby="ai-screening-consent"
            className="flex flex-wrap gap-1.5"
            role="group"
          >
            {(
              [
                [true, "I consent"],
                [false, "I don't consent"],
                [null, "Not set"],
              ] as const
            ).map(([value, label]) => {
              const on =
                (fields?.["applicationFacts.aiScreeningConsent"] ?? null) ===
                value;
              return (
                <button
                  aria-pressed={on}
                  className={cn(
                    FILTER_CHIP_CLASS,
                    on && FILTER_CHIP_ACTIVE_CLASS,
                  )}
                  disabled={!fields || on}
                  key={label}
                  onClick={() =>
                    void patch({
                      fields: { "applicationFacts.aiScreeningConsent": value },
                    })
                  }
                  type="button"
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
        <div className="grid gap-1">
          <span className="text-sm font-medium">
            Work authorization in your own words
          </span>
          <p className="whitespace-pre-wrap text-sm text-foreground-soft">
            {fields?.["workEligibility.workAuthorizationInOwnWords"] ??
              "Not set. Add it in Preferences, or answer it once in Needs you."}
          </p>
        </div>
      </section>

      <section aria-label="Standing facts" className="grid gap-4">
        <div className="grid gap-1">
          <h3 className="font-medium">Standing facts</h3>
          <p className="text-(length:--text-small) text-foreground-soft">
            Things true for every application, given to Job Finder as you wrote
            them.
          </p>
        </div>
        {standing.length ? (
          <ul className="grid gap-2">
            {standing.map((fact, index) => (
              <li
                className="flex items-start justify-between gap-3 rounded-(--radius-field) border border-(--surface-panel-border) px-3 py-2"
                key={`${index}:${fact}`}
              >
                <span className="min-w-0 whitespace-pre-wrap break-words text-sm">
                  {fact}
                </span>
                <Button
                  aria-label={`Remove ${fact}`}
                  onClick={() =>
                    void patch({
                      lists: {
                        [STANDING]: standing.filter((_, at) => at !== index),
                      },
                    })
                  }
                  size="sm"
                  variant="ghost"
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const fact = newFact.trim();
            if (!fact || !fields) return;
            setNewFact("");
            void patch({ lists: { [STANDING]: [...standing, fact] } });
          }}
        >
          <Input
            aria-label="Add a standing fact"
            className="min-w-0 flex-1 basis-64"
            maxLength={2000}
            onChange={(event) => setNewFact(event.target.value)}
            placeholder="e.g. I don't need a company laptop."
            value={newFact}
          />
          <Button
            disabled={!newFact.trim() || !fields}
            size="field"
            type="submit"
          >
            Add
          </Button>
        </form>
      </section>

      <section aria-label="Saved answers" className="grid gap-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid gap-1">
            <h3 className="font-medium">
              Saved answers{" "}
              <span className="text-foreground-muted" data-saved-answers-count>
                {saved.total.toLocaleString()} for any employer
              </span>
            </h3>
            <p className="text-(length:--text-small) text-foreground-soft">
              Used on any employer’s forms. Answers kept to one site are used
              only there until you apply them everywhere. Country limits still
              apply. Answers kept for one employer are listed below.
            </p>
          </div>
          {saved.siteScopedTotal ? (
            <Button
              disabled={busy}
              onClick={() => promote("all")}
              size="sm"
              variant="outline"
            >
              {saved.siteScopedTotal === 1
                ? "Apply it everywhere"
                : `Apply all ${saved.siteScopedTotal.toLocaleString()} everywhere`}
            </Button>
          ) : null}
        </div>
        <Input
          aria-label="Filter saved answers"
          onChange={(event) => setText(event.target.value)}
          placeholder="Filter"
          size="toolbar"
          type="search"
          value={text}
        />
        {saved.error ? (
          <p className="text-sm text-(--warning-text)" role="alert">
            {saved.error}
          </p>
        ) : saved.rows === null ? (
          <p className="text-sm text-foreground-soft" role="status">
            Loading saved answers…
          </p>
        ) : saved.rows.length === 0 ? (
          <p className="text-sm text-foreground-soft">
            {text
              ? "No saved answer matches."
              : employer.rows?.length
                ? "No answer saved for any employer yet. Answers kept for one employer are below."
                : "No saved answers yet. They appear as you answer in Needs you."}
          </p>
        ) : (
          <ul aria-label="Saved answers" className="grid gap-3">
            {saved.rows.map((row) => (
              <li
                className="grid gap-3 rounded-(--radius-panel) border border-(--surface-panel-border) px-4 py-3"
                key={row.id}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <button
                    aria-expanded={openId === row.id}
                    className="grid min-w-0 flex-1 gap-0.5 text-left outline-none focus-ring"
                    onClick={() =>
                      setOpenId((id) => (id === row.id ? null : row.id))
                    }
                    type="button"
                  >
                    <span className="break-words text-sm font-medium">
                      {row.prompt}
                    </span>
                    <span className="truncate text-sm text-foreground-soft">
                      {row.preview}
                    </span>
                    {row.options.length ? (
                      <span
                        className="truncate text-(length:--text-small) text-foreground-muted"
                        title={row.options.join(", ")}
                      >
                        {savedAnswerOptions(row.options)}
                      </span>
                    ) : null}
                  </button>
                  <div className="flex items-center gap-2">
                    <span className="rounded-full border border-(--surface-panel-border) px-2.5 py-0.5 text-(length:--text-small) text-foreground-soft">
                      {row.scope.siteOrigin
                        ? siteLabel(row.scope.siteOrigin)
                        : "Every site"}
                      {row.scope.country ? ` · ${row.scope.country}` : ""}
                    </span>
                    {row.scope.siteOrigin ? (
                      <Button
                        disabled={busy}
                        onClick={() => promote([row.id])}
                        size="sm"
                        variant="outline"
                      >
                        Apply everywhere
                      </Button>
                    ) : null}
                  </div>
                </div>
                {openId === row.id ? (
                  <SavedAnswerPane
                    id={row.id}
                    onEditing={() => undefined}
                    onForget={async (ids) => {
                      await window.nestor.needsYou.run("forget_form_answers", {
                        ids,
                      });
                      setOpenId(null);
                      showToast({ title: "Forgot it.", tone: "success" });
                      await saved.refresh();
                    }}
                    onMissing={() => setOpenId(null)}
                    onSaved={(message) => {
                      showToast({ title: message, tone: "success" });
                      void saved.refresh();
                    }}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {saved.nextCursor !== null && saved.rows?.length ? (
          <Button
            className="justify-self-start"
            onClick={saved.loadMore}
            size="sm"
            variant="ghost"
          >
            Show more
          </Button>
        ) : null}
      </section>

      <EmployerAnswersSection answers={employer} filtered={!!text} />
    </div>
  );
}

/** A saved application fact that commits on Enter (one-line) or blur. */
function FactInput(props: {
  label: string;
  hint: string;
  value: string;
  disabled: boolean;
  multiline?: boolean | undefined;
  onSave: (value: string) => Promise<boolean>;
}) {
  const [value, setValue] = useState(props.value);
  const saved = useRef(props.value);
  const saving = useRef(false);
  // A change from elsewhere shows here unless the person is mid-edit.
  useEffect(() => {
    setValue((current) =>
      current.trim() === saved.current ? props.value : current,
    );
    saved.current = props.value;
  }, [props.value]);
  const commit = () => {
    const next = value.trim();
    if (next === saved.current || saving.current) return;
    saving.current = true;
    void props.onSave(next).then((ok) => {
      saving.current = false;
      // Only a save that went through counts; a failed one can be retried.
      if (ok) saved.current = next;
    });
  };
  return (
    <label className="grid gap-1.5">
      <span className="text-sm font-medium">{props.label}</span>
      {props.multiline ? (
        <Textarea
          className="min-h-20"
          disabled={props.disabled}
          maxLength={2000}
          onBlur={commit}
          onChange={(event) => setValue(event.target.value)}
          placeholder={props.hint}
          rows={3}
          value={value}
        />
      ) : (
        <Input
          disabled={props.disabled}
          maxLength={2000}
          onBlur={commit}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            }
          }}
          placeholder={props.hint}
          value={value}
        />
      )}
    </label>
  );
}
