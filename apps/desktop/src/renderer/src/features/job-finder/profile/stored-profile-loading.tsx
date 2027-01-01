import { FormSectionsSkeleton } from "../lists/status/route-skeleton";
import { LockedScreenLayout } from "../shared/layout/locked-screen-layout";
import { PageHeaderStack } from "../shared/layout/page-header";
import { ListReadError } from "../lists";
import type { ProfileWorkflow } from "./use-profile-workflow";
import type { StoredProfile } from "./stored-profile-types";

export function StoredProfileLoading({
  store,
  workflow,
}: {
  store: StoredProfile;
  workflow: ProfileWorkflow;
}) {
  return (
    <LockedScreenLayout
      topContent={
        <PageHeaderStack
          title="Profile"
          description="Everything Job Finder knows about you. Edit any field or ask the assistant."
        />
      }
    >
      {(store.error ?? workflow.error) ? (
        <div className="grid place-items-center p-10">
          <ListReadError
            error={store.error ?? workflow.error ?? ""}
            kept={null}
            onRetry={() => {
              void store.refresh();
              void workflow.refresh();
            }}
            what="Your profile"
          />
        </div>
      ) : (
        <>
          <p className="sr-only" role="status">
            Loading your profile…
          </p>
          <FormSectionsSkeleton tabs={6} />
        </>
      )}
    </LockedScreenLayout>
  );
}
