import type { JobDetail, ResumeDraft } from "@nestor/contracts";
import type { PaneSnapshot } from "../resume-pane-model";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import type { useOriginalResumeFile } from "../original-resume";
import { ResumeFileTools } from "./resume-file-tools";
import type { useResume } from "../use-resume";
import type { ResumeBaseDiff } from "../../changes/diff/resume-diff-types";
import {
  RESUME_VIEW_MODE_OPTIONS,
  type ResumeViewMode,
  type ResumeLevel,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { HintTip } from "@renderer/components/ui/tooltip";
import { PopoverButton } from "../../../shared/tools/popover-button";
import { FilterOption } from "../../../lists/list-tools";
import { cn } from "@renderer/lib/cn";

import {
  LEVEL_CHOICE_HINT,
  LEVEL_LABEL,
  LEVELS,
} from "../../../shared/resume/resume-format";
import { Redo2, Undo2 } from "lucide-react";
import { modShortcut } from "../../../lists/index";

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
  setLetterOpen: Dispatch<SetStateAction<boolean>>;
  letterSaved: { jobId: number; saved: boolean } | null;
  originalFile: ReturnType<typeof useOriginalResumeFile>;
  chooseView: (next: ResumeViewMode | "changes") => void;
  diffSummary: ResumeBaseDiff;
  letterReady: boolean;
  letterIsSaved: boolean;
  sendsAutomatically: boolean;
  showLetter: boolean;
  showChanges: boolean;
  /** The button that opens this resume's notes. */
  notes: ReactNode;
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
  letterSaved,
  originalFile,
  chooseView,
  diffSummary,
  letterReady,
  letterIsSaved,
  sendsAutomatically,
  showLetter,
  showChanges,
  notes,
}: ResumeViewControlsProps) {
  return (
    <>
      <div
        className="flex min-w-0 items-center justify-between gap-2"
        data-resume-toolbar-row="actions"
      >
        {draft ? null : (
          <ResumeFileTools
            jobId={job.id}
            letterReady={letterReady}
            letterSaved={letterSaved}
            level={level}
            originalFile={originalFile}
            pendingLevel={pendingLevel}
            setExpandedReview={setExpandedReview}
            setLetterOpen={setLetterOpen}
            showLetter={showLetter}
          />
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
        {notes}
        {draft && !showLetter ? (
          <ResumeHistoryTools busy={busy} redo={view.redo} undo={view.undo} />
        ) : null}
        <PopoverButton
          key={job.id}
          label="Resume level"
          title="How far this resume may go from yours"
          align="end"
          width={328}
          height={248}
          disabled={busy}
          data={{ "data-resume-level-menu": "" }}
          panel={(close) =>
            LEVELS.map((value) => (
              <div key={value}>
                <FilterOption
                  data={{ "data-resume-level-value": value }}
                  label={LEVEL_LABEL[value]}
                  one
                  on={level === value}
                  disabled={busy}
                  title={LEVEL_CHOICE_HINT[value]}
                  onToggle={() => {
                    close();
                    if (value !== level) void changeLevel(value);
                  }}
                />
                <p className="pl-6 text-xs text-foreground-soft">
                  {LEVEL_CHOICE_HINT[value]}
                </p>
              </div>
            ))
          }
        >
          {/* Said only where the four tabs still fit whole beside it. */}
          <span className="hidden text-foreground-soft @min-[46rem]/resume:inline">
            Written as
          </span>
          {pendingLevel
            ? LEVEL_LABEL[pendingLevel]
            : level
              ? LEVEL_LABEL[level]
              : "Written as"}
        </PopoverButton>
      </div>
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
            variant="ghost"
            onClick={() => void view.saveMyEdits()}
          >
            Save my edits
          </Button>
          <Button size="xs" variant="ghost" onClick={view.loadSaved}>
            Load saved resume
          </Button>
        </div>
      )}
    </>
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

// As tall as the buttons beside it; narrow, so all four tabs show whole.
const TAB_CLASS = "px-2 text-xs";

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
    <div
      className="flex min-w-0 flex-1 items-center overflow-x-auto [scrollbar-width:none]"
      data-resume-toolbar-row="view"
    >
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
            segmentClassName={TAB_CLASS}
            size="toolbar"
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
                ? `Changes ${diffSummary.totalChanges}`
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
          segmentClassName={TAB_CLASS}
          size="toolbar"
          value={showLetter ? "letter" : showChanges ? "changes" : mode}
        />
      ) : null}
    </div>
  );
}

/** Undo and redo for the resume's text, in one place in every view of it. */
function ResumeHistoryTools(props: {
  busy: boolean;
  undo: (() => void) | null | undefined;
  redo: (() => void) | null | undefined;
}) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <Button
        aria-label="Undo resume edit"
        disabled={props.busy || !props.undo}
        onClick={props.undo ?? undefined}
        size="icon-sm"
        title={`Undo resume edit (${modShortcut("Z")})`}
        type="button"
        variant="ghost"
      >
        <Undo2 aria-hidden />
      </Button>
      <Button
        aria-label="Redo resume edit"
        disabled={props.busy || !props.redo}
        onClick={props.redo ?? undefined}
        size="icon-sm"
        title={`Redo resume edit (${modShortcut("Shift + Z")})`}
        type="button"
        variant="ghost"
      >
        <Redo2 aria-hidden />
      </Button>
    </span>
  );
}
