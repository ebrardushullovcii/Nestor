import { applicationPreparationConcurrency } from "@nestor/browser-runtime";
import {
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type ApplicationRow,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";

export function createRejectedApplyRequests({
  deps,
  applications,
}: {
  deps: ApplicationServiceDeps;
  applications: ApplicationStore;
}) {
  // Read at each pump, so a Speed change applies to the next application.
  const capacity = () =>
    applicationPreparationConcurrency(
      String(
        typeof deps.concurrency === "function"
          ? deps.concurrency()
          : (deps.concurrency ?? 4),
      ),
    );
  const onError =
    deps.onError ?? ((error: unknown) => console.error("[Apply]", error));
  // These requests cannot change until another start. Their rows stay queued.
  const rejectedRequests = new Set<number>();
  const parkRejectedRequest = (row: ApplicationRow) => {
    rejectedRequests.add(row.id);
    if (
      !applications.continuePreparation(
        row.id,
        row.attempt,
        NESTOR_REQUEST_REJECTED_MESSAGE,
      )
    )
      rejectedRequests.delete(row.id);
  };
  return { capacity, onError, rejectedRequests, parkRejectedRequest };
}
