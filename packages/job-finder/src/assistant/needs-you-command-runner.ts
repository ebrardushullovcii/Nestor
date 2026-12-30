import type {
  NeedsYouCommandName,
  NeedsYouCommandInput,
  NeedsYouCommandOutput,
} from "@nestor/contracts";

export type RunNeedsYouCommand = <K extends NeedsYouCommandName>(
  name: K,
  input: NeedsYouCommandInput<K>,
) => Promise<NeedsYouCommandOutput<K>>;

/** Expose the row commands in chat and record undo receipts for answer changes. */
