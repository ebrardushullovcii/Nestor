import { Search } from "lucide-react";

import { Button } from "@renderer/components/ui/button";

import { AskAssistantButton } from "../../shared/tools/ask-assistant-button";

import {
  siteCount,
  type SourceLead as Lead,
  type SourceLeadReceipt as Receipt,
} from "./source-lead-types";
import type { useSourceLeads } from "./use-source-leads";

function research(selected: Lead[]) {
  return [
    selected.length
      ? "Check only these selected employer boards for current openings that match my target roles and where I can work. Use these exact board links, even if other employers have similar names. " +
        selected.map((lead) => lead.url).join(" ")
      : "Find more job sites for my target roles and the places I can work. Look for direct employers and relevant local or specialist boards beyond my saved sites.",
    "Compare them with my profile and existing sites. Show options I can select, with links to current jobs, locations and anything uncertain. Leave my sites unchanged.",
  ].join(" ");
}

export function SourceLeadFooter({
  model,
  close,
}: {
  model: ReturnType<typeof useSourceLeads>;
  close: () => void;
}) {
  const { comparing, receipt, busy, selected, setComparing } = model;
  const { browse, undo, search, add } = model.additions;
  const { onlyPicked, setOnlyPicked } = model.picks;
  return comparing ? (
    <Button
      disabled={busy}
      variant="soft"
      size="sm"
      onClick={() => setComparing(false)}
    >
      Back to selected sites
    </Button>
  ) : receipt ? (
    <>
      {receipt.undoId != null && (
        <Button
          disabled={busy}
          variant="ghost"
          size="sm"
          onClick={() => void undo(receipt.undoId!)}
        >
          Undo
        </Button>
      )}
      <Button disabled={busy} variant="soft" size="sm" onClick={browse}>
        Browse more
      </Button>
      {receipt.added.length > 0 && (
        <Button disabled={busy} size="sm" onClick={() => void search(receipt)}>
          <Search aria-hidden />
          Search {siteCount(receipt.added.length)} now
        </Button>
      )}
    </>
  ) : (
    <>
      {selected.length > 0 && (
        <Button
          disabled={busy}
          className="mr-auto"
          size="sm"
          variant="ghost"
          onClick={() => setOnlyPicked(!onlyPicked)}
        >
          {onlyPicked
            ? "Back to sites"
            : `Review selected (${selected.length})`}
        </Button>
      )}
      {!busy && (
        <AskAssistantButton
          label={
            selected.length
              ? "Check with Assistant"
              : "Find sites with Assistant"
          }
          prompt={research(selected)}
          onOpen={close}
        />
      )}
      <Button
        disabled={!selected.length || busy}
        size="sm"
        onClick={() => void add()}
      >
        {selected.length
          ? `Add ${siteCount(selected.length)}`
          : "Add selected sites"}
      </Button>
    </>
  );
}

export function SourceLeadReceiptDetails({ receipt }: { receipt: Receipt }) {
  return (
    <>
      {receipt.added.length > 0 && (
        <p className="wrap-anywhere">
          {receipt.added.map(({ label }) => label).join(" · ")}
        </p>
      )}
      {receipt.skippedDuplicates.length > 0 && (
        <p>
          Already saved ·{" "}
          {receipt.skippedDuplicates.map(({ label }) => label).join(", ")}
        </p>
      )}
      {receipt.invalid.length > 0 && (
        <p className="wrap-anywhere">
          Couldn’t add {receipt.invalid.join(", ")}
        </p>
      )}
    </>
  );
}
