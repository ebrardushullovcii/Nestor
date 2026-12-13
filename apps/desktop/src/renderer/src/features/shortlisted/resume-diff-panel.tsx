import type { ResumeDraft, ResumeWriterReview } from "@nestor/contracts";
import { Pencil, RotateCcw, Sparkles, X } from "lucide-react";
import {
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";

import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { cn } from "@renderer/lib/cn";

import {
  computeResumeBaseDiff,
  removeSkillFromDraft,
  restoreSkillInDraft,
  setBulletIncludedInDraft,
  setEntryIncludedInDraft,
  updateBulletTextInDraft,
  updateEntrySummaryInDraft,
  updateHeadlineInDraft,
  updateSummaryInDraft,
  type ResumeBaseProfile,
} from "./resume-diff";

interface InlineTextEditorProps {
  label: string;
  value: string;
  disabled: boolean;
  multiline?: boolean;
  onSave: (next: string) => void;
  onCancel: () => void;
}

function InlineTextEditor(props: InlineTextEditorProps) {
  const [text, setText] = useState(props.value);
  const commit = () => {
    const trimmed = text.trim();
    if (trimmed) props.onSave(trimmed);
    props.onCancel();
  };
  const onKeyDown = (
    event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      commit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onCancel();
    }
  };
  return (
    <div className="mt-1.5 grid gap-1.5" data-inline-diff-editor>
      {props.multiline ? (
        <textarea
          aria-label={props.label}
          className="min-h-20 w-full rounded-(--radius-field) border border-(--control-border) bg-card px-2.5 py-1.5 text-xs leading-relaxed text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          disabled={props.disabled}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          value={text}
        />
      ) : (
        <Input
          aria-label={props.label}
          className="h-8 text-xs"
          disabled={props.disabled}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          value={text}
        />
      )}
      <div className="flex items-center gap-1.5">
        <Button
          disabled={props.disabled || text.trim().length === 0}
          onClick={commit}
          size="toolbar"
          type="button"
        >
          Save edit
        </Button>
        <Button
          disabled={props.disabled}
          onClick={props.onCancel}
          size="toolbar"
          type="button"
          variant="ghost"
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

function WriterSources({
  review,
  fieldId,
  text,
  onRevise,
  disabled,
}: {
  review: ResumeWriterReview | undefined;
  fieldId: string;
  text: string;
  onRevise?: (text: string) => void;
  disabled: boolean;
}) {
  const line = review?.lines.find((item) => item.fieldId === fieldId);
  const sources = (ids: string[], kind: "job" | "profile") =>
    ids.map((id) => {
      const key = kind === "job" ? `job:${id}` : id;
      const source = review?.sources.find(
        (item) =>
          item.id === key && (kind === "job" || !item.id.startsWith("job:")),
      );
      return (
        <div key={key} className="grid gap-0.5">
          <span className="font-medium text-foreground-soft">
            {source?.label ??
              (kind === "job"
                ? "Listing reference unavailable"
                : "Source unavailable")}
          </span>
          <p className="whitespace-pre-wrap leading-relaxed text-foreground">
            {source?.text ?? id}
          </p>
        </div>
      );
    });
  const edited = line && line.writtenText !== text;
  return (
    <div className="grid min-w-0 gap-1 text-xs">
      {line ? (
        <details className="rounded-(--radius-field) bg-muted/40 px-2 py-1.5">
          <summary className="cursor-pointer font-medium text-foreground-soft">
            {edited ? "Original writer sources" : "Writer sources"}
            {line.inferred ? " · AI inference" : ""}
          </summary>
          <div className="mt-2 grid gap-2">
            {edited && (
              <div>
                <span className="font-medium">Earlier wording</span>
                <p>{line.writtenText}</p>
              </div>
            )}
            {sources(line.jobRefs, "job")}
            {line.evidenceRefs.length ? (
              sources(line.evidenceRefs, "profile")
            ) : (
              <p>No candidate source cited.</p>
            )}
          </div>
        </details>
      ) : null}
      {text && onRevise && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onRevise(text)}
          className="justify-self-start rounded py-0.5 text-foreground-soft hover:text-foreground hover:underline disabled:opacity-50"
        >
          Request a revision
        </button>
      )}
    </div>
  );
}

function revisionLabel(draft: ResumeDraft, fieldId: string) {
  if (fieldId === "headline") return "Headline";
  for (const section of draft.sections) {
    if (
      fieldId === `${section.id}:text` ||
      fieldId === `${section.id}:label` ||
      section.bullets.some((bullet) => bullet.id === fieldId)
    )
      return section.label;
    const entry = section.entries.find(
      (item) =>
        fieldId.startsWith(`${item.id}:`) ||
        item.bullets.some((bullet) => bullet.id === fieldId),
    );
    if (entry)
      return [section.label, entry.title, entry.subtitle]
        .filter(Boolean)
        .join(" · ");
  }
  return fieldId;
}

export function ResumeDiffPanel(props: {
  draft: ResumeDraft;
  baseProfile?: ResumeBaseProfile | null;
  disabled: boolean;
  regenerating: boolean;
  onChange: (draft: ResumeDraft) => void;
  onRegenerateWithNote: (
    note: string,
  ) => Promise<boolean | void> | boolean | void;
  className?: string;
}) {
  const { draft, baseProfile, disabled, regenerating, onChange } = props;
  const diff = useMemo(
    () => computeResumeBaseDiff(draft, baseProfile),
    [draft, baseProfile],
  );
  const revision = draft.writerReview?.lastRevision;
  // Titles, dates and other fields without a base comparison still have
  // citations. Show them with the revision, once per field.
  const comparedFields = new Set<string>();
  if (diff.headline) comparedFields.add("headline");
  if (diff.summary) comparedFields.add(`${diff.summary.sectionId}:text`);
  for (const group of diff.entries) {
    if (group.summaryChange) comparedFields.add(`${group.entryId}:summary`);
    for (const bullet of group.bulletChanges)
      if (bullet.kind !== "hidden") comparedFields.add(bullet.bulletId);
  }
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const noteInput = useRef<HTMLTextAreaElement>(null);
  const reviewLine = (fieldId: string, text: string) => (
    <WriterSources
      review={draft.writerReview}
      fieldId={fieldId}
      text={text}
      disabled={disabled || regenerating}
      onRevise={(passage) => {
        setNote(
          (current) =>
            `${current.trim() ? current.trim() + "\n" : ""}Revise “${passage}” — `,
        );
        noteInput.current?.focus();
      }}
    />
  );

  const submitNote = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = note.trim();
    if (!trimmed || disabled || regenerating) return;
    void Promise.resolve(props.onRegenerateWithNote(trimmed)).then((ok) => {
      if (ok !== false) setNote("");
    });
  };

  return (
    <aside
      aria-label="Changed from your base"
      className={cn(
        "flex min-h-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) bg-card/40",
        props.className,
      )}
      data-resume-diff-panel
    >
      <div className="flex items-center justify-between gap-2 border-b border-(--surface-panel-border) px-3 py-2">
        <div className="min-w-0">
          <h3 className="text-xs font-semibold tracking-tight text-foreground">
            Changed from your base
          </h3>
          <p className="text-xs text-foreground-muted">
            {diff.totalChanges === 0
              ? revision?.length
                ? "Latest edits shown below"
                : "No recorded changes"
              : `${diff.totalChanges.toLocaleString()} ${diff.totalChanges === 1 ? "change" : "changes"} in this draft`}
          </p>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-2.5 text-xs [overflow-wrap:anywhere]">
        {diff.appliedNote ? (
          <div
            className="rounded-(--radius-field) border border-(--surface-panel-border) bg-muted/40 px-2.5 py-1.5 text-xs text-foreground-soft"
            data-applied-rewrite-note
          >
            <span className="font-medium text-foreground">
              Your rewrite request
            </span>{" "}
            {diff.appliedNote}
          </div>
        ) : null}

        {revision ? (
          <details
            open
            className="grid gap-2 rounded-(--radius-field) border border-(--surface-panel-border) px-2.5 py-2"
            data-last-resume-revision
          >
            <summary className="cursor-pointer font-medium text-foreground">
              Last revision ·{" "}
              {revision.length === 0
                ? "No wording changed"
                : `${revision.length} ${revision.length === 1 ? "field" : "fields"} changed`}
            </summary>
            {revision.map((edit) => (
              <div
                key={edit.fieldId}
                className="mt-2 grid gap-1 leading-relaxed"
              >
                <p className="font-medium text-foreground-soft">
                  {revisionLabel(draft, edit.fieldId)}
                </p>
                <p className="whitespace-pre-wrap text-foreground-muted">
                  Before · {edit.before}
                </p>
                <p className="whitespace-pre-wrap text-foreground">
                  After · {edit.after}
                </p>
                {!comparedFields.has(edit.fieldId) && (
                  <WriterSources
                    review={draft.writerReview}
                    fieldId={edit.fieldId}
                    text={edit.after}
                    disabled={disabled}
                  />
                )}
              </div>
            ))}
          </details>
        ) : diff.appliedNote && draft.writerReview ? (
          <p className="text-foreground-soft">
            The writer composed a full resume for this request.
          </p>
        ) : null}

        {diff.totalChanges === 0 && !revision?.length ? (
          <p className="py-2 text-xs text-foreground-muted">
            No differences found in the available source text. Add a note to
            steer the next rewrite.
          </p>
        ) : null}

        {diff.headline ? (
          <section className="grid gap-1.5" data-diff-section="headline">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground-muted">
                Headline
              </span>
              <div className="flex items-center gap-1">
                <button
                  aria-label="Edit headline"
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                  disabled={disabled}
                  onClick={() =>
                    setEditingKey((current) =>
                      current === "headline" ? null : "headline",
                    )
                  }
                  type="button"
                >
                  <Pencil className="size-3" aria-hidden />
                  Edit
                </button>
                {diff.headline.before ? (
                  <button
                    aria-label="Use base headline"
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                    disabled={disabled}
                    onClick={() => {
                      setEditingKey(null);
                      onChange(
                        updateHeadlineInDraft(draft, diff.headline!.before),
                      );
                    }}
                    type="button"
                  >
                    <RotateCcw className="size-3" aria-hidden />
                    Use base
                  </button>
                ) : null}
              </div>
            </div>
            {diff.headline.before ? (
              <p className="text-xs text-foreground-muted line-through decoration-foreground-muted/60">
                {diff.headline.before}
              </p>
            ) : null}
            {editingKey === "headline" ? (
              <InlineTextEditor
                disabled={disabled}
                label="Edit headline text"
                onCancel={() => setEditingKey(null)}
                onSave={(next) => onChange(updateHeadlineInDraft(draft, next))}
                value={diff.headline.after}
              />
            ) : (
              <p className="text-foreground">
                {diff.headline.after || "Headline cleared"}
              </p>
            )}
            {reviewLine("headline", diff.headline.after)}
          </section>
        ) : null}

        {diff.summary ? (
          <section
            className="grid gap-1.5 border-t border-(--surface-panel-border) pt-2.5 first:border-t-0 first:pt-0"
            data-diff-section="summary"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground-muted">
                Summary
              </span>
              <div className="flex items-center gap-1">
                <button
                  aria-label="Edit summary"
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                  disabled={disabled}
                  onClick={() =>
                    setEditingKey((current) =>
                      current === "summary" ? null : "summary",
                    )
                  }
                  type="button"
                >
                  <Pencil className="size-3" aria-hidden />
                  Edit
                </button>
                {diff.summary.before ? (
                  <button
                    aria-label="Use base summary"
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                    disabled={disabled}
                    onClick={() => {
                      setEditingKey(null);
                      onChange(
                        updateSummaryInDraft(
                          draft,
                          diff.summary!.sectionId,
                          diff.summary!.before,
                        ),
                      );
                    }}
                    type="button"
                  >
                    <RotateCcw className="size-3" aria-hidden />
                    Use base
                  </button>
                ) : null}
              </div>
            </div>
            {diff.summary.before ? (
              <p className="rounded-(--radius-field) bg-muted/35 px-2 py-1 text-xs leading-relaxed text-foreground-muted">
                <span className="font-medium">Base:</span> {diff.summary.before}
              </p>
            ) : null}
            {editingKey === "summary" ? (
              <InlineTextEditor
                disabled={disabled}
                label="Edit summary text"
                multiline
                onCancel={() => setEditingKey(null)}
                onSave={(next) =>
                  onChange(
                    updateSummaryInDraft(draft, diff.summary!.sectionId, next),
                  )
                }
                value={diff.summary.after}
              />
            ) : (
              <p className="leading-relaxed text-foreground">
                {diff.summary.after || "Summary cleared"}
              </p>
            )}
            {reviewLine(`${diff.summary.sectionId}:text`, diff.summary.after)}
          </section>
        ) : null}

        {diff.entries.length > 0 ? (
          <section
            className="grid gap-2.5 border-t border-(--surface-panel-border) pt-2.5 first:border-t-0 first:pt-0"
            data-diff-section="experience"
          >
            <span className="text-xs font-medium text-foreground-muted">
              Experience &amp; Projects
            </span>
            {diff.entries.map((group) => (
              <div
                className="grid gap-2 rounded-(--radius-field) border border-(--surface-panel-border)/80 bg-background/50 p-2"
                key={`${group.sectionId}:${group.entryId}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">
                      {group.title}
                    </p>
                    {group.subtitle ? (
                      <p className="truncate text-xs text-foreground-muted">
                        {group.subtitle}
                      </p>
                    ) : null}
                  </div>
                  {group.hidden ? (
                    <button
                      aria-label={`Restore ${group.title}`}
                      className="shrink-0 rounded px-1.5 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                      disabled={disabled}
                      onClick={() =>
                        onChange(
                          setEntryIncludedInDraft(
                            draft,
                            group.sectionId,
                            group.entryId,
                            true,
                          ),
                        )
                      }
                      type="button"
                    >
                      {group.sectionLabel === "Projects"
                        ? "Restore project"
                        : "Restore role"}
                    </button>
                  ) : null}
                </div>

                {group.hidden ? (
                  <p className="text-xs text-foreground-soft">
                    {group.hiddenReason ?? "Hidden from this tailored resume."}
                  </p>
                ) : null}

                {group.summaryChange ? (
                  <div className="grid gap-1 border-t border-(--surface-panel-border)/60 pt-1.5">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs text-foreground-muted">
                        {group.sectionLabel === "Projects"
                          ? "Project summary"
                          : "Role summary"}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          aria-label={`Edit role summary for ${group.title}`}
                          className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                          disabled={disabled}
                          onClick={() => {
                            const key = `entry-summary:${group.entryId}`;
                            setEditingKey((current) =>
                              current === key ? null : key,
                            );
                          }}
                          type="button"
                        >
                          <Pencil className="size-3" aria-hidden />
                          Edit
                        </button>
                        {group.summaryChange.before ? (
                          <button
                            aria-label={`Use base role summary for ${group.title}`}
                            className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                            disabled={disabled}
                            onClick={() => {
                              setEditingKey(null);
                              onChange(
                                updateEntrySummaryInDraft(
                                  draft,
                                  group.sectionId,
                                  group.entryId,
                                  group.summaryChange!.before,
                                ),
                              );
                            }}
                            type="button"
                          >
                            <RotateCcw className="size-3" aria-hidden />
                            Use base
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {group.summaryChange.before ? (
                      <p className="text-xs text-foreground-muted line-through decoration-foreground-muted/60">
                        {group.summaryChange.before}
                      </p>
                    ) : null}
                    {editingKey === `entry-summary:${group.entryId}` ? (
                      <InlineTextEditor
                        disabled={disabled}
                        label={`Edit role summary text for ${group.title}`}
                        multiline
                        onCancel={() => setEditingKey(null)}
                        onSave={(next) =>
                          onChange(
                            updateEntrySummaryInDraft(
                              draft,
                              group.sectionId,
                              group.entryId,
                              next,
                            ),
                          )
                        }
                        value={group.summaryChange.after}
                      />
                    ) : (
                      <p className="leading-relaxed text-foreground">
                        {group.summaryChange.after || "Summary cleared"}
                      </p>
                    )}
                    {reviewLine(
                      `${group.entryId}:summary`,
                      group.summaryChange.after,
                    )}
                  </div>
                ) : null}

                {group.bulletChanges.map((item) => {
                  const key = `bullet:${item.bulletId}`;
                  return (
                    <div
                      className="grid gap-1 border-t border-(--surface-panel-border)/60 pt-1.5"
                      data-diff-bullet={item.bulletId}
                      key={item.bulletId}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-medium text-foreground-muted">
                          {item.kind === "added"
                            ? "Added"
                            : item.kind === "hidden"
                              ? "Hidden"
                              : "Edited"}
                        </span>
                        <div className="flex items-center gap-1">
                          {item.kind === "hidden" ? (
                            <button
                              aria-label="Restore bullet"
                              className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                              disabled={disabled}
                              onClick={() =>
                                onChange(
                                  setBulletIncludedInDraft(
                                    draft,
                                    item.sectionId,
                                    item.entryId,
                                    item.bulletId,
                                    true,
                                  ),
                                )
                              }
                              type="button"
                            >
                              <RotateCcw className="size-3" aria-hidden />
                              Restore
                            </button>
                          ) : (
                            <>
                              <button
                                aria-label="Edit bullet"
                                className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                                disabled={disabled}
                                onClick={() =>
                                  setEditingKey((current) =>
                                    current === key ? null : key,
                                  )
                                }
                                type="button"
                              >
                                <Pencil className="size-3" aria-hidden />
                                Edit
                              </button>
                              {item.before ? (
                                <button
                                  aria-label="Use base bullet"
                                  className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                                  disabled={disabled}
                                  onClick={() => {
                                    setEditingKey(null);
                                    onChange(
                                      updateBulletTextInDraft(
                                        draft,
                                        item.sectionId,
                                        item.entryId,
                                        item.bulletId,
                                        item.before,
                                      ),
                                    );
                                  }}
                                  type="button"
                                >
                                  <RotateCcw className="size-3" aria-hidden />
                                  Use base
                                </button>
                              ) : (
                                <button
                                  aria-label="Hide bullet"
                                  className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-foreground-soft hover:bg-muted hover:text-foreground disabled:opacity-50"
                                  disabled={disabled}
                                  onClick={() => {
                                    setEditingKey(null);
                                    onChange(
                                      setBulletIncludedInDraft(
                                        draft,
                                        item.sectionId,
                                        item.entryId,
                                        item.bulletId,
                                        false,
                                      ),
                                    );
                                  }}
                                  type="button"
                                >
                                  <X className="size-3" aria-hidden />
                                  Hide
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                      {item.before ? (
                        <p className="whitespace-pre-line text-xs leading-relaxed text-foreground-muted">
                          {item.before}
                        </p>
                      ) : null}
                      {item.kind !== "hidden" ? (
                        editingKey === key ? (
                          <InlineTextEditor
                            disabled={disabled}
                            label="Edit bullet text"
                            multiline
                            onCancel={() => setEditingKey(null)}
                            onSave={(next) =>
                              onChange(
                                updateBulletTextInDraft(
                                  draft,
                                  item.sectionId,
                                  item.entryId,
                                  item.bulletId,
                                  next,
                                ),
                              )
                            }
                            value={item.after}
                          />
                        ) : (
                          <p className="leading-relaxed text-foreground">
                            {item.after}
                          </p>
                        )
                      ) : null}
                      {item.kind !== "hidden" &&
                        reviewLine(item.bulletId, item.after)}
                    </div>
                  );
                })}
              </div>
            ))}
          </section>
        ) : null}

        {diff.skills ? (
          <section
            className="grid gap-1.5 border-t border-(--surface-panel-border) pt-2.5 first:border-t-0 first:pt-0"
            data-diff-section="skills"
          >
            <span className="text-xs font-medium text-foreground-muted">
              Skills
            </span>
            {diff.skills.addedSkills.length > 0 ? (
              <div className="grid gap-1">
                <span className="text-xs text-foreground-muted">
                  Added to the skills list
                </span>
                <div className="flex flex-wrap gap-1">
                  {diff.skills.addedSkills.map((skill) => (
                    <button
                      aria-label={`Remove skill ${skill}`}
                      className="inline-flex items-center gap-1 rounded-full border border-(--surface-panel-border) bg-background px-2 py-0.5 text-xs text-foreground hover:bg-muted disabled:opacity-50"
                      disabled={disabled}
                      key={`added:${skill}`}
                      onClick={() =>
                        onChange(
                          removeSkillFromDraft(
                            draft,
                            diff.skills!.sectionId,
                            skill,
                          ),
                        )
                      }
                      title="Remove from this resume"
                      type="button"
                    >
                      <span>+ {skill}</span>
                      <X
                        className="size-2.5 text-foreground-muted"
                        aria-hidden
                      />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {diff.skills.trimmedSkills.length > 0 ? (
              <div className="grid gap-1">
                <span className="text-xs text-foreground-muted">
                  Trimmed from base
                </span>
                <div className="flex flex-wrap gap-1">
                  {diff.skills.trimmedSkills.map((skill) => (
                    <button
                      aria-label={`Restore skill ${skill}`}
                      className="inline-flex items-center gap-1 rounded-full border border-dashed border-(--surface-panel-border) px-2 py-0.5 text-xs text-foreground-muted hover:border-foreground-soft hover:text-foreground disabled:opacity-50"
                      disabled={disabled}
                      key={`trimmed:${skill}`}
                      onClick={() =>
                        onChange(
                          restoreSkillInDraft(
                            draft,
                            diff.skills!.sectionId,
                            skill,
                          ),
                        )
                      }
                      title="Restore to this resume"
                      type="button"
                    >
                      <span>{skill}</span>
                      <span aria-hidden>+</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {diff.skills.reordered ? (
              <p className="text-xs text-foreground-muted">
                Leading with: {diff.skills.visibleSkills.slice(0, 5).join(", ")}
              </p>
            ) : null}
          </section>
        ) : null}
      </div>

      <form
        className="grid gap-1.5 border-t border-(--surface-panel-border) bg-background/60 p-2.5"
        data-rewrite-note-form
        onSubmit={submitNote}
      >
        <label className="sr-only" htmlFor={`rewrite-note-${draft.id}`}>
          Describe the changes to your resume
        </label>
        <div className="grid min-w-0 gap-1.5">
          <textarea
            ref={noteInput}
            rows={2}
            aria-label="Rewrite note"
            className="min-w-0 resize-y rounded-(--radius-field) border border-(--control-border) bg-card px-2 py-1 text-xs text-foreground focus:ring-1 focus:ring-ring"
            disabled={disabled || regenerating}
            id={`rewrite-note-${draft.id}`}
            onChange={(event) => setNote(event.target.value)}
            placeholder="What should change? For example, shorten only the summary."
            value={note}
          />
          <Button
            disabled={disabled || regenerating || note.trim().length === 0}
            pending={regenerating}
            size="toolbar"
            type="submit"
            variant="outline"
          >
            <Sparkles aria-hidden />
            Revise draft
          </Button>
        </div>
      </form>
    </aside>
  );
}
