import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  type ApplicationRow,
  type JobDetail,
  type ReadDiscoveryPostingPage,
} from "@nestor/contracts";
import { type ApplicationStore } from "@nestor/db/applications";
import type { createResumeStore } from "@nestor/db/job-store";
import { type JobStore, type ResumeWriteLease } from "@nestor/db/job-store";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import type { readApplicationAdmission } from "../admission/application-admission";

export type RefreshApplicationPostingAndResumeInput = {
  needsOnDemandResume: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["needsOnDemandResume"];
  targetLevel: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["targetLevel"];
  needsLegacyRewrite: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["needsLegacyRewrite"];
  job: JobDetail;
  jobs: JobStore;
  resumes: ReturnType<typeof createResumeStore>;
  browser: BrowserSessionRuntime;
  deps: ApplicationServiceDeps;
  getHttpPageReader: () => ReadDiscoveryPostingPage;
  row: ApplicationRow;
  eligibilityConflictPolicy: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["eligibilityConflictPolicy"];
  signal: AbortSignal;
  current: (row: ApplicationRow) => boolean;
  applications: ApplicationStore;
  isDailyRun: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["isDailyRun"];
  waiting: Map<number, number>;
  recoverableReadRetry: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["recoverableReadRetry"];
  resume: ReturnType<ReturnType<typeof createResumeStore>["get"]>;
  activeWriteLeases: Map<number, ResumeWriteLease>;
};
