import type { JobDetail, ResumeDraft } from "@nestor/contracts";
import type { PaneSnapshot } from "./resume-pane-model";
import type { useResume } from "./use-resume";
import type { ResumeBaseDiff } from "./resume-diff-types";
import {
  RESUME_VIEW_MODE_OPTIONS,
  type ResumeViewMode,
  type ResumeLevel,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import {
  LEVEL_CHOICE_HINT,
  LEVEL_LABEL,
  LEVELS,
} from "../shared/resume-format";

interface ResumeViewControlsProps {
  job: JobDetail;
  changeLevel: (next: ResumeLevel) => Promise<void>;
  busy: boolean;
  level: ResumeLevel | null;
  displayed: PaneSnapshot;
  view: ReturnType<typeof useResume>;
  writing: boolean;
  pendingLevel: ResumeLevel | null;
  explicitMode: boolean;
  mode: "read" | "edit";
  draft: ResumeDraft | null;
  setExpandedReview: (value: string | null) => void;
  setLetterOpen: (value: boolean) => void;
  chooseView: (next: ResumeViewMode | "changes") => void;
  diffSummary: ResumeBaseDiff;
  letterReady: boolean;
  letterIsSaved: boolean;
  sendsAutomatically: boolean;
  showLetter: boolean;
  showChanges: boolean;
}

export function ResumeViewControls({
  job,
  changeLevel,
  busy,
  level,
  displayed,
  view,
  writing,
  pendingLevel,
  explicitMode,
  mode,
  draft,
  setExpandedReview,
  setLetterOpen,
  chooseView,
  diffSummary,
  letterReady,
  letterIsSaved,
  sendsAutomatically,
  showLetter,
  showChanges,
}: ResumeViewControlsProps) {
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-2"
      data-resume-toolbar-row="view"
    >
      <SegmentedControl<ResumeLevel | "">
        className="max-w-full"
        key={`level:${job.id}`}
        label="Resume level"
        onValueChange={(next) => next && void changeLevel(next)}
        options={LEVELS.map((value) => ({
          value,
          // The hint covers the whole segment (its padding included).
          label: (
            <HintTip content={LEVEL_CHOICE_HINT[value]} side="bottom">
              <span className="-mx-2 inline-flex h-full items-center px-2">
                {LEVEL_LABEL[value]}
              </span>
            </HintTip>
          ),
          disabled: busy,
        }))}
        size="xs"
        value={level ?? ""}
      />
      {/* A failed save is not a passing state: its reason and its two
              ways out stay in this row until the person picks one. */}
      {displayed.saveStatus === "failed" ? (
        <span className="text-xs text-foreground-muted">
          {displayed.saveError}
        </span>
      ) : null}
      {displayed.saveStatus === "failed" && (
        <div className="flex gap-2">
          <Button
            size="xs"
            variant="outline"
            onClick={() => void view.saveMyEdits()}
          >
            Save my edits
          </Button>
          <Button size="xs" variant="ghost" onClick={view.loadSaved}>
            Load saved resume
          </Button>
        </div>
      )}
      <ResumeModeTabs
        writing={writing}
        level={level}
        pendingLevel={pendingLevel}
        explicitMode={explicitMode}
        mode={mode}
        draft={draft}
        setExpandedReview={setExpandedReview}
        setLetterOpen={setLetterOpen}
        chooseView={chooseView}
        diffSummary={diffSummary}
        letterReady={letterReady}
        letterIsSaved={letterIsSaved}
        sendsAutomatically={sendsAutomatically}
        showLetter={showLetter}
        showChanges={showChanges}
      />
    </div>
  );
}

interface ResumeModeTabsProps {
  writing: boolean;
  level: ResumeLevel | null | undefined;
  pendingLevel: "original" | "light" | "tailored" | "aggressive" | null;
  explicitMode: boolean;
  mode: "read" | "edit";
  draft: ResumeDraft | null;
  setExpandedReview: (value: string | null) => void;
  setLetterOpen: (value: boolean) => void;
  chooseView: (next: ResumeViewMode | "changes") => void;
  diffSummary: ResumeBaseDiff;
  letterReady: boolean;
  letterIsSaved: boolean;
  sendsAutomatically: boolean;
  showLetter: boolean;
  showChanges: boolean;
}

function ResumeModeTabs({
  writing,
  level,
  pendingLevel,
  explicitMode,
  mode,
  draft,
  setExpandedReview,
  setLetterOpen,
  chooseView,
  diffSummary,
  letterReady,
  letterIsSaved,
  sendsAutomatically,
  showLetter,
  showChanges,
}: ResumeModeTabsProps) {
  return (
    <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
      {/* Read or edit sits in this row, not a row of its own, so a
                sheet at 1024 gives that height to the paper. While the page
                is written its room is held (not drawn: nothing to edit yet),
                so the page that arrives lands where the skeleton was. */}
      {writing && level !== "original" && pendingLevel !== "original" ? (
        <div
          aria-hidden="true"
          className={cn(
            "invisible",
            !explicitMode && "@min-[88rem]/resume:hidden",
          )}
          inert
        >
          <SegmentedControl<ResumeViewMode>
            label="Read or edit the resume"
            onValueChange={() => undefined}
            options={RESUME_VIEW_MODE_OPTIONS}
            size="xs"
            value={mode}
          />
        </div>
      ) : draft ? (
        <SegmentedControl<ResumeViewMode | "changes" | "letter">
          className="max-w-full"
          data-resume-view-tabs
          label="Read or edit the resume"
          onValueChange={(next) => {
            if (next === "letter") {
              setExpandedReview(null);
              setLetterOpen(true);
            } else chooseView(next);
          }}
          options={[
            ...RESUME_VIEW_MODE_OPTIONS.map((option, index) => ({
              ...option,
              title: `${option.label} (${index + 1})`,
            })),
            {
              value: "changes",
              label: diffSummary.totalChanges
                ? `Changes (${diffSummary.totalChanges})`
                : "Changes",
              title: "Review changes from your base profile (3)",
            },
            // The letter is one more way to look at this application,
            // so it sits in the same strip: pressed while open, and
            // Resume, Edit or Changes takes the pane back.
            ...(letterReady
              ? [
                  {
                    value: "letter" as const,
                    label: (
                      <HintTip
                        content={
                          letterIsSaved
                            ? sendsAutomatically
                              ? "Saved cover letter attached: Apply sends it with this application. Open to read or edit it."
                              : "Saved cover letter attached for your review. Open to read or edit it."
                            : "Write a cover letter for this job"
                        }
                        shortcut="4"
                      >
                        <span
                          className="-mx-2 inline-flex h-full items-center gap-1.5 px-2"
                          data-cover-letter-saved={
                            letterIsSaved ? "true" : "false"
                          }
                          data-cover-letter-toggle
                        >
                          Cover letter
                          {letterIsSaved ? (
                            <span
                              aria-hidden="true"
                              className="size-1.5 shrink-0 rounded-full bg-primary"
                              data-cover-letter-dot
                            />
                          ) : null}
                        </span>
                      </HintTip>
                    ),
                    ...(letterIsSaved
                      ? { ariaLabel: "Cover letter, saved" }
                      : {}),
                  },
                ]
              : []),
          ]}
          size="xs"
          value={showLetter ? "letter" : showChanges ? "changes" : mode}
        />
      ) : null}
    </div>
  );
}
