import { createHash } from "node:crypto";
import {
  employerIdentitiesCompatible,
  samePostingForEmployers,
  strictEmployerKey,
} from "../employers/employer-needs-you";
import {
  extractObservedApplicationTargetUrls,
  indexedApplyTargetUrlsForJob,
} from "../../postings/observed-apply-urls";
import { APPLICATION_NOT_ARCHIVED } from "../../status/status";
import type { JobStore } from "../../shared/store";
import { type Task } from "../cards/task";

interface EmployerAddresses {
  urls: string[];
  observedUrls: string[];
}
export interface ApplicationEmployerIdentity extends EmployerAddresses {
  strictKey: string | null;
}
interface TaskEmployerIdentity extends EmployerAddresses {
  strictKeys: Set<string>;
}
export function createQuestionEmployers(context: { sql: JobStore["sql"] }) {
  const { sql } = context;

  function employerIdentityForApplication(
    applicationId: number,
  ): ApplicationEmployerIdentity {
    const row = sql(
      `SELECT a.job_id, j.company, j.url, j.apply_url, a.submission_outcome_json,
              d.execution_json, d.review_json
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN application_details d ON d.application_id = a.id
       WHERE a.id = ?`,
    ).get(applicationId) as
      | {
          job_id: number;
          company: string;
          url: string;
          apply_url: string | null;
          submission_outcome_json: string | null;
          execution_json: string | null;
          review_json: string | null;
        }
      | undefined;
    if (!row) return { strictKey: null, urls: [], observedUrls: [] };
    const observed = extractObservedApplicationTargetUrls({
      executionJson: row.execution_json,
      reviewJson: row.review_json,
      outcomeJson: row.submission_outcome_json,
    });
    return {
      strictKey: strictEmployerKey(row.company),
      urls: [row.apply_url, row.url].filter((u): u is string => Boolean(u)),
      observedUrls: [
        ...observed,
        ...indexedApplyTargetUrlsForJob(sql, row.job_id),
      ],
    };
  }

  function employerIdentityForTask(taskId: number): TaskEmployerIdentity {
    const rows = sql(
      `SELECT DISTINCT a.job_id, j.company, j.url, j.apply_url, a.submission_outcome_json,
              d.execution_json, d.review_json
       FROM application_needs_you n
       JOIN applications a ON a.id = n.application_id AND a.attempt = n.attempt
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN application_details d ON d.application_id = a.id
       WHERE n.task_id = ? AND ${APPLICATION_NOT_ARCHIVED}
         AND a.posting_closed = 0
         AND (a.disposition IS NULL OR a.disposition = 'blocked')
         AND a.submitted_at IS NULL`,
    ).all(taskId) as Array<{
      job_id: number;
      company: string;
      url: string;
      apply_url: string | null;
      submission_outcome_json: string | null;
      execution_json: string | null;
      review_json: string | null;
    }>;
    const strictKeys = new Set<string>();
    const urls: string[] = [];
    const observedUrls: string[] = [];
    for (const row of rows) {
      const key = strictEmployerKey(row.company);
      if (key) strictKeys.add(key);
      if (row.apply_url) urls.push(row.apply_url);
      if (row.url) urls.push(row.url);
      observedUrls.push(
        ...extractObservedApplicationTargetUrls({
          executionJson: row.execution_json,
          reviewJson: row.review_json,
          outcomeJson: row.submission_outcome_json,
        }),
        ...indexedApplyTargetUrlsForJob(sql, row.job_id),
      );
    }
    return { strictKeys, urls, observedUrls };
  }

  /**
   * Returns the single verified strict employer identity waiting on `taskId`,
   * or null when no active employer is linked or multiple distinct employers share the task.
   */
  function soleEmployerIdentityForTask(
    taskId: number,
  ): ApplicationEmployerIdentity | null {
    const identity = employerIdentityForTask(taskId);
    if (identity.strictKeys.size !== 1) return null;
    const [strictKey] = [...identity.strictKeys];
    return strictKey
      ? { strictKey, urls: identity.urls, observedUrls: identity.observedUrls }
      : null;
  }

  function taskEmployerCompatible(
    candidate: Pick<Task, "id" | "site_origin">,
    appIdentity: ApplicationEmployerIdentity,
    appSiteOrigin: string,
    requireSameEmployer = false,
  ): boolean {
    if (!appSiteOrigin || !candidate.site_origin) {
      return appSiteOrigin === candidate.site_origin;
    }
    const target = employerIdentityForTask(candidate.id);
    return employerIdentitiesCompatible({
      samePostingUrl: samePostingForEmployers(
        {
          urls: [...appIdentity.urls, ...appIdentity.observedUrls],
          strictKeys: [appIdentity.strictKey],
        },
        {
          urls: [...target.urls, ...target.observedUrls],
          strictKeys: target.strictKeys,
        },
      ),
      appStrictKey: appIdentity.strictKey,
      appUrls: appIdentity.urls,
      appSiteOrigin,
      targetStrictKeys: target.strictKeys,
      targetUrls: target.urls,
      targetSiteOrigin: candidate.site_origin,
      requireSameEmployer,
    });
  }

  function employerKeyDigest(strictKey: string): string {
    return createHash("sha256").update(strictKey).digest("hex").slice(0, 10);
  }
  return {
    employerIdentityForApplication,
    soleEmployerIdentityForTask,
    taskEmployerCompatible,
    employerKeyDigest,
  };
}
