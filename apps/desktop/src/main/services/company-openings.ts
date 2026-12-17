import {
  publicCompanyOpenings,
  postingUrl,
} from "@nestor/job-finder/company-openings";
import type { JobDetail, LiveOpening } from "@nestor/contracts";
import { getJobStore } from "./job-store";
export { postingUrl };

function savedRoles(job: JobDetail) {
  const { rows, nextCursor } = getJobStore().listJobs(
    {
      stage: "applied",
      sort: "recent",
      text: job.company.slice(0, 200),
      limit: 200,
    },
    ["found", "shortlisted", "resume"],
  );
  const roles: LiveOpening[] = rows
    .filter(
      (row) =>
        row.id !== job.id &&
        row.company.trim().toLowerCase() === job.company.trim().toLowerCase(),
    )
    .map((row) => ({
      title: row.title,
      location: row.location,
      pay: row.salaryText,
      url: null,
      postedAt: row.postedAt,
    }));
  return {
    roles,
    partial: !!nextCursor,
    source: "Saved in Job Finder · availability unverified",
  };
}

export function companyOpenings(job: JobDetail) {
  const board = publicCompanyOpenings(job);
  return {
    board: board?.provider ?? null,
    openings: async (signal: AbortSignal) => {
      if (!board) return savedRoles(job);
      try {
        return await board.read(signal);
      } catch (error) {
        if (signal.aborted) throw error;
        const saved = savedRoles(job);
        return { ...saved, source: "Board unavailable · " + saved.source };
      }
    },
  };
}
