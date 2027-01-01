import { ResumePaperSkeleton } from "../../../shared/resume/resume-preview";
import {
  DetailSheetBack,
  EmptyPane,
  ListReadError,
  useListDetailRegionId,
} from "../../../lists";
import type { ResumePaneProps } from "../resume-pane-model";

export function EmptyResumePane(
  props: ResumePaneProps & { detailId: string | undefined },
) {
  const { view, detailId } = props;
  if (view.loadError)
    return (
      <section
        aria-label="Resume"
        className="surface-panel-shell flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)"
        data-resume-read-error
        id={detailId}
      >
        {props.onBack ? <DetailSheetBack onBack={props.onBack} /> : null}
        <div className="grid flex-1 place-items-center p-6">
          <ListReadError
            error={view.loadError}
            kept="The job stays shortlisted and its resume is unchanged."
            onRetry={() => void view.refresh()}
            what="This resume"
          />
        </div>
      </section>
    );
  if (props.listLoading) return <ResumePaneSkeleton onBack={props.onBack} />;
  return (
    <EmptyPane label="Resume" list={props.list}>
      Pick a job to see its resume.
    </EmptyPane>
  );
}

/**
 * The resume pane while its job loads: header, level control and a blank
 * page, where the loaded ones land.
 */
function ResumePaneSkeleton(props: { onBack?: (() => void) | undefined }) {
  const detailId = useListDetailRegionId();
  return (
    <section
      aria-busy="true"
      aria-label="Resume"
      className="surface-panel-shell flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)"
      data-resume-pane-skeleton
      id={detailId}
    >
      {/* A sheet that opens while its resume is read has its way back
          from the first frame: focus lands on it, never on the page. */}
      {props.onBack ? <DetailSheetBack onBack={props.onBack} /> : null}
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
        <div className="grid gap-1">
          <div className="flex min-h-[1lh] items-center text-(length:--text-title)">
            <span className="skeleton block h-[0.8em] w-1/2" />
          </div>
          <div className="flex min-h-[1lh] items-center text-sm">
            <span className="skeleton block h-[0.8em] w-1/3" />
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className="skeleton block h-8 w-72" />
          <span className="skeleton ml-auto block h-8 w-24" />
        </div>
        <ResumePaperSkeleton label="Opening the resume…" />
      </div>
    </section>
  );
}
