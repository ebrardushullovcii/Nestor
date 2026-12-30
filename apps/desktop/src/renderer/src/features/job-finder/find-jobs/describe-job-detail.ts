import type { JobDetail } from "@nestor/contracts";
import { describeDay, describeScoredAt, getCleanedDescription } from "../lists";
import {
  describeEmployerPacing,
  describeEmployerPacingHint,
} from "../lists/job-format";
import { formatEmploymentType } from "../shared/format-employment-type";
import type { JobDetailPaneProps } from "./job-detail-props";

export function describeJobDetail(input: {
  props: JobDetailPaneProps;
  job: JobDetail;
}) {
  const { props, job } = input;
  const score = job.fit?.score ?? job.fitScore;
  // One date in the header, said once: when the listing says it was
  // posted, or else the day Nestor found it. The page text each date came
  // from waits further down, under "Where these dates come from".
  const postedDay = describeDay(job.postedAt);
  const foundDay = describeDay(job.foundAt);
  const scoredAgeMs = job.fit?.scoredAt
    ? Date.now() - Date.parse(job.fit.scoredAt)
    : Number.NaN;
  const scored =
    job.fit &&
    !(
      job.fitStale === true &&
      Number.isFinite(scoredAgeMs) &&
      scoredAgeMs < 10 * 60_000
    )
      ? describeScoredAt(job.fit.scoredAt)
      : null;
  const sourceCount =
    job.sightings.length <= 1
      ? job.sightings.length
      : new Set(job.sightings.map((sighting) => sighting.sourceId)).size;
  const listedOn =
    sourceCount > 1
      ? `Listed on ${sourceCount} sites`
      : `Listed on ${job.sightings[0]?.sourceLabel ?? job.sourceLabel}`;
  const facts = [
    job.salaryText,
    formatEmploymentType(job.employmentType),
    job.seniority,
    postedDay
      ? `Posted ${postedDay}`
      : foundDay
        ? `Found ${foundDay} · posting date unknown`
        : null,
    listedOn,
  ].filter(Boolean);
  const description = getCleanedDescription(job);
  // The employer's weekly limit comes with the list row, not the details.
  const pacingRow = props.fallbackRow?.id === job.id ? props.fallbackRow : job;
  const pacing = describeEmployerPacing(pacingRow);
  const pacingHint = describeEmployerPacingHint(pacingRow);
  return { score, scored, listedOn, facts, description, pacing, pacingHint };
}
