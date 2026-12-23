import { z } from "zod";
import { ApplicationLaneSchema } from "./application-lanes";
import { JobListPageSchema, JobRowSchema, JobStageCountsSchema } from "./jobs";

/** Compact job rows for chat, independent of the Shortlisted screen DTO. */
export const AssistantJobListPageSchema = JobListPageSchema.extend({
  rows: z.array(
    JobRowSchema.pick({
      id: true,
      stage: true,
      title: true,
      company: true,
      location: true,
      fitScore: true,
    }).extend({
      resumeStatus: z.enum(["none", "writing", "to_review", "approved"]),
      resumeError: z.string().max(300).nullable(),
      /**
       * Where the job's application stands, in the words every screen uses,
       * when it has one that is not archived. A job can have an approved
       * resume and an application that failed, stopped or waits on the person.
       */
      applicationLane: ApplicationLaneSchema.nullable().optional(),
      applicationStatus: z.string().nullable().optional(),
    }),
  ),
  counts: JobStageCountsSchema.omit({ resume: true }).extend({
    /** All jobs on Shortlisted, including the approved subset. */
    shortlisted: z.number().int().nonnegative(),
    approvedResumes: z.number().int().nonnegative(),
  }),
});
export type AssistantJobListPage = z.infer<typeof AssistantJobListPageSchema>;
