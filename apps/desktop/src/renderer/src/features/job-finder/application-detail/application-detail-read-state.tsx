import { LoadingPlaceholder } from "@renderer/components/ui/loading-placeholder";
import { DetailSheetBack, EmptyPane, ListReadError } from "../lists";
import { cn } from "@renderer/lib/cn";
import type { useApplication } from "./use-application";
import type { ApplicationDetailProps } from "./application-detail-props";
import { DETAIL_FRAME_CLASS } from "./application-detail-style";
import { ApplicationTitle } from "./application-title";

export function renderApplicationReadState({
  props,
  detailId,
  readError,
  framed,
  reload,
  headerClass,
  holdOver,
}: {
  props: ApplicationDetailProps;
  detailId: string;
  readError: string | null;
  framed: boolean;
  reload: ReturnType<typeof useApplication>["reload"];
  headerClass: string;
  holdOver: boolean;
}) {
  if (props.jobId === null && !props.firstRead)
    return (
      <EmptyPane id={detailId} label="Application details" list={props.list}>
        Pick an application to see where it stands.
      </EmptyPane>
    );
  if (readError)
    return (
      <section
        aria-label="Application details"
        className={cn(
          "flex min-h-0 min-w-0 flex-col",
          framed && DETAIL_FRAME_CLASS,
        )}
        data-application-read-error
        id={detailId}
      >
        {props.onBack ? <DetailSheetBack onBack={props.onBack} /> : null}
        <div className="grid flex-1 place-items-center p-6">
          <ListReadError
            error={readError}
            kept="The application is unchanged, and anything you were writing in it is kept."
            onRetry={() => void reload()}
            what="This application"
          />
        </div>
      </section>
    );
  const opening = props.rows?.find((row) => row.id === props.jobId);
  return (
    <section
      aria-busy="true"
      aria-label="Application details"
      className={cn(
        "flex min-h-0 min-w-0 flex-col",
        framed && DETAIL_FRAME_CLASS,
      )}
      id={detailId}
    >
      {props.onBack ? <DetailSheetBack onBack={props.onBack} /> : null}
      <header className={headerClass} data-detail-header-job-id={opening?.id}>
        {opening ? (
          // The same row as the header that replaces it, menu button and
          // all: a wider placeholder wrapped the title and then let it go.
          <div className="flex min-w-0 items-start justify-between gap-2">
            <ApplicationTitle
              job={opening}
              onFilterCompany={props.onFilterCompany}
            />
            <span aria-hidden="true" className="skeleton size-8 shrink-0" />
          </div>
        ) : (
          <div aria-hidden="true" className="grid gap-2">
            <span className="skeleton h-6 w-2/3" />
            <span className="skeleton h-4 w-2/5" />
          </div>
        )}
        {props.onBack ? (
          <div aria-hidden="true" className="grid gap-2">
            <span className="skeleton h-10 w-60 max-w-full" />
            <span className="skeleton h-1.5 w-full" />
            <span className="skeleton h-3 w-2/3" />
          </div>
        ) : null}
      </header>
      <LoadingPlaceholder
        immediate={!opening || Boolean(props.onBack) || holdOver}
      >
        <div
          aria-label="Loading application"
          className="grid gap-3 overflow-hidden p-6"
          role="status"
        >
          <span className="skeleton h-7 w-72 max-w-full" />
          <span className="skeleton h-5 w-36" />
          <span className="skeleton h-4 w-3/4" />
          <span className="skeleton h-4 w-1/2" />
        </div>
      </LoadingPlaceholder>
    </section>
  );
}
