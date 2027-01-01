import { TrackerStatusSchema, type TrackerStatus } from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import { stage } from "./legacy-workspace-jobs";
import { ms, type LegacyWorkspace } from "./legacy-workspace-source";

function importedStatus(
  application: LegacyWorkspace["applications"][number],
  sent: boolean,
): TrackerStatus {
  const status = application.crm?.stage ?? (sent ? "applied" : "applying");
  const mappedStatus =
    status === "no_response"
      ? "no_reply"
      : ["employer_viewed", "recruiter_contact"].includes(status)
        ? "replied"
        : status;
  const trackerStatus = TrackerStatusSchema.safeParse(mappedStatus);
  return trackerStatus.success ? trackerStatus.data : "applying";
}

/** Applications and their tracker rows; an unfinished one stays stopped. */
export function importApplications(
  store: JobStore,
  { applications }: LegacyWorkspace,
  requireJob: (oldId: string) => number,
): void {
  for (const application of applications) {
    const id = requireJob(application.jobId);
    const sent =
      stage(application.status) === "applied" ||
      Boolean(application.crm?.appliedAt);
    const inserted = store
      .sql(
        `INSERT OR IGNORE INTO applications(job_id,mode,state,queued_at,updated_at,submitted_at,error)
          VALUES(?,'confirm_before_submit',?,?,?, ?,?)`,
      )
      .run(
        id,
        sent ? "submitted" : "stopped",
        ms(application.lastUpdatedAt),
        ms(application.lastUpdatedAt),
        sent
          ? ms(application.crm?.appliedAt ?? application.lastUpdatedAt)
          : null,
        sent
          ? null
          : "Imported from an earlier workspace. Open it to continue.",
      ).changes;
    if (!inserted) continue;
    if (sent) store.setStage([id], "applied");
    const trackerStatus = importedStatus(application, sent);
    store
      .sql(
        "UPDATE tracker SET status=?,status_at=?,applied_at=? WHERE job_id=?",
      )
      .run(
        trackerStatus,
        ms(application.crm?.stageChangedAt ?? application.lastUpdatedAt),
        sent
          ? ms(application.crm?.appliedAt ?? application.lastUpdatedAt)
          : null,
        id,
      );
    for (const event of application.events)
      store
        .sql(
          "INSERT INTO tracker_events(job_id,kind,at,title,body) VALUES(?,'note',?,?,?)",
        )
        .run(id, ms(event.at), event.title, event.detail);
    for (const tag of application.crm?.tags ?? [])
      store
        .sql("INSERT OR IGNORE INTO tracker_tags(job_id,tag) VALUES(?,?)")
        .run(id, tag);
  }
}
