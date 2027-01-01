import { listingCardFacts } from "@nestor/browser-agent";
import type { FoundJob, ListingCard } from "@nestor/contracts";
import { createHash } from "node:crypto";
import type { CardEvidenceState } from "./pipeline-context";
import type { JobSearchRunnerDeps } from "./job-search-runner-contracts";

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function createCardEvidenceState(): CardEvidenceState {
  // Latest live card updates for URLs that already left `waves` (entered
  // screening/reading or already saved), so late closures, rejections, and
  // changed same-URL facts never drop model verdicts or bypass screening.
  const lateClosedKeys = new Set<string>();
  const lateRejectedKeys = new Set<string>();
  const lateCardUpdates = new Map<string, ListingCard>();
  const savedInRunKeys = new Set<string>();
  const savedInRunIds = new Map<string, number>();
  const savedInRunAddedIds = new Map<string, number>();

  return {
    lateClosedKeys,
    lateRejectedKeys,
    lateCardUpdates,
    savedInRunKeys,
    savedInRunIds,
    savedInRunAddedIds,
  };
}
// A second card can arrive before the requested read finishes or after it
// was saved. Only a complete replacement owns a new read baseline.
export function revisedListing(
  deps: Pick<JobSearchRunnerDeps, "store">,
  card: ListingCard,
  previous:
    | Pick<ListingCard, "text" | "locationHint" | "providerFacts">
    | undefined,
  read: Pick<FoundJob, "description" | "facts"> | null,
) {
  const provider = card.providerFacts;
  const complete =
    provider?.facts?.fullListingRead === true ||
    Boolean(card.listingText?.trim());
  const description = readDescription(card, read);
  const evidence = listingCardFacts(card, description, true);
  preserveDetailQuotes(evidence, { complete, previous, read });
  const fingerprint =
    complete &&
    deps.store.prepareListingCards([card]).cards[0]?.evidenceFingerprint;
  return {
    description,
    facts: {
      ...provider?.facts,
      listingLocation: undefined,
      ...evidence,
      ...(evidence.postingDateEvidence
        ? {
            postingDateEvidence: {
              ...read?.facts?.postingDateEvidence,
              ...evidence.postingDateEvidence,
            },
          }
        : {}),
      ...(complete || read?.facts?.fullListingRead
        ? { fullListingRead: true }
        : {}),
    },
    ...(fingerprint
      ? {
          listingCardEvidence: {
            url: card.url,
            sourceId: card.sourceId,
            fingerprint,
          },
        }
      : {}),
  };
}
export const cardEvidenceSnapshot = (card: ListingCard) => ({
  evidence: {
    text: card.text,
    postedAt: card.postedAt ?? card.providerFacts?.postedAt,
    postedAtText: card.postedAtText,
    postedAtObservedAt: card.postedAtObservedAt,
    ...(card.locationHint ? { locationHint: card.locationHint } : {}),
    ...(card.providerFacts ? { providerFacts: card.providerFacts } : {}),
  },
  closed: Boolean(card.closed),
  rejected: Boolean(card.searchRejection),
  enriched: Boolean(card.providerFacts || card.listingText),
  textLen: (card.listingText ?? card.text).length,
  // Hash large feed bodies and serialized provider facts instead of pinning
  // multi-KB copies in memory across every source in a search.
  listingTextHash:
    card.listingText !== undefined ? sha256(card.listingText) : null,
  factsSigHash: sha256(
    JSON.stringify(
      [
        card.title,
        card.locationHint,
        card.postedAt ?? null,
        card.postedAtText ?? null,
        card.searchRejection ?? null,
        card.providerFacts ?? null,
      ],
      // A repeated observation of the same quote adds no new listing facts.
      (key, value: unknown) => (key === "observedAt" ? undefined : value),
    ),
  ),
});

function preserveDetailQuotes(
  evidence: ReturnType<typeof listingCardFacts>,
  input: {
    complete: boolean;
    previous:
      | Pick<ListingCard, "text" | "locationHint" | "providerFacts">
      | undefined;
    read: Pick<FoundJob, "description" | "facts"> | null;
  },
) {
  const { complete, previous, read } = input;
  if (!complete && previous && read?.facts?.listingCardText) {
    // The reader writes the card first, followed by independent detail
    // quotations. Replace only that exact prefix on a card-only update.
    const prefix =
      listingCardFacts(previous, read.description, true).listingCardText ?? "";
    const prior = read.facts.listingCardText;
    const details = !prefix
      ? prior
      : prior.startsWith(prefix + "\n\n")
        ? prior.slice(prefix.length + 2)
        : "";
    if (details)
      evidence.listingCardText = [evidence.listingCardText, details]
        .filter(Boolean)
        .join("\n\n");
  }
}

function readDescription(
  card: ListingCard,
  read: Pick<FoundJob, "description" | "facts"> | null,
) {
  return (
    card.listingText ??
    (!read?.facts?.fullListingRead &&
    card.text.length > (read?.description.length ?? 0)
      ? card.text
      : (read?.description ?? card.text))
  );
}
