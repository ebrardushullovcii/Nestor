import { ListReadError } from "../lists";
import { LockedScreenLayout } from "../shared/layout/locked-screen-layout";
import { PageHeaderStack } from "../shared/layout/page-header";

export function GuidedSetupLoadError({
  error,
  onRetry,
}: {
  error: string;
  onRetry: () => void;
}) {
  return (
    // The Profile screen's frame (its locked header, then a card) holding
    // the shared read-failure state: what failed in plain words, without
    // Electron's IPC prefix, and Try again inside the layout.
    <LockedScreenLayout
      topContent={
        <PageHeaderStack
          description="Your profile is what Job Finder searches and applies with."
          title="Guided setup"
        />
      }
    >
      <div className="surface-panel-shell grid min-h-64 place-items-center rounded-(--radius-panel) border border-(--surface-panel-border) p-10">
        <ListReadError
          error={error}
          kept={null}
          onRetry={() => {
            onRetry();
          }}
          what="Your profile"
        />
      </div>
    </LockedScreenLayout>
  );
}
