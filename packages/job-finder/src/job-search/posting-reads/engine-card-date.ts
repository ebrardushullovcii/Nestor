import { type JobPosting, postingDateEvidenceOf } from "@nestor/contracts";

export function cardDateFields(job: JobPosting) {
  const quote = postingDateEvidenceOf(job)?.card;
  return quote
    ? { postedAtText: quote.text, postedAtObservedAt: quote.observedAt }
    : {};
}
